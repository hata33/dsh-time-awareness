import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SOURCE_KIND } from '../src/source.ts'
import { reduceTimeState, USER_INSERT_HISTORY } from '../src/state.ts'
import type { TimeAwarenessState } from '../src/state.ts'

let nextSeqValue = 0

/** Committed events carry branded sequence numbers; the brand constructor admits a fresh value per fabricated event. */
function nextSeq(): SessionSeq {
  return SessionSeq(nextSeqValue++)
}

/** Fields of one committed inbox splice as the host writes them. */
interface SpliceFields {
  readonly target: 'next-turn' | 'next-step'
  readonly start: number
  readonly removedCount?: number
  readonly inserted: readonly UserMessage[]
  readonly outcome?: 'canceled'
}

/** One committed inbox splice as the projection fold receives it. */
function spliceEvent(fields: SpliceFields, time: number): SessionEvent {
  return { type: 'agent/inbox/spliced', seq: nextSeq(), time, data: { ...fields, inserted: [...fields.inserted] } }
}

/** One committed insertion of `inserted` at the front of the turn queue. */
function splicedEvent(inserted: readonly UserMessage[], time: number): SessionEvent {
  return spliceEvent({ target: 'next-turn', start: 0, inserted }, time)
}

/** One committed user-message surface event. */
function messageEvent(message: UserMessage, time: number): SessionEvent {
  return { type: 'user/message', seq: nextSeq(), time, data: message, surfaceOp: 'append' }
}

function humanMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function clockReading(): UserMessage {
  const text = 'Time sampled while preparing this step.'
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: SOURCE_KIND, form: 'snapshot', sections: [{ name: SOURCE_KIND, text }] },
  })
}

function sendNotice(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: '<system-reminder>\nSent 09:32:04.\n</system-reminder>' }],
    source: { kind: SOURCE_KIND, form: 'notice', summary: 'Sent 09:32:04' },
  })
}

function initialState(): TimeAwarenessState {
  return { userInserts: [], userInsertsTruncated: false, lastClockTime: null }
}

test('records human insertions with the committed event time', () => {
  const first = humanMessage('first')
  const second = humanMessage('second')
  let state = reduceTimeState(initialState(), splicedEvent([first], 1000))
  state = reduceTimeState(state, splicedEvent([second], 2500))
  assert.deepEqual(state.userInserts, [
    { id: first.id, time: 1000 },
    { id: second.id, time: 2500 },
  ])
})

test('records every human message of one splice, in order', () => {
  const messages = [humanMessage('a'), humanMessage('b')]
  const state = reduceTimeState(initialState(), splicedEvent(messages, 1000))
  assert.deepEqual(state.userInserts, messages.map(message => ({ id: message.id, time: 1000 })))
})

test('ignores non-human inserted messages', () => {
  const human = humanMessage('typed by the user')
  const state = reduceTimeState(initialState(), splicedEvent([clockReading(), sendNotice(), human], 1000))
  assert.deepEqual(state.userInserts, [{ id: human.id, time: 1000 }])
})

test('a message the host re-queues under its id keeps its first insertion time', () => {
  const returned = humanMessage('claimed by a turn that was interrupted, then returned')
  const meanwhile = humanMessage('typed while the turn ran')
  let state = reduceTimeState(initialState(), splicedEvent([returned], 1000))
  state = reduceTimeState(state, splicedEvent([meanwhile], 2000))
  // `returnClaim` and a steer splice the same message again; a later splice time is not when the user sent it.
  const steered = humanMessage('steered')
  const requeued: SessionEvent = spliceEvent({ target: 'next-step', start: 0, inserted: [returned, steered] }, 5000)
  const next = reduceTimeState(state, requeued)
  assert.deepEqual(next.userInserts, [
    { id: returned.id, time: 1000 },
    { id: meanwhile.id, time: 2000 },
    { id: steered.id, time: 5000 },
  ])
  assert.equal(reduceTimeState(next, splicedEvent([returned], 9000)), next, 'a splice that adds no new message returns the state itself')
})

test('a claim or a canceled clear that inserts nothing leaves the state untouched', () => {
  const queued = humanMessage('queued')
  const steered = humanMessage('steered')
  let state = reduceTimeState(initialState(), splicedEvent([queued], 1000))
  state = reduceTimeState(state, spliceEvent({ target: 'next-step', start: 0, inserted: [steered] }, 1500))
  const claim: SessionEvent = spliceEvent({ target: 'next-step', start: 0, removedCount: 1, inserted: [] }, 2000)
  const clear: SessionEvent = spliceEvent({ target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }, 3000)
  assert.equal(reduceTimeState(state, claim), state)
  assert.equal(reduceTimeState(state, clear), state)
})

test('returns the same state reference when the event changes nothing', () => {
  const state = initialState()
  const turnStart: SessionEvent = { type: 'turn/start', seq: nextSeq(), time: 5, data: { turn: 1 } }
  assert.equal(reduceTimeState(state, turnStart), state)
  assert.equal(reduceTimeState(state, splicedEvent([], 5)), state)
  assert.equal(reduceTimeState(state, messageEvent(humanMessage('hello'), 5)), state)
  assert.equal(reduceTimeState(state, messageEvent(sendNotice(), 5)), state)
})

test('bounds the recorded insertions, dropping the oldest and recording the drop', () => {
  let state = initialState()
  const inserted: UserMessage[] = []
  for (let index = 0; index < USER_INSERT_HISTORY + 2; index++) {
    const message = humanMessage(`m${index}`)
    inserted.push(message)
    state = reduceTimeState(state, splicedEvent([message], 1000 + index))
    if (index === USER_INSERT_HISTORY - 1) {
      assert.equal(state.userInserts.length, USER_INSERT_HISTORY)
      assert.equal(state.userInsertsTruncated, false, 'a full but untruncated history still starts at the first message')
    }
  }
  assert.equal(USER_INSERT_HISTORY, 64, 'one admitted batch is the whole next-step queue plus one next-turn message')
  assert.equal(state.userInserts.length, USER_INSERT_HISTORY)
  assert.equal(state.userInsertsTruncated, true)
  assert.deepEqual(state.userInserts, inserted.slice(2).map((message, index) => ({ id: message.id, time: 1002 + index })))
  // A splice that inserts nothing of the user's must not reset the drop record.
  assert.equal(reduceTimeState(state, splicedEvent([clockReading()], 5000)).userInsertsTruncated, true)
})

test('records lastClockTime only for this plugin snapshot-form messages', () => {
  let state = initialState()
  state = reduceTimeState(state, messageEvent(humanMessage('hello'), 1000))
  assert.equal(state.lastClockTime, null)
  state = reduceTimeState(state, messageEvent(sendNotice(), 1001))
  assert.equal(state.lastClockTime, null)
  state = reduceTimeState(state, messageEvent(clockReading(), 1002))
  assert.equal(state.lastClockTime, 1002)
  state = reduceTimeState(state, messageEvent(clockReading(), 2000))
  assert.equal(state.lastClockTime, 2000)
})
