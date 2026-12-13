import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Fiber } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createPreStepListener, sendTimeNotice, withSendTimeNotices } from '../src/annotate.ts'
import type { EnteredStep, PreStepPayload } from '../src/annotate.ts'
import { resolveConfig } from '../src/config.ts'
import { SOURCE_KIND } from '../src/source.ts'
import { reduceTimeState } from '../src/state.ts'
import type { InsertHistory, TimeAwarenessState, TimeState, UserInsertion } from '../src/state.ts'

const SHANGHAI = 'Asia/Shanghai'
const NEW_YORK = 'America/New_York'
/** 2026-12-12T01:32:04Z; 09:32:04 +08:00 in Shanghai and 2026-12-11 20:32:04 -05:00 in New York. */
const FIRST = Date.UTC(2026, 11, 12, 1, 32, 4)
/** 3m 5s after FIRST. */
const SECOND = FIRST + 185_000
/** One exact hour. */
const HOUR = 3_600_000

const settings = resolveConfig({ timeZone: SHANGHAI })
const strictGap = resolveConfig({ timeZone: SHANGHAI, minGapMs: 120_000 })

/**
 * Fabricate one pre-step payload. A live Agent owns the whole driver runtime,
 * which a unit test cannot construct, and the listener reads only the session
 * identity, so the stub asserts that one member.
 */
function preStepPayload(messages: readonly UserMessage[], signal: AbortSignal): PreStepPayload {
  return {
    agent: { session: {} } as Agent,
    messages: [...messages],
    turn: 2,
    step: 1,
    signal,
    modelSelection: { provider: 'test-provider', model: 'test-model' },
  }
}

function humanMessage(text: string, clientTimeZone?: string): UserMessage {
  const base: { kind: 'user' } = { kind: 'user' }
  // The browser zone travels outside the published MessageSourceMap, so it is
  // attached by spread; an optional property would violate exactOptionalPropertyTypes.
  const source = clientTimeZone === undefined ? base : { ...base, clientTimeZone }
  return createUserMessage({ content: [{ type: 'text', text }], source })
}

function injectedReminder(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: 'A scheduled reminder.' }],
    source: { kind: SOURCE_KIND, form: 'notice', summary: 'A reminder fired' },
  })
}

let nextSeqValue = 0

/** One committed insertion of `inserted` at the front of the turn queue, as the projection fold receives it. */
function splicedEvent(inserted: readonly UserMessage[], time: number): SessionEvent {
  // Committed events carry branded sequence numbers; the brand constructor admits a fresh value per fabricated event.
  return { type: 'agent/inbox/spliced', seq: SessionSeq(nextSeqValue++), time, data: { target: 'next-turn', start: 0, inserted: [...inserted] } }
}

function insertionOf(message: UserMessage, time: number): UserInsertion {
  return { id: message.id, time }
}

/** Recorded history in which no insertion was dropped. */
function historyOf(...entries: readonly UserInsertion[]): InsertHistory {
  return { userInserts: entries, userInsertsTruncated: false }
}

function stateWith(userInserts: readonly UserInsertion[], userInsertsTruncated = false): TimeState {
  const state: TimeAwarenessState = { userInserts, userInsertsTruncated, lastClockTime: null }
  return Promise.resolve({
    stateOf: () => state,
    readerFor: () => () => state,
    dispose: async () => {},
  })
}

function enterDecision(messages: readonly UserMessage[], startsRequestSeries?: true): EnteredStep {
  return startsRequestSeries === undefined
    ? { kind: 'enter', messages: [...messages] }
    : { kind: 'enter', messages: [...messages], startsRequestSeries }
}

/** The one decision `next()` returns, counting the calls. */
function downstream(decision: PreStepDecision): { next: () => Promise<PreStepDecision>; calls: () => number } {
  let calls = 0
  return { next: async () => { calls++; return decision }, calls: () => calls }
}

function textOf(message: UserMessage): string {
  const block = message.content[0]
  assert.ok(block !== undefined && block.type === 'text')
  return block.text
}

function framed(text: string): string {
  return `<system-reminder>\n${text}\n</system-reminder>`
}

function summaryOf(message: UserMessage): string {
  const source = message.source
  assert.ok(source.kind === SOURCE_KIND && source.form === 'notice')
  return source.summary
}

