/**
 * Send-time notices: when an admitted step carries a message the human typed,
 * append one durable user-role notice telling the model when that message was
 * sent and how long after the user's previous message it arrived. Send times
 * come from the committed `agent/inbox/spliced` records the `timeAwareness`
 * projection folds, so the notice is exact for messages that queued while the
 * agent was busy; a message missing from the projection falls back to the
 * preparation clock reading and is labeled approximate.
 * @module
 */

import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { canonicalizeTimeZone } from '@deepseek-ai/dsh-util-time'
import type { ResolvedSettings } from './config.ts'
import { SOURCE_KIND, isHumanMessage } from './source.ts'
import type { InsertHistory, TimeState } from './state.ts'
import { formatGap, wallClock } from './timefmt.ts'

/** Payload of the `agent/pre-step` waterfall, restated from the agent event contract. */
export interface PreStepPayload {
  /** The agent proposing the step; the listener reads its session only. */
  readonly agent: Agent
  /** Messages removed from the inbox for this step. */
  readonly messages: UserMessage[]
  /** The turn that will own the step. */
  readonly turn: number
  /** The step proposed by the loop. */
  readonly step: number
  /** The current turn's cancellation signal. */
  readonly signal: AbortSignal
  /** Captured step selection, retained across retries. */
  readonly modelSelection: Readonly<ModelSelection>
}

/** The `agent/pre-step` listener contract, with `this` left unbound. */
export type PreStepListener = (
  payload: PreStepPayload,
  next: () => Promise<PreStepDecision>,
) => Promise<PreStepDecision>

/** The enter variant of {@link PreStepDecision}; a rejection carries no messages to extend. */
export type EnteredStep = Extract<PreStepDecision, { kind: 'enter' }>

/**
 * How the send time of one human message is known. Each variant states only
 * what the recorded history supports.
 */
type SendTimeFact =
  /** The committed insertion time, with the user's previous insertion recorded before it. */
  | { readonly kind: 'after-previous'; readonly sendTime: number; readonly previousTime: number }
  /** The committed insertion time of the session's first user message. */
  | { readonly kind: 'first-in-session'; readonly sendTime: number }
  /** The committed insertion time of the oldest retained entry after older ones were dropped. */
  | { readonly kind: 'predecessor-unrecorded'; readonly sendTime: number }
  /** No committed insertion carries the id; the preparation clock reading stands in. */
  | { readonly kind: 'unrecorded'; readonly sendTime: number }

/**
 * Resolve one message's send-time fact from the recorded insertions.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param id - id of the message being resolved.
 * @param fallbackTime - preparation clock reading, Unix epoch milliseconds.
 * @returns the send-time fact for the message.
 */
function resolveSendTime(history: InsertHistory, id: string, fallbackTime: number): SendTimeFact {
  let previousTime: number | undefined
  for (const entry of history.userInserts) {
    if (entry.id === id) {
      if (previousTime !== undefined) return { kind: 'after-previous', sendTime: entry.time, previousTime }
      return history.userInsertsTruncated
        ? { kind: 'predecessor-unrecorded', sendTime: entry.time }
        : { kind: 'first-in-session', sendTime: entry.time }
    }
    previousTime = entry.time
  }
  return { kind: 'unrecorded', sendTime: fallbackTime }
}

/**
 * Select the zone one notice renders in: the message's own reported zone when
 * its user source carries one the platform accepts, else the configured zone.
 * A stale or hostile reported value degrades to the configured zone instead of
 * failing the step; the accepted value is canonicalized like
 * `@deepseek-ai/dsh-time-context` canonicalizes its request zone.
 * @param message - the human message being annotated.
 * @param settings - resolved plugin settings supplying the fallback zone.
 * @returns a canonical IANA zone name.
 */
function noticeZone(message: UserMessage, settings: ResolvedSettings): string {
  const source = message.source
  if (source.kind !== 'user' || !('clientTimeZone' in source)) return settings.timeZone
  const reported = source.clientTimeZone
  if (typeof reported !== 'string') return settings.timeZone
  const canonical = canonicalizeTimeZone(reported)
  return canonical.kind === 'accepted' ? canonical.timeZone : settings.timeZone
}

/**
 * Render the model-facing text and the one-line UI summary of one notice.
 * Every interpolated value is a date, time, offset, or duration, so the text
 * cannot close the `<system-reminder>` frame.
 * @param fact - the resolved send-time fact.
 * @param timeZone - canonical zone the instant renders in.
 * @returns both renderings of the notice.
 */
