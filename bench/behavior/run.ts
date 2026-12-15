/**
 * Behavior benchmark: whether a model answers questions whose correct answer
 * depends on the time, with the first-party clock alone and with this package
 * beside it.
 * @module
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from '../support/harness.ts'
import { CheckList, heading } from '../support/report.ts'
import { answerWith } from './arms.ts'
import type { Arm, ArmResult } from './arms.ts'
import { NO_ANSWER, endpointFromEnv, httpModel, scriptedModel } from './provider.ts'
import type { ChatModel, Endpoint } from './provider.ts'
import { SCENARIOS, timelineOf } from './scenarios.ts'
import type { Scenario, Timeline } from './scenarios.ts'

/** Both arms, in the order each scenario asks them. */
const ARMS: readonly Arm[] = ['baseline', 'plugin']
/** Directory the JSON report is written to. */
const REPORT_DIRECTORY = join(PACKAGE_ROOT, 'bench', '.report')
/** Samples per arm when `EVAL_SAMPLES` is unset. */
const DEFAULT_SAMPLES = 3

/** One scenario answered by one arm. */
export interface Attempt {
  readonly scenario: Scenario
  readonly arm: Arm
  /** One-based index of the sample. */
  readonly sample: number
  readonly timeline: Timeline
  readonly result: ArmResult
  /** Whether the answer was scored correct. */
  readonly ok: boolean
}

/** Where one evaluation run gets its model. */
export interface ModelSource {
  /** Name the report records. */
  readonly label: string
  /**
   * The model asked one scenario.
   * @param scenario - the scenario about to be answered.
   * @returns the model.
   */
  forScenario(scenario: Scenario): ChatModel
}

/** One completed evaluation. */
export interface Evaluation {
  readonly model: string
  readonly samples: number
  readonly attempts: readonly Attempt[]
}

/** The scripted model that uses every fact in its conversation; it reaches no network. */
export function scriptedSource(): ModelSource {
  return { label: 'scripted model', forScenario: scenario => scriptedModel(scenario.model) }
}

/**
 * The scripted model behind a real endpoint.
 * @param endpoint - the endpoint and model.
 * @returns the source.
 */
export function httpSource(endpoint: Endpoint): ModelSource {
  const model = httpModel(endpoint, 0)
  return { label: model.label, forScenario: () => model }
}

/**
 * Answer every scenario with both arms.
 * @param source - the model asked.
 * @param samples - how many times each scenario is answered.
 * @returns every attempt.
 */
export async function evaluate(source: ModelSource, samples: number): Promise<Evaluation> {
  const attempts: Attempt[] = []
  for (let sample = 1; sample <= samples; sample += 1) {
    // Samples are a minute apart, so an answer that repeats a time seen in an earlier sample does not pass.
    const send = Math.floor(Date.now() / 60_000) * 60_000 + sample * 60_000
    for (const scenario of SCENARIOS) {
      const timeline = timelineOf(scenario, send)
      for (const arm of ARMS) {
        const result = await answerWith(source.forScenario(scenario), arm, scenario, timeline)
        attempts.push({ scenario, arm, sample, timeline, result, ok: scenario.score(result.reply, timeline) })
      }
    }
  }
  return { model: source.label, samples, attempts }
}

function attemptsOf(evaluation: Evaluation, scenario: Scenario, arm: Arm): readonly Attempt[] {
  return evaluation.attempts.filter(attempt => attempt.scenario === scenario && attempt.arm === arm)
}

function scenarioById(id: string): Scenario {
  const scenario = SCENARIOS.find(candidate => candidate.id === id)
  if (scenario === undefined) throw new Error(`no scenario named ${id}`)
  return scenario
}

/**
 * Check that the evaluation measures what it claims, with the scripted model:
 * the plugin arm answers every scenario, the baseline arm fails exactly the
 * scenarios whose conversation lacks the answer, and the function calls run.
 * @param checks - receives the checks.
 */
export async function runSelfTest(checks: CheckList): Promise<void> {
  const evaluation = await evaluate(scriptedSource(), 1)
  for (const scenario of SCENARIOS) {
    const [plugin] = attemptsOf(evaluation, scenario, 'plugin')
    const [baseline] = attemptsOf(evaluation, scenario, 'baseline')
    if (plugin === undefined || baseline === undefined) throw new Error(`no attempt for ${scenario.id}`)
    checks.check(`the plugin arm answers ${scenario.id}`, plugin.ok, plugin.result.reply)
    if (scenario.baselineKnows) {
      checks.check(`the baseline arm answers ${scenario.id}`, baseline.ok, baseline.result.reply)
    } else {
      const blind = !baseline.ok && baseline.result.reply === NO_ANSWER
      checks.check(`the baseline arm cannot answer ${scenario.id}`, blind, baseline.result.reply)
    }
  }
  const toolAnswers: readonly (readonly [string, string])[] = [
    ['clock-first', 'time_now'],
    ['shift-leap-day', 'time_shift'],
    ['diff-hours', 'time_diff'],
  ]
  for (const [id, tool] of toolAnswers) {
    const [attempt] = attemptsOf(evaluation, scenarioById(id), 'plugin')
    if (attempt === undefined) throw new Error(`no attempt for ${id}`)
    const called = attempt.result.calls.length === 1 && attempt.result.calls[0] === tool
    checks.check(`${id} calls ${tool} and answers from its result`, called && attempt.result.requests === 2, `${attempt.result.calls.join(', ')}; ${attempt.result.requests} requests`)
  }
  const [notice] = attemptsOf(evaluation, scenarioById('gap-four-minutes'), 'plugin')
  if (notice === undefined) throw new Error('no attempt for gap-four-minutes')
  checks.check('gap-four-minutes answers from the notice without a function call', notice.result.calls.length === 0 && notice.result.requests === 1, `${notice.result.calls.length} calls; ${notice.result.requests} requests`)
}