/** The message at `index`, failing the test when the decision is shorter. */
function messageAt(decision: PreStepDecision, index: number): UserMessage {
  assert.ok(decision.kind === 'enter')
  const message = decision.messages[index]
  assert.ok(message !== undefined, `the decision has no message ${index}`)
  return message
}

test('a queued message is annotated with its committed send time and gap', () => {
  const message = humanMessage('queued while busy')
  const notice = sendTimeNotice(message, historyOf({ id: 'earlier', time: FIRST }, insertionOf(message, SECOND)), settings)
  assert.ok(notice !== undefined)
  assert.equal(
    textOf(notice),
    framed("The user's message was sent at 2026-12-12 09:35:09 +08:00, 3m 5s after their previous message."),
  )
  assert.deepEqual(notice.source, {
    kind: SOURCE_KIND,
    form: 'notice',
    summary: 'Sent 09:35:09, 3m 5s after the previous message',
  })
  const block = notice.content[0]
  assert.ok(block !== undefined && block.type === 'text')
  assert.deepEqual(notice.content, [{ type: 'text', text: block.text }])
})

test('the first recorded message says it is the first in the session', () => {
  const message = humanMessage('first contact')
  const notice = sendTimeNotice(message, historyOf(insertionOf(message, FIRST)), settings)
  assert.ok(notice !== undefined)
  assert.equal(
    textOf(notice),
    framed("The user's message was sent at 2026-12-12 09:32:04 +08:00. It is the first message in this session."),
  )
  assert.equal(summaryOf(notice), 'Sent 09:32:04, first message in this session')
})

test('the oldest retained entry after a drop makes no first-message claim', () => {
  const message = humanMessage('oldest of a long queue')
  const notice = sendTimeNotice(
    message,
    { userInserts: [insertionOf(message, FIRST)], userInsertsTruncated: true },
    settings,
  )
  assert.ok(notice !== undefined)
  assert.equal(textOf(notice), framed("The user's message was sent at 2026-12-12 09:32:04 +08:00."))
  assert.equal(summaryOf(notice), 'Sent 09:32:04')
})

test('a first message is annotated even below minGapMs; a short gap is skipped', () => {
  const first = humanMessage('first')
  const quick = humanMessage('quick follow-up')
  const later = humanMessage('much later')
  const history = historyOf(
    insertionOf(first, FIRST),
    insertionOf(quick, FIRST + 5_000),
    insertionOf(later, FIRST + 185_000),
  )
  assert.ok(sendTimeNotice(first, history, strictGap) !== undefined)
  assert.equal(sendTimeNotice(quick, history, strictGap), undefined)
  assert.ok(sendTimeNotice(later, history, strictGap) !== undefined)
})

test('a backward clock reading reads as no gap instead of dropping the notice', () => {
  const earlier = humanMessage('sent second, stamped first')
  const later = humanMessage('sent first, stamped second')
  const history = historyOf(insertionOf(later, SECOND), insertionOf(earlier, FIRST))
  const notice = sendTimeNotice(earlier, history, settings)
  assert.ok(notice !== undefined)
  assert.match(textOf(notice), /, 0s after their previous message\./)
  assert.equal(sendTimeNotice(earlier, history, strictGap), undefined, 'a clamped gap of zero is still below a positive minGapMs')
})

test('an unrecorded id states only what the retained history supports', () => {
  const message = humanMessage('no committed insertion carries this id')
  const besideRetained = sendTimeNotice(message, historyOf({ id: 'earlier', time: FIRST }), settings)
  assert.ok(besideRetained !== undefined)
  assert.equal(textOf(besideRetained), framed("The time at which the user's message was sent is not recorded."))
  assert.equal(summaryOf(besideRetained), 'Send time not recorded')
  const nothingRetained = sendTimeNotice(message, historyOf(), settings)
  assert.ok(nothingRetained !== undefined)
  assert.equal(textOf(nothingRetained), framed("The time at which the user's message was sent is not recorded."))
  // Once older insertions were dropped, an unrecorded message precedes every retained one.
  const afterDrop = sendTimeNotice(message, { userInserts: [{ id: 'oldest', time: SECOND }], userInsertsTruncated: true }, settings)
  assert.ok(afterDrop !== undefined)
  assert.equal(textOf(afterDrop), framed("The user's message was sent before 2026-12-12 09:35:09 +08:00."))
  assert.equal(summaryOf(afterDrop), 'Sent before 09:35:09')
})