function renderNotice(fact: SendTimeFact, timeZone: string): { text: string; summary: string } {
  const clock = wallClock(fact.sendTime, timeZone)
  const instant = `${clock.date} ${clock.time} ${clock.offset}`
  switch (fact.kind) {
    case 'after-previous': {
      const gap = formatGap(fact.sendTime - fact.previousTime)
      return {
        text: `The user's message was sent at ${instant}, ${gap} after their previous message.`,
        summary: `Sent ${clock.time}, ${gap} after the previous message`,
      }
    }
    case 'first-in-session':
      return {
        text: `The user's message was sent at ${instant}. It is the first message in this session.`,
        summary: `Sent ${clock.time}, first message in this session`,
      }
    case 'predecessor-unrecorded':
      return { text: `The user's message was sent at ${instant}.`, summary: `Sent ${clock.time}` }
    case 'unrecorded':
      return { text: `The user's message was received at about ${instant}.`, summary: `Received about ${clock.time}` }
  }
}

/**
 * Build the send-time notice for one admitted message.
 * @param message - a message proposed for the step.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param settings - resolved plugin settings.
 * @param fallbackTime - preparation clock reading used when the message id is unrecorded, Unix epoch milliseconds.
 * @returns the notice message, or undefined when the message is not one the human typed or its gap is below `minGapMs`.
 */
export function sendTimeNotice(
  message: UserMessage,
  history: InsertHistory,
  settings: ResolvedSettings,
  fallbackTime: number,
): UserMessage | undefined {
  if (!isHumanMessage(message)) return undefined
  const fact = resolveSendTime(history, message.id, fallbackTime)
  // A backward clock reading reads as no gap rather than dropping the notice.
  if (fact.kind === 'after-previous' && Math.max(0, fact.sendTime - fact.previousTime) < settings.minGapMs) {
    return undefined
  }
  const { text, summary } = renderNotice(fact, noticeZone(message, settings))
  return createUserMessage({
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
    source: { kind: SOURCE_KIND, form: 'notice', summary: boundContextSummary(summary) },
  })
}

/**
 * Extend one entered step with a notice after every human message in the
 * admitted batch, in batch order. Nothing is mutated: the decision and its
 * messages array are preserved and a new array carries the appended notices.
 * @param decision - the step decision returned by the downstream chain.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param settings - resolved plugin settings.
 * @param fallbackTime - preparation clock reading for unrecorded ids, Unix epoch milliseconds.
 * @returns the decision with notices appended, or the decision itself when no message qualifies.
 */
export function appendSendTimeNotices(
  decision: EnteredStep,
  history: InsertHistory,
  settings: ResolvedSettings,
  fallbackTime: number,
): PreStepDecision {
  const notices: UserMessage[] = []
  for (const message of decision.messages) {
    const notice = sendTimeNotice(message, history, settings, fallbackTime)
    if (notice !== undefined) notices.push(notice)
  }
  if (notices.length === 0) return decision
  return { ...decision, messages: [...decision.messages, ...notices] }
}

/**
 * Build the `agent/pre-step` listener that appends send-time notices.
 * The listener awaits the projection registration, so a step admitted during
 * plugin activation waits for it, and stops the request when the owner is
 * disposed or the turn is aborted.
 * @param fiber - the plugin fiber whose disposal must stop the request.
 * @param settings - resolved plugin settings.
 * @param state - the session state projection.
 * @param clock - preparation clock reading for unrecorded send times.
 * @returns the waterfall listener.
 */
export function createPreStepListener(
  fiber: Pick<Fiber, 'assertActive'>,
  settings: ResolvedSettings,
  state: TimeState,
  clock: () => number,
): PreStepListener {
  return async ({ agent, signal }, next) => {
    const handle = await state
    fiber.assertActive()
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    return appendSendTimeNotices(decision, handle.stateOf(agent.session), settings, clock())
  }
}

/**
 * Register the send-time notice listener on `ctx`, prepended so the notice is
 * decided around every other pre-step context. Registration is disposed with
 * `ctx`.
 * @param ctx - plugin context.
 * @param settings - resolved plugin settings.
 * @param state - the session state projection.
 * @param clock - preparation clock reading for unrecorded send times; defaults to `Date.now`.
 */
export function installSendTimeNotices(
  ctx: Context,
  settings: ResolvedSettings,
  state: TimeState,
  clock: () => number = Date.now,
): void {
  ctx.on('agent/pre-step', createPreStepListener(ctx.fiber, settings, state, clock), { prepend: true })
}
