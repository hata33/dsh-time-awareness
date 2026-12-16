/**
 * Live check: the behavior scenarios asked in real harness sessions, with the
 * model a profile already reaches. The harness resolves its credential itself;
 * this script reads none. Each turn is one one-shot `dsh` run, and every
 * verdict is read from the session log. The run spends model quota and writes
 * sessions into the real home, which it deletes when it ends.
 * @module
 */

import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCENARIOS } from '../behavior/scenarios.ts'
import type { Scenario } from '../behavior/scenarios.ts'
import { PACKAGE_ROOT, resolveHarness } from '../support/harness.ts'
import type { Harness } from '../support/harness.ts'
import { heading } from '../support/report.ts'
import { findSessionDirectory, readSessionEvents } from '../support/session-log.ts'
import type { LogEvent } from '../support/session-log.ts'
import { parseLiveArgs } from './args.ts'
import type { LiveOptions } from './args.ts'
import { insertionsOf, turnEvidence } from './evidence.ts'
import type { TurnEvidence } from './evidence.ts'

/** A composition the check compares: this package switched off, or as the profile carries it. */
type Arm = 'baseline' | 'plugin'

/** Both arms, in the order each session asks them. */
const ARMS: readonly Arm[] = ['baseline', 'plugin']
/** Pause between the two turns of a session; the first-party clock adds no reading inside its ten-minute refresh. */
const GAP_MS = 4 * 60_000
/** Directory the JSON evidence is written to. */
const REPORT_DIRECTORY = join(PACKAGE_ROOT, 'bench', '.report')

/** One session of prompts; a turn without a scenario only sets the scene. */
interface Planned {
  readonly name: string
  readonly prompts: readonly string[]
  readonly scored: readonly (string | undefined)[]
}

function scenarioOf(id: string): Scenario {
  const scenario = SCENARIOS.find(candidate => candidate.id === id)
  if (scenario === undefined) throw new Error(`no scenario named ${id}`)
  return scenario
}

function questionOf(id: string): string {
  return scenarioOf(id).question
}

/** The sessions each arm runs. A two-week gap cannot be waited for, so `gap-two-weeks` is not asked. */
const SESSIONS: readonly Planned[] = [
  { name: 'clock', prompts: [questionOf('clock-first'), questionOf('clock-follow-up')], scored: ['clock-first', 'clock-follow-up'] },
  {
    name: 'gap',
    prompts: [scenarioOf('gap-four-minutes').earlier?.user ?? '', questionOf('gap-four-minutes')],
    scored: [undefined, 'gap-four-minutes'],
  },
  { name: 'shift', prompts: [questionOf('shift-leap-day')], scored: ['shift-leap-day'] },
  { name: 'diff', prompts: [questionOf('diff-hours')], scored: ['diff-hours'] },
]

/** One line of a `--json` run. */
interface StreamEvent {
  readonly type?: string
  readonly sessionId?: string
  readonly text?: string
  readonly phase?: string
  readonly usage?: { readonly outputTokens?: number }
}

/** What one turn answered. */
export interface Played {
  readonly arm: Arm
  readonly session: string
  readonly turn: number
  readonly sessionId: string
  readonly reply: string
  /** Model requests the answer took. */
  readonly steps: number
  readonly outputTokens: number
}

/** One scored answer with its evidence. */
export interface Scored extends Played {
  readonly scenario: Scenario
  readonly ok: boolean
  readonly evidence: TurnEvidence
}

/** What the run owns and must remove. */
interface Run {
  readonly harness: Harness
  readonly options: LiveOptions
  /** The real home the sessions are written to. */
  readonly home: string
  /** Overlay that switches this package off for the baseline arm. */
  readonly off: string
  /** Directory the one-shot runs start in. */
  readonly workingDirectory: string
  /** Session ids this run created. */
  readonly sessions: Set<string>
  /** Directories to remove at the end. */
  readonly temporary: readonly string[]
}

