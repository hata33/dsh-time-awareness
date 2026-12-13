/**
 * Optional clock readings for a composition that mounts no other clock
 * context: an eligible step carries one durable, source-attributed reading,
 * throttled per session by `clockRefreshMs`. The throttle reads committed
 * Session state, so it survives a restart.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ResolvedSettings } from './config.ts'
import { SOURCE_KIND } from './source.ts'
import type { TimeState } from './state.ts'
import { formatWeekday, wallClock } from './timefmt.ts'

/**
 * Render one clock reading.
 * @param now - Unix epoch milliseconds of the reading.
 * @param timeZone - IANA zone the reading renders in.
 * @returns text of the form `Current time: 2026-12-12 Saturday 09:32:04 +08:00 (Asia/Shanghai)`.
 */
export function renderClockReading(now: number, timeZone: string): string {
  const clock = wallClock(now, timeZone)
  return `Current time: ${clock.date} ${formatWeekday(now, timeZone)} ${clock.time} ${clock.offset} (${timeZone})`
}

/** Inputs of one append-or-pass decision, separated from Cordis so tests run without a harness. */
export interface ClockStepInput {
  /** The downstream decision this listener may extend. */
  readonly decision: PreStepDecision
  /** Whether the turn's cancellation signal is aborted. */
  readonly aborted: boolean
  /** Unix epoch milliseconds of the reading. */
  readonly now: number
  /** Session event time of the latest committed reading, or null before one. */
  readonly lastClockTime: number | null
  /** Minimum span between two readings in one session; 0 appends on every eligible step. */
  readonly clockRefreshMs: number
  /** IANA zone the reading renders in. */
  readonly timeZone: string
}

/**
 * Decide one clock reading: a rejection, an aborted turn, an empty decision,
 * or a reading committed within `clockRefreshMs` returns the decision
 * untouched, and any other step gains one appended message. An empty decision
 * is a turn boundary the loop settles without a model call; adding the only
 * message would turn it into one. A backward clock reading is the clock's
 * fault rather than a short span, so it never suppresses. The downstream
 * decision and its messages array are never mutated.
 * @param input - the downstream decision, the throttle state, and the rendering zone.
 * @returns the untouched decision, or a copy whose `messages` end with the reading.
 */
export function withClockReading(input: ClockStepInput): PreStepDecision {
  const { decision, aborted, now, lastClockTime, clockRefreshMs, timeZone } = input
  if (decision.kind === 'reject' || aborted || decision.messages.length === 0) return decision
  if (lastClockTime !== null && now >= lastClockTime && now - lastClockTime < clockRefreshMs) return decision
  const reading = renderClockReading(now, timeZone)
  const messages = [...decision.messages, createUserMessage({
    content: [{ type: 'text', text: `<system-reminder>\n${reading}\n</system-reminder>` }],
    source: { kind: SOURCE_KIND, form: 'snapshot', sections: [{ name: SOURCE_KIND, text: reading }] },
  })]
  return { ...decision, messages }
}

/**
 * Register one prepended `agent/pre-step` listener for the lifetime of `ctx`.
 * Steps admitted during activation await the projection registration; a
 * registration failure or owner disposal prevents the request from proceeding.
 * @param ctx - plugin context; the listener is disposed with it.
 * @param settings - the settings every module reads; `clockRefreshMs` 0 appends on every eligible step.
 * @param state - the `timeAwareness` projection once its registration completes.
 * @param clock - the wall clock; defaults to `Date.now`.
 * @returns the listener disposer.
 */
export function installClockReadings(ctx: Context, settings: ResolvedSettings, state: TimeState, clock: () => number = Date.now): () => boolean {
  return ctx.on('agent/pre-step', async (
    { agent, signal },
    next,
  ): Promise<PreStepDecision> => {
    const projection = await state
    ctx.fiber.assertActive()
    const decision = await next()
    return withClockReading({
      decision,
      aborted: signal.aborted,
      now: clock(),
      lastClockTime: projection.stateOf(agent.session).lastClockTime,
      clockRefreshMs: settings.clockRefreshMs,
      timeZone: settings.timeZone,
    })
  }, { prepend: true })
}