test('non-human messages get no notice and the decision is extended without mutation', () => {
  const reminder = injectedReminder()
  assert.equal(sendTimeNotice(reminder, historyOf(), settings), undefined)
  const first = humanMessage('first')
  const second = humanMessage('second')
  const decision = enterDecision([reminder, first, second])
  const before = [...decision.messages]
  const result = withSendTimeNotices(decision, historyOf(insertionOf(first, FIRST), insertionOf(second, SECOND)), settings)
  assert.ok(result.kind === 'enter')
  assert.deepEqual(decision.messages, before)
  assert.deepEqual(
    result.messages.map(message => (message === reminder ? 'reminder' : message === first || message === second ? 'human' : 'notice')),
    ['reminder', 'human', 'notice', 'human', 'notice'],
  )
  assert.match(textOf(messageAt(result, 2)), /09:32:04/)
  assert.match(textOf(messageAt(result, 4)), /09:35:09/)
  const reminderOnly = enterDecision([reminder])
  assert.equal(withSendTimeNotices(reminderOnly, historyOf(), settings), reminderOnly)
})

test('each notice directly follows the message it describes, whatever else the batch carries', () => {
  const injectedFirst = injectedReminder()
  const injectedSecond = injectedReminder()
  const steeredFirst = humanMessage('first steering message')
  const steeredSecond = humanMessage('second steering message')
  // A claim admits the whole next-step queue, where injected context and steering messages interleave.
  const decision = enterDecision([injectedFirst, steeredFirst, injectedSecond, steeredSecond])
  const history = historyOf(insertionOf(steeredFirst, FIRST), insertionOf(steeredSecond, SECOND))
  const result = withSendTimeNotices(decision, history, settings)
  assert.deepEqual(
    result.kind === 'enter'
      ? result.messages.map(message => (message === injectedFirst || message === injectedSecond ? 'injected' : message === steeredFirst || message === steeredSecond ? 'human' : 'notice'))
      : [],
    ['injected', 'human', 'notice', 'injected', 'human', 'notice'],
  )
  assert.match(textOf(messageAt(result, 2)), /sent at 2026-12-12 09:32:04 \+08:00\. It is the first message/)
  assert.match(textOf(messageAt(result, 5)), /sent at 2026-12-12 09:35:09 \+08:00, 3m 5s after their previous message/)
})

test('the notice zone comes from the message when reported and valid, else from settings', () => {
  const reported = humanMessage('from the browser', NEW_YORK)
  const notice = sendTimeNotice(reported, historyOf(insertionOf(reported, FIRST)), settings)
  assert.ok(notice !== undefined)
  assert.match(textOf(notice), /sent at 2026-12-11 20:32:04 -05:00/)
  const invalid = humanMessage('with a broken zone', 'Mars/Olympus')
  const fallback = sendTimeNotice(invalid, historyOf(insertionOf(invalid, FIRST)), settings)
  assert.ok(fallback !== undefined)
  assert.match(textOf(fallback), /sent at 2026-12-12 09:32:04 \+08:00/)
  const absent = humanMessage('without a zone')
  const configured = sendTimeNotice(absent, historyOf(insertionOf(absent, FIRST)), settings)
  assert.ok(configured !== undefined)
  assert.match(textOf(configured), /sent at 2026-12-12 09:32:04 \+08:00/)
})

test('the listener returns a rejection untouched', async () => {
  let asserted = 0
  const fiber: Pick<Fiber, 'assertActive'> = { assertActive(): void { asserted++ } }
  const decision: PreStepDecision = { kind: 'reject' }
  const controller = new AbortController()
  const listener = createPreStepListener(fiber, settings, stateWith([{ id: 'earlier', time: FIRST }]))
  const result = await listener(preStepPayload([], controller.signal), async () => decision)
  assert.equal(result, decision)
  assert.equal(asserted, 1)
})

test('the listener passes an aborted turn through untouched', async () => {
  const message = humanMessage('claimed before the abort')
  const inserts = [{ id: 'earlier', time: FIRST }, insertionOf(message, SECOND)]
  const decision = enterDecision([message])
  const controller = new AbortController()
  controller.abort()
  const listener = createPreStepListener({ assertActive() {} }, settings, stateWith(inserts))
  const result = await listener(preStepPayload([message], controller.signal), async () => decision)
  assert.equal(result, decision)
  assert.ok(result.kind === 'enter')
  assert.deepEqual(result.messages, [message])
})