function launch(harness: Harness, args: readonly string[], cwd: string): Promise<string> {
  const [executable, ...prefix] = harness.command
  if (executable === undefined) return Promise.reject(new Error('empty launcher command'))
  return new Promise((resolve, reject) => {
    execFile(executable, [...prefix, ...args], { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      // A failed run still prints its error as a JSON line; only a run that printed nothing is reported here.
      if (error !== undefined && stdout === '') reject(new Error(`dsh ${args.join(' ')} printed nothing\n${stderr}`))
      else resolve(stdout)
    })
  })
}

/**
 * Run one turn.
 * @param run - the run's harness, selection, and bookkeeping.
 * @param arm - the composition asked.
 * @param planned - the session the turn belongs to.
 * @param turn - the zero-based index of the turn in the session.
 * @param sessionId - the session to continue; omit for the first turn.
 * @returns what the turn answered.
 * @throws Error when the CLI prints no session id.
 */
async function play(run: Run, arm: Arm, planned: Planned, turn: number, sessionId?: string): Promise<Played> {
  const args = ['--profile', run.options.profile, ...run.options.patches.flatMap(patch => ['--patch', patch])]
  if (arm === 'baseline') args.push('--patch', run.off)
  args.push('--json')
  if (sessionId !== undefined) args.push('--session-id', sessionId)
  args.push(planned.prompts[turn] ?? '')
  const stdout = await launch(run.harness, args, run.workingDirectory)
  let id = sessionId
  let reply = ''
  let steps = 0
  let outputTokens = 0
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    const event = JSON.parse(line) as StreamEvent
    if (event.type === 'session' && typeof event.sessionId === 'string') id = event.sessionId
    if (event.type === 'final') reply = event.text ?? ''
    if (event.type === 'status' && event.phase === 'step_end') {
      steps += 1
      outputTokens += event.usage?.outputTokens ?? 0
    }
  }
  if (id === undefined) throw new Error(`dsh printed no session id for ${arm}/${planned.name}/${turn}\n${stdout.slice(-800)}`)
  run.sessions.add(id)
  console.log(`  ${arm.padEnd(9)}${`${planned.name}:${turn}`.padEnd(10)}${steps} step(s)  ${outputTokens} output tokens  ${JSON.stringify(reply.slice(0, 120))}`)
  return { arm, session: planned.name, turn, sessionId: id, reply, steps, outputTokens }
}

function plannedOf(name: string): Planned {
  const planned = SESSIONS.find(candidate => candidate.name === name)
  if (planned === undefined) throw new Error(`no session named ${name}`)
  return planned
}

function eventsOf(home: string, sessionId: string): readonly LogEvent[] {
  const directory = findSessionDirectory(home, sessionId)
  return directory === undefined ? [] : readSessionEvents(directory)
}

function score(run: Run, played: readonly Played[]): Scored[] {
  const scored: Scored[] = []
  for (const turn of played) {
    const id = plannedOf(turn.session).scored[turn.turn]
    if (id === undefined) continue
    const scenario = scenarioOf(id)
    const events = eventsOf(run.home, turn.sessionId)
    const send = insertionsOf(events)[turn.turn] ?? Date.now()
    scored.push({ ...turn, scenario, ok: scenario.score(turn.reply, { send }), evidence: turnEvidence(events, turn.turn) })
  }
  return scored
}

