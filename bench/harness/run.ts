/**
 * Harness regression. This package runs through a real DeepSeek Harness with
 * the keyless mock model, and every verdict is read from the committed session
 * log: what the model would have received, in commit order.
 * @module
 */

import { PACKAGE_ROOT, createHome, installPlugin, packPlugin, resolveHarness, sendPrompt, writeOverlays } from '../support/harness.ts'
import type { BenchHome, Harness, Overlays, PromptInput } from '../support/harness.ts'
import { CheckList, heading } from '../support/report.ts'
import { textOf } from '../support/session-log.ts'
import type { LogEvent } from '../support/session-log.ts'

/** How one user-role event reaches the model. */
type Role = 'user' | 'notice' | 'clock' | 'first-party' | 'other'

/** Milliseconds a scenario waits between two prompts, so the second has a measurable gap. */
const PAUSE_MS = 2_000

function roleOf(event: LogEvent): Role | undefined {
  if (event.type !== 'user/message') return undefined
  const source = event.data?.source
  if (source?.kind === 'user') return 'user'
  if (source?.kind === 'time-awareness') return source.form === 'notice' ? 'notice' : 'clock'
  if (source?.kind === 'time-context') return 'first-party'
  return 'other'
}

/** Commit order of the user-role messages of a session. */
function commitOrder(events: readonly LogEvent[]): Role[] {
  return events.map(roleOf).filter((role): role is Role => role !== undefined)
}

function userEvents(events: readonly LogEvent[]): LogEvent[] {
  return events.filter(event => roleOf(event) === 'user')
}

function noticeEvents(events: readonly LogEvent[]): LogEvent[] {
  return events.filter(event => roleOf(event) === 'notice')
}

/** Every splice that inserted a message the human typed. */
function insertions(events: readonly LogEvent[]): { readonly time: number; readonly id: string }[] {
  const found: { time: number; id: string }[] = []
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced' || event.time === undefined) continue
    const human = (event.data?.inserted ?? []).find(message => message.source?.kind === 'user')
    if (human?.id !== undefined) found.push({ time: event.time, id: human.id })
  }
  return found
}

/** `YYYY-MM-DD HH:mm:ss` on this process's wall clock, the zone the plugin renders in by default. */
function localClock(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Epoch of a wall-clock `YYYY-MM-DD HH:mm:ss` on this process's clock. */
function epochOf(date: string, time: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number)
  const [hour = 0, minute = 0, second = 0] = time.split(':').map(Number)
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

function toolNames(events: readonly LogEvent[]): string[] {
  const header = events.find(event => event.type === 'request/header')
  return (header?.data?.header?.tools ?? []).map(tool => tool.name ?? '?')
}

function guidanceOrder(events: readonly LogEvent[]): number | undefined {
  const sections = events.find(event => event.type === 'system/message')?.data?.message?.source?.sections ?? []
  return sections.find(section => section.name === 'time-awareness:guidance')?.order
}

/** Every `HH:mm:ss` a clock reading states, with its date. */
function statedInstant(text: string): { readonly date: string; readonly time: string } | undefined {
  const match = /(\d{4}-\d{2}-\d{2}) \w+ (\d{2}:\d{2}:\d{2})/.exec(text)
  return match === null ? undefined : { date: match[1] ?? '', time: match[2] ?? '' }
}

const SENT_AT = /sent at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) ([+-]\d{2}:\d{2})/

/** One regression case: prompts sent into one session and the checks on the final log. */
interface Scenario {
  readonly name: string
  readonly patches: readonly (keyof Overlays)[]
  readonly prompts: readonly string[]
  readonly check: (events: readonly LogEvent[], checks: CheckList) => void
}