test('the listener adds the notice directly after the message and preserves startsRequestSeries', async () => {
  const message = humanMessage('queued while busy')
  const reminder = injectedReminder()
  const decision = enterDecision([reminder, message], true)
  const listener = createPreStepListener(
    { assertActive() {} },
    settings,
    stateWith([{ id: 'earlier', time: FIRST }, insertionOf(message, SECOND)]),
  )
  const result = await listener(preStepPayload([message], new AbortController().signal), async () => decision)
  assert.ok(result.kind === 'enter')
  assert.equal(result.startsRequestSeries, true)
  assert.equal(result.messages.length, 3)
  assert.equal(result.messages[0], reminder)
  assert.equal(result.messages[1], message)
  const notice = messageAt(result, 2)
  assert.ok(notice.source.kind === SOURCE_KIND)
  assert.match(textOf(notice), /sent at 2026-12-12 09:35:09 \+08:00, 3m 5s after their previous message/)
})

test('a decision that starts no request series stays without the flag', async () => {
  const message = humanMessage('typed')
  const listener = createPreStepListener({ assertActive() {} }, settings, stateWith([insertionOf(message, FIRST)]))
  const result = await listener(preStepPayload([message], new AbortController().signal), async () => enterDecision([message]))
  assert.ok(result.kind === 'enter')
  assert.ok(!('startsRequestSeries' in result))
  assert.equal(result.messages.length, 2)
})

test('a failing downstream chain rejects with its own error and adds no notice', async () => {
  const failure = new Error('a downstream pre-step listener failed')
  const listener = createPreStepListener({ assertActive() {} }, settings, stateWith([]))
  await assert.rejects(
    listener(preStepPayload([], new AbortController().signal), async () => { throw failure }),
    (error: unknown) => error === failure,
  )
})

test('a failed projection registration stops the step before the downstream chain runs', async () => {
  const failure = new Error('the projection registry refused the key')
  const chain = downstream({ kind: 'enter', messages: [] })
  const listener = createPreStepListener({ assertActive() {} }, settings, Promise.reject(failure))
  await assert.rejects(
    listener(preStepPayload([], new AbortController().signal), chain.next),
    (error: unknown) => error === failure,
  )
  assert.equal(chain.calls(), 0)
})

test('a step admitted during activation waits for the projection registration', async () => {
  const registration = Promise.withResolvers<Awaited<TimeState>>()
  const chain = downstream({ kind: 'enter', messages: [] })
  const listener = createPreStepListener({ assertActive() {} }, settings, registration.promise)
  const settled = listener(preStepPayload([humanMessage('typed during activation')], new AbortController().signal), chain.next)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(chain.calls(), 0, 'the downstream chain must not run before the registration completes')
  registration.resolve(await stateWith([]))
  assert.ok((await settled).kind === 'enter')
  assert.equal(chain.calls(), 1)
})

test('a message the host re-queues does not move the gap anchor of a later message', async () => {
  const returned = humanMessage('claimed by a turn that was interrupted')
  const meanwhile = humanMessage('typed while the turn ran')
  const later = humanMessage('typed after the claim was returned')
  let state: TimeAwarenessState = { userInserts: [], userInsertsTruncated: false, lastClockTime: null }
  state = reduceTimeState(state, splicedEvent([returned], FIRST))
  state = reduceTimeState(state, splicedEvent([meanwhile], FIRST + HOUR))
  // `returnClaim` splices the returned claim under the same id three hours later.
  state = reduceTimeState(state, splicedEvent([returned], FIRST + 3 * HOUR))
  state = reduceTimeState(state, splicedEvent([later], FIRST + 4 * HOUR))
  const listener = createPreStepListener({ assertActive() {} }, settings, stateWith(state.userInserts))
  const result = await listener(
    preStepPayload([returned, later], new AbortController().signal),
    async () => enterDecision([returned, later]),
  )
  // The later message was sent three hours after the one typed meanwhile, not one hour after the return.
  assert.match(textOf(messageAt(result, 1)), /09:32:04 \+08:00\. It is the first message in this session\./)
  assert.match(textOf(messageAt(result, 3)), /sent at 2026-12-12 13:32:04 \+08:00, 3h 0s after their previous message\./)
})