function printReport(scored: readonly Scored[]): void {
  const ids = [...new Set(scored.map(answer => answer.scenario.id))]
  const verdict = (scenario: Scenario, arm: Arm): string => {
    const answer = scored.find(candidate => candidate.scenario === scenario && candidate.arm === arm)
    return answer === undefined ? '-' : answer.ok ? 'pass' : 'FAIL'
  }
  console.log(`${'scenario'.padEnd(18)}${'baseline'.padEnd(10)}plugin`)
  for (const id of ids) console.log(`${id.padEnd(18)}${verdict(scenarioOf(id), 'baseline').padEnd(10)}${verdict(scenarioOf(id), 'plugin')}`)
  heading('per answer')
  for (const answer of scored) {
    console.log(`${answer.scenario.id} / ${answer.arm}: ${JSON.stringify(answer.reply.slice(0, 200))}`)
    console.log(`    correct answer: ${answer.scenario.truth}; ${answer.steps} step(s); context after the prompt: ${answer.evidence.contextKinds.join(' > ') || 'none'}`)
    for (const call of answer.evidence.tools) console.log(`    ${call.name}(${call.argumentsText})${call.failed ? '  failed' : ''}`)
  }
}

function writeReport(scored: readonly Scored[]): string {
  mkdirSync(REPORT_DIRECTORY, { recursive: true })
  const file = join(REPORT_DIRECTORY, `live-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  const answers = scored.map(answer => ({
    scenario: answer.scenario.id,
    arm: answer.arm,
    ok: answer.ok,
    reply: answer.reply,
    steps: answer.steps,
    outputTokens: answer.outputTokens,
    contextKinds: answer.evidence.contextKinds,
    tools: answer.evidence.tools,
  }))
  writeFileSync(file, `${JSON.stringify(answers, null, 2)}\n`)
  return file
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseLiveArgs(argv)
  const harness = resolveHarness()
  const scratch = mkdtempSync(join(tmpdir(), 'dsh-time-awareness-live-'))
  const off = join(scratch, 'plugin-off.yml')
  writeFileSync(off, '- id: time-awareness\n  disabled: true\n')
  // An installed launcher starts anywhere, so its sessions run in an empty directory; the source launch starts in the checkout.
  const workingDirectory = harness.directory ?? mkdtempSync(join(tmpdir(), 'dsh-time-awareness-live-work-'))
  const run: Run = {
    harness,
    options,
    home: process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    off,
    workingDirectory,
    sessions: new Set(),
    temporary: [scratch, ...(harness.directory === undefined ? [workingDirectory] : [])],
  }
  heading(`live check: profile ${options.profile}, ${harness.mode} harness at ${harness.root}, sessions under ${run.home}`)
  let scored: Scored[] = []
  try {
    console.log('first turns')
    const firsts = await Promise.all(ARMS.flatMap(arm => SESSIONS.filter(session => session.prompts.length > 1).map(session => play(run, arm, session, 0))))
    const resumeAt = Math.max(...firsts.map(turn => insertionsOf(eventsOf(run.home, turn.sessionId))[0] ?? Date.now())) + GAP_MS
    console.log(`waiting ${Math.ceil((resumeAt - Date.now()) / 1000)} s so that the second turns follow the first by four minutes`)
    await new Promise<void>(resolve => setTimeout(resolve, Math.max(0, resumeAt - Date.now())))
    console.log('second turns')
    const seconds = await Promise.all(firsts.map(turn => play(run, turn.arm, plannedOf(turn.session), turn.turn + 1, turn.sessionId)))
    console.log('single turns')
    const singles = await Promise.all(ARMS.flatMap(arm => SESSIONS.filter(session => session.prompts.length === 1).map(session => play(run, arm, session, 0))))
    // The logs are the evidence, so the answers are scored before the sessions go.
    scored = score(run, [...firsts, ...seconds, ...singles])
  } finally {
    for (const id of run.sessions) {
      const directory = findSessionDirectory(run.home, id)
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
    }
    for (const directory of run.temporary) rmSync(directory, { recursive: true, force: true })
    console.log(`removed ${run.sessions.size} session(s) this run created and its temporary directories`)
  }
  heading('live check: real harness, real model')
  printReport(scored)
  console.log(`\nreport written to ${writeReport(scored)}`)
  const pluginFailed = scored.some(answer => answer.arm === 'plugin' && !answer.ok)
  return pluginFailed ? 1 : 0
}

process.exitCode = await main(process.argv.slice(2))
