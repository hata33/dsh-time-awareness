/**
 * Send-time notices: when an admitted step carries a message the human typed,
 * add one durable user-role notice directly after it that tells the model when
 * the message was sent and how long after the user's previous message it
 * arrived. Send times come from the committed `agent/inbox/spliced` records
 * the `timeAwareness` projection folds, so the notice is exact for messages
 * that queued while the agent was busy; a message with no retained record gets
 * a notice that states only what the retained history supports.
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
  /** No committed insertion carries the id and older insertions were dropped, so the message was inserted before the oldest retained one. */
  | { readonly kind: 'before-retained'; readonly beforeTime: number }
  /** No committed insertion carries the id; nothing is known about when the message was sent. */
  | { readonly kind: 'unrecorded' }

/**
 * Resolve one message's send-time fact from the recorded insertions.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param id - id of the message being resolved.
 * @returns the send-time fact for the message.
 */
function resolveSendTime(history: InsertHistory, id: string): SendTimeFact {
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
  const oldest = history.userInserts[0]
  return history.userInsertsTruncated && oldest !== undefined
    ? { kind: 'before-retained', beforeTime: oldest.time }
    : { kind: 'unrecorded' }
}

/**
 * Select the zone one notice renders in: the message's own reported zone when
 * its user source carries one the platform accepts, else the configured zone.
 * The zone keeps the spelling it was reported in. A stale or hostile reported
 * value degrades to the configured zone instead of failing the step.
 * @param message - the human message being annotated.
 * @param settings - resolved plugin settings supplying the fallback zone.
 * @returns an IANA zone name the platform accepts.
 */
function noticeZone(message: UserMessage, settings: ResolvedSettings): string {
  const source = message.source
  if (source.kind !== 'user' || !('clientTimeZone' in source)) return settings.timeZone
  const reported = source.clientTimeZone
  if (typeof reported !== 'string') return settings.timeZone
  return canonicalizeTimeZone(reported).kind === 'accepted' ? reported : settings.timeZone
}

/**
 * Render one instant the way every notice states a time.
 * @param time - Unix epoch milliseconds.
 * @param timeZone - zone the instant renders in.
 * @returns the `YYYY-MM-DD HH:mm:ss ±HH:MM` instant and its time of day.
 */
function instantOf(time: number, timeZone: string): { instant: string; time: string } {
  const clock = wallClock(time, timeZone)
  return { instant: `${clock.date} ${clock.time} ${clock.offset}`, time: clock.time }
}

/**
 * Render the model-facing text and the one-line UI summary of one notice.
 * Every interpolated value is a date, time, offset, or duration, so the text
 * cannot close the `<system-reminder>` frame.
 * @param fact - the resolved send-time fact.
 * @param timeZone - zone the stated instants render in.
 * @returns both renderings of the notice.
 */
function renderNotice(fact: SendTimeFact, timeZone: string): { text: string; summary: string } {
  switch (fact.kind) {
    case 'after-previous': {
      const { instant, time } = instantOf(fact.sendTime, timeZone)
      const gap = formatGap(fact.sendTime - fact.previousTime)
      return {
        text: `The user's message was sent at ${instant}, ${gap} after their previous message.`,
        summary: `Sent ${time}, ${gap} after the previous message`,
      }
    }
    case 'first-in-session': {
      const { instant, time } = instantOf(fact.sendTime, timeZone)
      return {
        text: `The user's message was sent at ${instant}. It is the first message in this session.`,
        summary: `Sent ${time}, first message in this session`,
      }
    }
    case 'predecessor-unrecorded': {
      const { instant, time } = instantOf(fact.sendTime, timeZone)
      return { text: `The user's message was sent at ${instant}.`, summary: `Sent ${time}` }
    }
    case 'before-retained': {
      const { instant, time } = instantOf(fact.beforeTime, timeZone)
      return { text: `The user's message was sent before ${instant}.`, summary: `Sent before ${time}` }
    }
    case 'unrecorded':
      return { text: "The time at which the user's message was sent is not recorded.", summary: 'Send time not recorded' }
  }
}

/**
 * Build the send-time notice for one admitted message.
 * @param message - a message proposed for the step.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param settings - resolved plugin settings.
 * @returns the notice message, or undefined when the message is not one the human typed or its gap is below `minGapMs`.
 */
export function sendTimeNotice(
  message: UserMessage,
  history: InsertHistory,
  settings: ResolvedSettings,
): UserMessage | undefined {
  if (!isHumanMessage(message)) return undefined
  const fact = resolveSendTime(history, message.id)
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
 * Extend one entered step with a send-time notice directly after every human
 * message in the admitted batch, so each notice is read with the message it
 * describes. Nothing is mutated: the decision and its messages array are
 * preserved and a new array carries the notices.
 * @param decision - the step decision returned by the downstream chain.
 * @param history - recorded user insertions, oldest first, and whether older ones were dropped.
 * @param settings - resolved plugin settings.
 * @returns the decision with notices added, or the decision itself when no message qualifies.
 */
export function withSendTimeNotices(
  decision: EnteredStep,
  history: InsertHistory,
  settings: ResolvedSettings,
): PreStepDecision {
  const messages: UserMessage[] = []
  let extended = false
  for (const message of decision.messages) {
    messages.push(message)
    const notice = sendTimeNotice(message, history, settings)
    if (notice !== undefined) {
      messages.push(notice)
      extended = true
    }
  }
  return extended ? { ...decision, messages } : decision
}

/**
 * Build the `agent/pre-step` listener that adds send-time notices.
 * The listener awaits the projection registration, so a step admitted during
 * plugin activation waits for it, and stops the request when the owner is
 * disposed or the turn is aborted.
 * @param fiber - the plugin fiber whose disposal must stop the request.
 * @param settings - resolved plugin settings.
 * @param state - the session state projection.
 * @returns the waterfall listener.
 */
export function createPreStepListener(
  fiber: Pick<Fiber, 'assertActive'>,
  settings: ResolvedSettings,
  state: TimeState,
): PreStepListener {
  return async ({ agent, signal }, next) => {
    const handle = await state
    fiber.assertActive()
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    return withSendTimeNotices(decision, handle.stateOf(agent.session), settings)
  }
}

/**
 * Register the send-time notice listener on `ctx`, prepended so the notice is
 * decided around every other pre-step context. Registration is disposed with
 * `ctx`.
 * @param ctx - plugin context.
 * @param settings - resolved plugin settings.
 * @param state - the session state projection.
 */
export function installSendTimeNotices(ctx: Context, settings: ResolvedSettings, state: TimeState): void {
  ctx.on('agent/pre-step', createPreStepListener(ctx.fiber, settings, state), { prepend: true })
}
