import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseLiveArgs } from '../bench/live/args.ts'
import { insertionsOf, turnEvidence } from '../bench/live/evidence.ts'
import type { LogEvent } from '../bench/support/session-log.ts'

/** 2026-12-16T01:36:00Z. */
const NOW = Date.UTC(2026, 11, 16, 1, 36)

function context(seq: number, kind: string): LogEvent {
  return { type: 'user/message', seq, data: { source: { kind } } }
}

function prompt(seq: number): LogEvent {
  return context(seq, 'user')
}

function inserted(seq: number, time: number): LogEvent {
  return { type: 'agent/inbox/spliced', seq, time, data: { inserted: [{ id: `m${seq}`, source: { kind: 'user' } }] } }
}

function call(seq: number, callId: string, name: string, args: string): LogEvent {
  return { type: 'tool/call', seq, data: { callId, name, arguments: args } }
}

function result(seq: number, callId: string, failed = false): LogEvent {
  return { type: 'tool/result', seq, data: { message: { callId, isError: failed } } }
}

/** Two turns: the first with a notice, a first-party reading, a failed call and a shell call; the second with a notice and one call. */
const LOG: readonly LogEvent[] = [
  inserted(1, NOW),
  prompt(2),
  context(3, 'time-awareness'),
  context(4, 'time-context'),
  call(5, 'c1', 'time_diff', '{"from":"2026-12-12 09:00"}'),
  result(6, 'c1', true),
  call(7, 'c2', 'pwsh', '{"command":"Get-Date"}'),
  result(8, 'c2'),
  // The harness removes its claim from the inbox with a splice that inserts nothing.
  { type: 'agent/inbox/spliced', seq: 9, time: NOW + 1_000, data: { target: 'next-step', inserted: [], outcome: 'canceled' } },
  inserted(10, NOW + 270_000),
  prompt(11),
  context(12, 'time-awareness'),
  call(13, 'c3', 'time_now', '{}'),
]

test('insertionsOf dates only the splices that inserted a message the human typed', () => {
  assert.deepEqual(insertionsOf(LOG), [NOW, NOW + 270_000])
  assert.deepEqual(insertionsOf([]), [])
})

test('turnEvidence reads the context and the calls of one turn and stops at the next prompt', () => {
  assert.deepEqual(turnEvidence(LOG, 0), {
    contextKinds: ['time-awareness', 'time-context'],
    tools: [
      { name: 'time_diff', argumentsText: '{"from":"2026-12-12 09:00"}', failed: true },
      { name: 'pwsh', argumentsText: '{"command":"Get-Date"}', failed: false },
    ],
  })
  assert.deepEqual(turnEvidence(LOG, 1), {
    contextKinds: ['time-awareness'],
    tools: [{ name: 'time_now', argumentsText: '{}', failed: false }],
  })
  assert.deepEqual(turnEvidence(LOG, 2), { contextKinds: [], tools: [] })
})

test('the live check is started with a profile and any number of overlays', () => {
  assert.deepEqual(parseLiveArgs(['--profile', 'time-live', '--patch', 'a.yml', '--patch', 'b.yml']), { profile: 'time-live', patches: ['a.yml', 'b.yml'] })
  assert.deepEqual(parseLiveArgs(['--profile', 'time-live']), { profile: 'time-live', patches: [] })
  // Nothing runs until a profile is named.
  assert.throws(() => parseLiveArgs([]), /--profile/)
  assert.throws(() => parseLiveArgs(['--patch', 'a.yml']), /--profile/)
  assert.throws(() => parseLiveArgs(['--profile']), /needs a value/)
  assert.throws(() => parseLiveArgs(['--profile', '--patch']), /needs a value/)
  assert.throws(() => parseLiveArgs(['--sessions', '3']), /expected --profile <name> or --patch <path>/)
})