function printReport(evaluation: Evaluation): void {
  heading(`behavior: ${evaluation.samples} sample(s) per arm, model ${evaluation.model}`)
  console.log(`${'scenario'.padEnd(16)} ${'baseline'.padStart(9)} ${'plugin'.padStart(8)}  correct answer`)
  for (const scenario of SCENARIOS) {
    const baseline = attemptsOf(evaluation, scenario, 'baseline')
    const plugin = attemptsOf(evaluation, scenario, 'plugin')
    const scored = (attempts: readonly Attempt[]): string => `${attempts.filter(attempt => attempt.ok).length}/${attempts.length}`
    console.log(`${scenario.id.padEnd(16)} ${scored(baseline).padStart(9)} ${scored(plugin).padStart(8)}  ${scenario.truth}`)
  }
  const failed = evaluation.attempts.filter(attempt => !attempt.ok)
  console.log(`\n${failed.length} answer(s) scored wrong:`)
  for (const attempt of failed) {
    console.log(`  ${attempt.scenario.id} / ${attempt.arm} / sample ${attempt.sample}: ${JSON.stringify(attempt.result.reply.slice(0, 200))}`)
  }
}

function printCalls(evaluation: Evaluation): void {
  console.log('\nfunction calls in the plugin arm:')
  for (const scenario of SCENARIOS) {
    const attempts = attemptsOf(evaluation, scenario, 'plugin')
    const counts = new Map<string, number>()
    for (const attempt of attempts) {
      for (const name of attempt.result.calls) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    const listed = [...counts].map(([name, count]) => `${name} ${count}/${attempts.length}`).join(', ')
    const requests = attempts.reduce((sum, attempt) => sum + attempt.result.requests, 0) / Math.max(1, attempts.length)
    console.log(`  ${scenario.id.padEnd(16)} ${listed === '' ? 'none' : listed}; ${requests.toFixed(1)} requests per answer`)
  }
}

function writeReport(evaluation: Evaluation): string {
  mkdirSync(REPORT_DIRECTORY, { recursive: true })
  const file = join(REPORT_DIRECTORY, `behavior-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  const report = {
    model: evaluation.model,
    samples: evaluation.samples,
    arms: ARMS,
    attempts: evaluation.attempts.map(attempt => ({
      scenario: attempt.scenario.id,
      arm: attempt.arm,
      sample: attempt.sample,
      sentAt: new Date(attempt.timeline.send).toISOString(),
      ok: attempt.ok,
      calls: attempt.result.calls,
      requests: attempt.result.requests,
      reply: attempt.result.reply,
      answer: attempt.scenario.truth,
    })),
  }
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
  return file
}

function samplesFrom(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env.EVAL_SAMPLES
  if (raw === undefined || raw === '') return DEFAULT_SAMPLES
  const samples = Number(raw)
  if (!Number.isInteger(samples) || samples < 1) throw new Error(`EVAL_SAMPLES must be a positive integer, got ${raw}`)
  return samples
}

async function main(): Promise<number> {
  const forced = process.argv.includes('--self-test')
  const endpoint = forced ? undefined : endpointFromEnv()
  if (endpoint === undefined) {
    if (!forced) console.log('skipped: EVAL_API_KEY is not set. Set it, and optionally EVAL_BASE_URL and EVAL_MODEL, to ask a model; checking the evaluation with the scripted model instead.')
    const checks = new CheckList()
    await runSelfTest(checks)
    heading(`${checks.recorded.length - checks.failures} of ${checks.recorded.length} checks passed`)
    return checks.failures === 0 ? 0 : 1
  }
  const evaluation = await evaluate(httpSource(endpoint), samplesFrom(process.env))
  printReport(evaluation)
  printCalls(evaluation)
  console.log(`\nreport written to ${writeReport(evaluation)}`)
  const pluginFailed = evaluation.attempts.some(attempt => attempt.arm === 'plugin' && !attempt.ok)
  if (pluginFailed) console.log('a plugin-arm answer was scored wrong: read it above before blaming the plugin, the scorer only reads digits and `HH:MM` times.')
  return pluginFailed ? 1 : 0
}

process.exitCode = await main()