const scenarios: readonly Scenario[] = [
  {
    name: 'a send-time notice directly follows every user message',
    patches: ['mock'],
    prompts: ['harness regression, first message: what time is it?', 'harness regression, second message: and when is next Thursday?'],
    check(events, checks) {
      const tools = toolNames(events)
      for (const name of ['time_now', 'time_shift', 'time_diff']) {
        checks.check(`the request header offers ${name}`, tools.includes(name), `${tools.length} tools`)
      }
      const order = guidanceOrder(events)
      checks.check('the system message carries the guidance section at order 300', order === 300, `order ${String(order)}`)
      const users = userEvents(events)
      const notices = noticeEvents(events)
      checks.check('one notice per user message', notices.length === users.length && users.length >= 2, `${notices.length} notices for ${users.length} messages`)
      const order2 = commitOrder(events)
      let adjacent = true
      order2.forEach((role, index) => {
        if (role === 'user' && order2[index + 1] !== 'notice') adjacent = false
      })
      checks.note(`commit order: ${order2.join(' > ')}`)
      checks.check('each user message is followed directly by its notice', adjacent)
      checks.check('the first notice states a first message', /first message in this session/.test(textOf(notices[0]?.data)))
      const last = notices.at(-1)
      checks.check('a later notice states the gap after the previous message', /after their previous message/.test(textOf(last?.data)), textOf(last?.data).replace(/<[^>]+>/g, '').trim())
      const sent = insertions(events)
      const stated = notices.map(notice => SENT_AT.exec(textOf(notice.data))?.[1])
      checks.check(
        'every notice states the insertion time of its own message, to the second',
        stated.length === sent.length && stated.every((time, index) => time === localClock(sent[index]?.time ?? 0)),
        stated.map((time, index) => `${time} vs ${localClock(sent[index]?.time ?? 0)}`).join('; '),
      )
      checks.check('every notice carries a one-line summary', notices.every(notice => (notice.data?.source?.summary ?? '') !== ''), notices.map(notice => notice.data?.source?.summary ?? '').join(' | '))
    },
  },
  {
    name: 'the clock reads once across two processes',
    patches: ['mock', 'clock'],
    prompts: ['clock regression, first message', 'clock regression, second message in a new process'],
    check(events, checks) {
      const readings = events.filter(event => roleOf(event) === 'clock')
      checks.check('one reading is committed for two turns in two processes', readings.length === 1, `${readings.length} reading(s)`)
      const first = insertions(events)[0]
      const stated = statedInstant(textOf(readings[0]?.data))
      // The reading samples the clock while the step is prepared, shortly after the prompt was inserted.
      const lag = stated === undefined || first === undefined ? Number.NaN : epochOf(stated.date, stated.time) - first.time
      checks.check(
        'the reading is taken shortly after the first prompt was inserted',
        lag >= 0 && lag <= 30_000,
        `${stated?.date ?? '?'} ${stated?.time ?? '?'}, ${(lag / 1000).toFixed(0)} s after the insertion`,
      )
    },
  },
  {
    name: 'the first-party clock and the notice complement each other',
    patches: ['mock', 'firstParty'],
    prompts: ['coexistence, first message', 'coexistence, a quick follow-up'],
    check(events, checks) {
      const order = commitOrder(events)
      const readings = events.filter(event => roleOf(event) === 'first-party')
      const notices = noticeEvents(events)
      checks.note(`commit order: ${order.join(' > ')}`)
      checks.check('the first turn carries the notice and the first-party reading, notice first', order.indexOf('notice') !== -1 && order.indexOf('first-party') > order.indexOf('notice'))
      checks.check('the first-party clock reads once inside its ten-minute refresh', readings.length === 1, `${readings.length} reading(s)`)
      checks.check('the follow-up the first-party clock skips still gets its notice', notices.length === 2 && /after their previous message/.test(textOf(notices[1]?.data)), textOf(notices[1]?.data).replace(/<[^>]+>/g, '').trim())
    },
  },
  {
    name: 'tools and guidance turn off while the notices stay',
    patches: ['mock', 'noticesOnly'],
    prompts: ['notices only: what time is it?'],
    check(events, checks) {
      const tools = toolNames(events)
      checks.check('no time tool is offered', !tools.some(name => name.startsWith('time_')), `${tools.length} tools`)
      checks.check('no guidance section is registered', guidanceOrder(events) === undefined)
      const order = commitOrder(events)
      checks.check('the user message still gets its notice', order[0] === 'user' && order[1] === 'notice', order.join(' > '))
    },
  },
]

async function runScenario(harness: Harness, home: BenchHome, overlays: Overlays, scenario: Scenario, checks: CheckList): Promise<void> {
  let events: readonly LogEvent[] = []
  let sessionId: string | undefined
  for (const [index, text] of scenario.prompts.entries()) {
    if (index > 0) await new Promise<void>(resolve => setTimeout(resolve, PAUSE_MS))
    const patches = scenario.patches.map(key => overlays[key])
    const input: PromptInput = sessionId === undefined ? { text, patches } : { text, patches, sessionId }
    const result = sendPrompt(harness, home, input)
    sessionId = result.sessionId
    events = result.events
  }
  scenario.check(events, checks)
}

async function main(): Promise<number> {
  const checks = new CheckList()
  const harness = resolveHarness()
  const linked = process.env.BENCH_PLUGIN === 'link'
  const packed = linked ? undefined : packPlugin()
  const home = createHome()
  let keep = process.env.BENCH_KEEP === '1'
  let running = 'the plugin installation'
  try {
    heading(`harness regression (${harness.mode} harness at ${harness.root}; plugin ${linked ? 'linked from the checkout' : 'installed from the tarball'})`)
    installPlugin(harness, home, packed?.file ?? PACKAGE_ROOT)
    const overlays = writeOverlays(harness, home)
    for (const scenario of scenarios) {
      running = scenario.name
      heading(scenario.name)
      await runScenario(harness, home, overlays, scenario, checks)
    }
  } catch (error) {
    // The session logs under the home are the evidence for a run that failed, so the home outlives it.
    keep = true
    console.error(`\nFAILED while running ${running}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    packed?.cleanup()
    if (keep) console.log(`home kept at ${home.home}`)
    else home.cleanup()
  }
  const failed = checks.failures
  heading(`${checks.recorded.length - failed} of ${checks.recorded.length} checks passed`)
  return failed === 0 ? 0 : 1
}

process.exitCode = await main()
