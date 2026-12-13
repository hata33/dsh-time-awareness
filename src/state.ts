/**
 * Durable per-session facts this plugin reads: when the user's messages entered
 * the inbox, and when this plugin last appended a clock reading. Both derive
 * from committed Session events, so a resumed session answers without
 * in-memory history.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z as zod } from 'zod'
import { isClockReading, isHumanMessage } from './source.ts'

/** One user-authored message insertion the projection observed. */
export interface UserInsertion {
  /** `MessageId` of the inserted message. */
  readonly id: string
  /** Session event time of the insertion, in Unix epoch milliseconds. */
  readonly time: number
}

/** Checkpointed state of the `timeAwareness` projection. */
export interface TimeAwarenessState {
  /** Latest user-authored inbox insertions, one per message, oldest first, at most {@link USER_INSERT_HISTORY} entries. */
  readonly userInserts: readonly UserInsertion[]
  /** Whether older user insertions were dropped from `userInserts`; the oldest retained entry is then not the session's first message. */
  readonly userInsertsTruncated: boolean
  /** Session event time of the latest clock reading this plugin committed, or null before one. */
  readonly lastClockTime: number | null
}

/** The insertion history a send-time notice is resolved against. */
export type InsertHistory = Pick<TimeAwarenessState, 'userInserts' | 'userInsertsTruncated'>

const timeAwarenessStateSchema: zod.ZodType<TimeAwarenessState> = zod.object({
  userInserts: zod.array(zod.object({ id: zod.string(), time: zod.number() })),
  userInsertsTruncated: zod.boolean(),
  lastClockTime: zod.number().nullable(),
})

/** User insertions retained. One admitted batch is the whole `next-step` queue plus one `next-turn` message, so the window exceeds any queue a person fills; past it a notice states only the bound the window supports. */
export const USER_INSERT_HISTORY: number = 64

/** The projection once its registration completes. */
export type TimeState = Promise<ProjectionHandle<TimeAwarenessState>>

/** Literal type of {@link TIME_STATE_KEY}. */
export type TimeStateKey = 'timeAwareness'

/** Projection key; host-only, so no client view is published. */
export const TIME_STATE_KEY: TimeStateKey = 'timeAwareness'

/**
 * Fold one committed event into the state.
 * @param state - the state before the event.
 * @param event - the committed event.
 * @returns the next state, or `state` itself when the event changes nothing.
 */
export function reduceTimeState(state: TimeAwarenessState, event: SessionEvent): TimeAwarenessState {
  if (event.type === 'agent/inbox/spliced') {
    // An interrupted turn returns its claims and a steered message is re-queued under the same id; only the first insertion is when the user sent it.
    const recorded = new Set(state.userInserts.map(entry => entry.id))
    const inserted = event.data.inserted.filter(message => isHumanMessage(message) && !recorded.has(message.id))
    if (inserted.length === 0) return state
    const combined = [...state.userInserts, ...inserted.map(message => ({ id: message.id, time: event.time }))]
    const userInserts = combined.length > USER_INSERT_HISTORY ? combined.slice(-USER_INSERT_HISTORY) : combined
    return {
      ...state,
      userInserts,
      userInsertsTruncated: state.userInsertsTruncated || userInserts.length < combined.length,
    }
  }
  if (event.type === 'user/message' && isClockReading(event.data)) {
    return { ...state, lastClockTime: event.time }
  }
  return state
}

/**
 * Register the `timeAwareness` projection on the calling context's fiber.
 * The type arguments are explicit: inferring them makes the checker try the
 * wired-unit overload first, whose key union covers every projection declared
 * in the program and exhausts the instantiation depth.
 * @param ctx - plugin context; disposal releases the registration.
 * @returns the projection handle once registration completes.
 */
export function registerTimeState(ctx: Context): TimeState {
  return ctx.sessionProjections.register<TimeStateKey, TimeAwarenessState>({
    key: TIME_STATE_KEY,
    stateVersion: 2,
    stateSchema: timeAwarenessStateSchema,
    init: () => ({ userInserts: [], userInsertsTruncated: false, lastClockTime: null }),
    apply: (state, event) => reduceTimeState(state, event),
  })
}
