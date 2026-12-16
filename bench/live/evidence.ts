/**
 * What a live session log says about each turn: when the prompt was inserted,
 * which context followed it, and which tools the model called.
 * @module
 */

import type { LogEvent } from '../support/session-log.ts'

/** One tool call of a turn. */
export interface ToolCallRecord {
  readonly name: string
  /** Arguments as the model wrote them, JSON text. */
  readonly argumentsText: string
  /** Whether the call's result reports a failure. */
  readonly failed: boolean
}

/** What one turn of a session committed. */
export interface TurnEvidence {
  /** Source kinds of the user-role context committed after the prompt, in commit order. */
  readonly contextKinds: readonly string[]
  /** Tool calls in order. */
  readonly tools: readonly ToolCallRecord[]
}

/**
 * When each message the human typed was inserted.
 * @param events - the events of one session, in commit order.
 * @returns epoch milliseconds, oldest first.
 */
export function insertionsOf(events: readonly LogEvent[]): number[] {
  const found: number[] = []
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced' || event.time === undefined) continue
    if ((event.data?.inserted ?? []).some(message => message.source?.kind === 'user')) found.push(event.time)
  }
  return found
}

/**
 * Read one turn of a session.
 * @param events - the events of one session, in commit order.
 * @param turn - the zero-based index of the turn among the turns the human started.
 * @returns the context and tool calls committed between this turn's prompt and the next one.
 */
export function turnEvidence(events: readonly LogEvent[], turn: number): TurnEvidence {
  let seen = -1
  let inside = false
  const contextKinds: string[] = []
  const calls = new Map<string, ToolCallRecord>()
  for (const event of events) {
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      seen += 1
      if (inside) break
      if (seen === turn) inside = true
      continue
    }
    if (!inside) continue
    if (event.type === 'user/message' && event.data?.source?.kind !== undefined) contextKinds.push(event.data.source.kind)
    if (event.type === 'tool/call' && event.data?.callId !== undefined && event.data.name !== undefined) {
      calls.set(event.data.callId, { name: event.data.name, argumentsText: event.data.arguments ?? '', failed: false })
    }
    if (event.type === 'tool/result' && event.data?.message?.callId !== undefined && event.data.message.isError === true) {
      const call = calls.get(event.data.message.callId)
      if (call !== undefined) calls.set(event.data.message.callId, { ...call, failed: true })
    }
  }
  return { contextKinds, tools: [...calls.values()] }
}
