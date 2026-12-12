/**
 * The message source of every user-role message this plugin appends to a step.
 * @module
 */

import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** A time fact this plugin appended: a clock snapshot or a send-time notice. */
    'time-awareness': { kind: 'time-awareness' } & ContextFormed
  }
}

/** `MessageSource.kind` of the messages this plugin appends. */
export type TimeSourceKind = 'time-awareness'

/** `MessageSource.kind` of the messages this plugin appends. */
export const SOURCE_KIND: TimeSourceKind = 'time-awareness'

/**
 * Whether a user-role message is one the human typed, as opposed to injected
 * context, a plugin reminder, or another agent's relay.
 * @param message - the message to classify.
 * @returns true when the harness attributes the message to the human user.
 */
export function isHumanMessage(message: UserMessage): boolean {
  return message.source.kind === 'user'
}

/**
 * Whether a message is a clock reading this plugin appended.
 * @param message - the message to classify.
 * @returns true for this plugin's `snapshot`-form message.
 */
export function isClockReading(message: UserMessage): boolean {
  return message.source.kind === SOURCE_KIND && message.source.form === 'snapshot'
}
