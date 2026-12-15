/**
 * Time per operation on the paths the plugin adds: the projection fold on
 * every committed event, the notice and clock listeners on every step, and the
 * three tools. The numbers inform a report and are not a budget, because they
 * depend on the machine.
 * @module
 */

import { performance } from 'node:perf_hooks'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { withSendTimeNotices } from '../../src/annotate.ts'
import type { EnteredStep } from '../../src/annotate.ts'
import { resolveConfig } from '../../src/config.ts'
import { withClockReading } from '../../src/clock.ts'
import { SOURCE_KIND } from '../../src/source.ts'
import { reduceTimeState, USER_INSERT_HISTORY } from '../../src/state.ts'
import type { InsertHistory, TimeAwarenessState, UserInsertion } from '../../src/state.ts'
import { installTimeTools } from '../../src/tools.ts'
import { wallClock } from '../../src/timefmt.ts'
import { formatDuration, measure, measureAsync, medianOf, resultDigest } from '../support/measure.ts'
import type { Timing } from '../support/measure.ts'
import { heading } from '../support/report.ts'

/** 2026-12-13T13:45:00Z. */
const NOW = Date.UTC(2026, 11, 13, 13, 45, 0)
const ZONE = 'Asia/Shanghai'
const SETTINGS = resolveConfig({ timeZone: ZONE })
/** Events of the synthetic log one measurement folds from start to end. */
const LOG_SIZE = 20_000
/** Zones this process never rendered in before, for the first-rendering cost. */
const COLD_ZONES: readonly string[] = [
  'Africa/Cairo', 'America/Sao_Paulo', 'Australia/Sydney', 'Europe/Berlin', 'Europe/Paris', 'America/Chicago',
  'America/Denver', 'Africa/Lagos', 'Asia/Dubai', 'Asia/Jakarta', 'Pacific/Auckland', 'America/Argentina/Buenos_Aires',
  'Europe/Moscow', 'Asia/Seoul', 'Asia/Tokyo', 'Europe/London',
]

let seqValue = 0

const nextSeq = (): SessionSeq => SessionSeq(seqValue++)

function humanMessage(text: string, clientTimeZone?: string): UserMessage {
  const base: { kind: 'user' } = { kind: 'user' }
  const source = clientTimeZone === undefined ? base : { ...base, clientTimeZone }
  return createUserMessage({ content: [{ type: 'text', text }], source })
}

function inserted(message: UserMessage): SessionEvent {
  return { type: 'agent/inbox/spliced', seq: nextSeq(), time: NOW, data: { target: 'next-turn', start: 0, inserted: [message] } }
}

function turnStart(): SessionEvent {
  return { type: 'turn/start', seq: nextSeq(), time: NOW, data: { turn: 1 } }
}

function initialState(): TimeAwarenessState {
  return { userInserts: [], userInsertsTruncated: false, lastClockTime: null }
}

/** A state whose insertion window is full. */
function fullState(): TimeAwarenessState {
  const userInserts: UserInsertion[] = Array.from({ length: USER_INSERT_HISTORY }, (_, index) => ({ id: `m${index}`, time: NOW - index }))
  return { userInserts, userInsertsTruncated: true, lastClockTime: null }
}

function injected(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: 'context another listener added' }],
    source: { kind: SOURCE_KIND, form: 'notice', summary: 'context' },
  })
}

/** An entered step carrying `count` human messages after one injected one, and the history that dates them. */
function stepOf(count: number, clientTimeZone?: string): { decision: EnteredStep; history: InsertHistory } {
  const messages: UserMessage[] = [injected()]
  const userInserts: UserInsertion[] = [{ id: 'predecessor', time: NOW - 3_600_000 }]
  for (let index = 0; index < count; index++) {
    const message = humanMessage(`message ${index}`, clientTimeZone)
    messages.push(message)
    userInserts.push({ id: message.id, time: NOW + index })
  }
  return { decision: { kind: 'enter', messages }, history: { userInserts, userInsertsTruncated: false } }
}

function row(name: string, timing: Timing, scale: string): void {
  console.log(`${name.padEnd(50)} ${formatDuration(timing.median).padStart(12)} ${formatDuration(timing.minimum).padStart(12)} ${formatDuration(timing.p95).padStart(12)}  ${scale}`)
}

