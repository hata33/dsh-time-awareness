import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SOURCE_KIND } from '../src/source.ts'
import { USER_INSERT_HISTORY, reduceTimeState } from '../src/state.ts'
import type { TimeAwarenessState } from '../src/state.ts'

let nextSeqValue = 0

/** Committed events carry branded sequence numbers; the brand constructor admits a fresh value per fabricated event. */
function nextSeq(): SessionSeq {
  return SessionSeq(nextSeqValue++)
}

/** One committed inbox splice as the projection fold receives it. */
function splicedEvent(inserted: readonly UserMessage[], time: number): SessionEvent {
  return {
    type: 'agent/inbox/spliced',
    seq: nextSeq(),
    time,
    data: { target: 'next-turn', start: 0, inserted: [...inserted] },
  }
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

test('ignores non-human inserted messages', () => {
  const human = humanMessage('typed by the user')
  const state = reduceTimeState(initialState(), splicedEvent([clockReading(), sendNotice(), human], 1000))
  assert.deepEqual(state.userInserts, [{ id: human.id, time: 1000 }])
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
  for (let index = 0; index < 10; index++) {
    const message = humanMessage(`m${index}`)
    inserted.push(message)
    state = reduceTimeState(state, splicedEvent([message], 1000 + index))
    if (index === USER_INSERT_HISTORY - 1) {
      assert.equal(state.userInserts.length, USER_INSERT_HISTORY)
      assert.equal(state.userInsertsTruncated, false, 'a full but untruncated history still starts at the first message')
    }
  }
  assert.equal(USER_INSERT_HISTORY, 8)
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
