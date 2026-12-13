import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Fiber } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { appendSendTimeNotices, createPreStepListener, sendTimeNotice } from '../src/annotate.ts'
import type { EnteredStep, PreStepPayload } from '../src/annotate.ts'
import { resolveConfig } from '../src/config.ts'
import { SOURCE_KIND } from '../src/source.ts'
import type { InsertHistory, TimeAwarenessState, TimeState, UserInsertion } from '../src/state.ts'

const SHANGHAI = 'Asia/Shanghai'
const NEW_YORK = 'America/New_York'
/** 2026-12-12T01:32:04Z; 09:32:04 +08:00 in Shanghai and 2026-12-11 20:32:04 -05:00 in New York. */
const FIRST = Date.UTC(2026, 11, 12, 1, 32, 4)
/** 3m 5s after FIRST. */
const SECOND = FIRST + 185_000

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

test('a queued message is annotated with its committed send time and gap', () => {
  const message = humanMessage('queued while busy')
  const notice = sendTimeNotice(message, historyOf({ id: 'earlier', time: FIRST }, insertionOf(message, SECOND)), settings, 0)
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
  const notice = sendTimeNotice(message, historyOf(insertionOf(message, FIRST)), settings, 0)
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
    0,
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
  assert.ok(sendTimeNotice(first, history, strictGap, 0) !== undefined)
  assert.equal(sendTimeNotice(quick, history, strictGap, 0), undefined)
  assert.ok(sendTimeNotice(later, history, strictGap, 0) !== undefined)
})

test('a backward clock reading reads as no gap instead of dropping the notice', () => {
  const earlier = humanMessage('sent second, stamped first')
  const later = humanMessage('sent first, stamped second')
  const history = historyOf(insertionOf(later, SECOND), insertionOf(earlier, FIRST))
  const notice = sendTimeNotice(earlier, history, settings, 0)
  assert.ok(notice !== undefined)
  assert.match(textOf(notice), /, 0s after their previous message\./)
  assert.equal(sendTimeNotice(earlier, history, strictGap, 0), undefined, 'a clamped gap of zero is still below a positive minGapMs')
})

test('an unrecorded id falls back to the clock reading with approximate wording and no gap claim', () => {
  const message = humanMessage('sent from another surface')
  const besideEarlier = sendTimeNotice(message, historyOf({ id: 'earlier', time: FIRST }), settings, SECOND)
  assert.ok(besideEarlier !== undefined)
  assert.equal(textOf(besideEarlier), framed("The user's message was received at about 2026-12-12 09:35:09 +08:00."))
  assert.equal(summaryOf(besideEarlier), 'Received about 09:35:09')
  const withEmptyHistory = sendTimeNotice(message, historyOf(), settings, FIRST)
  assert.ok(withEmptyHistory !== undefined)
  assert.equal(textOf(withEmptyHistory), framed("The user's message was received at about 2026-12-12 09:32:04 +08:00."))
})

test('non-human messages get no notice and the decision is extended without mutation', () => {
  const reminder = injectedReminder()
  assert.equal(sendTimeNotice(reminder, historyOf(), settings, 0), undefined)
  const first = humanMessage('first')
  const second = humanMessage('second')
  const decision = enterDecision([reminder, first, second])
  const before = [...decision.messages]
  const result = appendSendTimeNotices(
    decision,
    historyOf(insertionOf(first, FIRST), insertionOf(second, SECOND)),
    settings,
    SECOND,
  )
  assert.ok(result.kind === 'enter')
  assert.deepEqual(decision.messages, before)
  assert.equal(result.messages.length, 5)
  assert.equal(result.messages[0], reminder)
  const noticeFirst = result.messages[3]
  const noticeSecond = result.messages[4]
  assert.ok(noticeFirst !== undefined && noticeFirst.source.kind === SOURCE_KIND)
  assert.ok(noticeSecond !== undefined && noticeSecond.source.kind === SOURCE_KIND)
  assert.match(textOf(noticeFirst), /09:32:04/)
  assert.match(textOf(noticeSecond), /09:35:09/)
  const reminderOnly = enterDecision([reminder])
  assert.equal(appendSendTimeNotices(reminderOnly, historyOf(), settings, 0), reminderOnly)
})

test('the notice zone comes from the message when reported and valid, else from settings', () => {
  const reported = humanMessage('from the browser', NEW_YORK)
  const notice = sendTimeNotice(reported, historyOf(insertionOf(reported, FIRST)), settings, 0)
  assert.ok(notice !== undefined)
  assert.match(textOf(notice), /sent at 2026-12-11 20:32:04 -05:00/)
  const invalid = humanMessage('with a broken zone', 'Mars/Olympus')
  const fallback = sendTimeNotice(invalid, historyOf(insertionOf(invalid, FIRST)), settings, 0)
  assert.ok(fallback !== undefined)
  assert.match(textOf(fallback), /sent at 2026-12-12 09:32:04 \+08:00/)
  const absent = humanMessage('without a zone')
  const configured = sendTimeNotice(absent, historyOf(insertionOf(absent, FIRST)), settings, 0)
  assert.ok(configured !== undefined)
  assert.match(textOf(configured), /sent at 2026-12-12 09:32:04 \+08:00/)
})

test('the listener returns a rejection untouched', async () => {
  let asserted = 0
  const fiber: Pick<Fiber, 'assertActive'> = { assertActive(): void { asserted++ } }
  const decision: PreStepDecision = { kind: 'reject' }
  const controller = new AbortController()
  const listener = createPreStepListener(fiber, settings, stateWith([{ id: 'earlier', time: FIRST }]), () => SECOND)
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
  const listener = createPreStepListener({ assertActive() {} }, settings, stateWith(inserts), () => SECOND)
  const result = await listener(preStepPayload([message], controller.signal), async () => decision)
  assert.equal(result, decision)
  assert.ok(result.kind === 'enter')
  assert.deepEqual(result.messages, [message])
})

test('the listener appends notices after the downstream messages and preserves startsRequestSeries', async () => {
  const message = humanMessage('queued while busy')
  const reminder = injectedReminder()
  const decision = enterDecision([reminder, message], true)
  const listener = createPreStepListener(
    { assertActive() {} },
    settings,
    stateWith([{ id: 'earlier', time: FIRST }, insertionOf(message, SECOND)]),
    () => SECOND,
  )
  const result = await listener(preStepPayload([message], new AbortController().signal), async () => decision)
  assert.ok(result.kind === 'enter')
  assert.equal(result.startsRequestSeries, true)
  assert.equal(result.messages.length, 3)
  assert.equal(result.messages[0], reminder)
  assert.equal(result.messages[1], message)
  const notice = result.messages[2]
  assert.ok(notice !== undefined && notice.source.kind === SOURCE_KIND)
  assert.match(textOf(notice), /sent at 2026-12-12 09:35:09 \+08:00, 3m 5s after their previous message/)
})