/** Print the timing table. */
export async function runPerf(): Promise<void> {
  heading('time per operation (informational: the numbers depend on the machine)')
  console.log(`${'operation'.padEnd(50)} ${'median'.padStart(12)} ${'min'.padStart(12)} ${'p95'.padStart(12)}`)

  const ignored = turnStart()
  row(
    'fold: an event the projection ignores',
    measure({ setup: fullState, run: state => reduceTimeState(state, ignored), iterations: 2_000_000, samples: 15 }),
    'per committed event',
  )
  row(
    'fold: a human insertion into a full window',
    measure({
      setup: () => ({ state: fullState(), messages: Array.from({ length: 5_000 }, (_, index) => humanMessage(`m ${index}`)), cursor: 0 }),
      run: input => {
        const message = input.messages[input.cursor]
        input.cursor += 1
        return message === undefined ? input.state : reduceTimeState(input.state, inserted(message))
      },
      iterations: 5_000,
      samples: 15,
    }),
    'per insertion',
  )
  const log: SessionEvent[] = Array.from({ length: LOG_SIZE }, (_, index) => (index % 10 === 0 ? inserted(humanMessage(`log ${index}`)) : turnStart()))
  row(
    `fold: a log of ${LOG_SIZE} events, one in ten an insertion`,
    measure({
      setup: () => undefined,
      run: () => {
        let state = initialState()
        for (const event of log) state = reduceTimeState(state, event)
        return state.userInserts.length
      },
      iterations: 3,
      samples: 11,
    }),
    'per replay',
  )

  const single = stepOf(1)
  const zoned = stepOf(1, 'America/New_York')
  const batch = stepOf(USER_INSERT_HISTORY)
  row(
    'step: one user message gains its notice',
    measure({ setup: () => single, run: ({ decision, history }) => withSendTimeNotices(decision, history, SETTINGS), iterations: 20_000, samples: 15 }),
    'per step',
  )
  row(
    'step: the same, the message reporting a browser zone',
    measure({ setup: () => zoned, run: ({ decision, history }) => withSendTimeNotices(decision, history, SETTINGS), iterations: 20_000, samples: 15 }),
    'per step',
  )
  row(
    `step: ${USER_INSERT_HISTORY} user messages gain their notices`,
    measure({ setup: () => batch, run: ({ decision, history }) => withSendTimeNotices(decision, history, SETTINGS), iterations: 300, samples: 15 }),
    'per step',
  )

  const decision: EnteredStep = { kind: 'enter', messages: [humanMessage('continue')] }
  row(
    'clock: a reading is appended',
    measure({
      setup: () => undefined,
      run: () => withClockReading({ decision, aborted: false, now: NOW, lastClockTime: null, clockRefreshMs: 600_000, timeZone: ZONE }),
      iterations: 20_000,
      samples: 15,
    }),
    'per step',
  )
  row(
    'clock: the throttle suppresses the reading',
    measure({
      setup: () => undefined,
      run: () => withClockReading({ decision, aborted: false, now: NOW, lastClockTime: NOW - 1_000, clockRefreshMs: 600_000, timeZone: ZONE }),
      iterations: 2_000_000,
      samples: 15,
    }),
    'per step',
  )

  const tools = new Map<string, ToolDefinition>()
  installTimeTools({
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => {}
      },
    },
  }, SETTINGS, () => NOW)
  const context: ToolRunContext = {
    callId: ToolCallId('bench-call'),
    rootCallId: ToolCallId('bench-call'),
    name: 'time_now',
    arguments: {},
    signal: new AbortController().signal,
    // The registry mints executor-internal execution tokens; the benchmark asserts a plain symbol into the brand.
    token: Symbol('bench-execution') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  }
  const calls: readonly (readonly [string, Record<string, unknown>])[] = [
    ['time_now', {}],
    ['time_shift', { datetime: '2028-01-31 09:00:00', amount: 14, unit: 'months' }],
    ['time_diff', { from: '2020-01-01 00:00:00', to: '2026-01-01 00:00:00' }],
  ]
  for (const [name, args] of calls) {
    const tool = tools.get(name)
    if (tool === undefined) throw new Error(`${name} is not registered`)
    row(
      `tool: ${name}`,
      await measureAsync({ setup: () => undefined, run: () => tool.execute({ ...args }, context), iterations: 2_000, samples: 15 }),
      'per call',
    )
  }

  const cold = COLD_ZONES.map(zone => {
    const started = performance.now()
    wallClock(NOW, zone)
    return (performance.now() - started) * 1e6
  })
  console.log(`first rendering in a zone not rendered in before: median ${formatDuration(medianOf(cold))} over ${cold.length} zones`)

  console.log(`result digest ${resultDigest()}`)
}
