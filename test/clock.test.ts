import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { renderClockReading, withClockReading } from '../src/clock.ts'
import { resolveConfig } from '../src/config.ts'
import { SOURCE_KIND } from '../src/source.ts'

const SHANGHAI = 'Asia/Shanghai'
const NEW_YORK = 'America/New_York'
/** 2026-12-12T01:32:04Z. */
const INSTANT = Date.UTC(2026, 11, 12, 1, 32, 4)
const SHANGHAI_READING = 'Current time: 2026-12-12 Saturday 09:32:04 +08:00 (Asia/Shanghai)'

const SETTINGS = resolveConfig({ timeZone: SHANGHAI, clock: true })

/** The enter variant of {@link PreStepDecision}. */
type EnterDecision = Extract<PreStepDecision, { kind: 'enter' }>

/** Narrow a decision to its enter variant, failing the test on a rejection. */
function assertEnter(result: PreStepDecision): EnterDecision {
  if (result.kind !== 'enter') throw new Error('expected an enter decision')
  return result
}

/** One fabricated user message; `createUserMessage` supplies the branded identity. */
function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** One downstream enter decision carrying a single user message. */
function enterDecision(startsRequestSeries?: true): EnterDecision {
  if (startsRequestSeries === undefined) return { kind: 'enter', messages: [userMessage('Continue.')] }
  return { kind: 'enter', messages: [userMessage('Continue.')], startsRequestSeries }
}

/** Run one decision through the pure append under the standard settings. */
function appendStep(decision: PreStepDecision, lastClockTime: number | null, clockRefreshMs: number = SETTINGS.clockRefreshMs, timeZone: string = SETTINGS.timeZone): PreStepDecision {
  return withClockReading({ decision, aborted: false, now: INSTANT, lastClockTime, clockRefreshMs, timeZone })
}

/** The reading body of the message appended last, as `system-reminder` text. */
function lastReminderText(result: PreStepDecision): string | undefined {
  if (result.kind !== 'enter') return undefined
  const part = result.messages.at(-1)?.content[0]
  return part?.type === 'text' ? part.text : undefined
}

test('the first eligible step gains one reading appended after the downstream messages', () => {
  const decision = enterDecision()
  const entered = assertEnter(appendStep(decision, null))
  assert.equal(entered.messages.length, 2)
  assert.equal(entered.messages[0], decision.messages[0])
  const reading = entered.messages[1]
  assert.deepEqual(reading?.content, [{ type: 'text', text: `<system-reminder>\n${SHANGHAI_READING}\n</system-reminder>` }])
  assert.equal(reading?.source.kind, SOURCE_KIND)
  assert.equal(reading?.source.form, 'snapshot')
  assert.deepEqual(reading?.source.sections, [{ name: SOURCE_KIND, text: SHANGHAI_READING }])
  assert.equal(decision.messages.length, 1)
})

test('a step within clockRefreshMs of the last reading passes through untouched', () => {
  const decision = enterDecision()
  assert.equal(appendStep(decision, INSTANT - 1_000), decision)
})

test('once clockRefreshMs has passed another reading is appended', () => {
  const entered = assertEnter(appendStep(enterDecision(), INSTANT - SETTINGS.clockRefreshMs - 1))
  assert.equal(entered.messages.length, 2)
})

test('a backward clock reading never suppresses the append', () => {
  const entered = assertEnter(appendStep(enterDecision(), INSTANT + 5_000))
  assert.equal(entered.messages.length, 2)
})

test('clockRefreshMs 0 appends on every eligible step', () => {
  const settings = resolveConfig({ timeZone: SHANGHAI, clock: true, clockRefreshMs: 0 })
  const decision = enterDecision()
  const first = withClockReading({ decision, aborted: false, now: INSTANT, lastClockTime: null, clockRefreshMs: settings.clockRefreshMs, timeZone: settings.timeZone })
  const second = withClockReading({ decision: first, aborted: false, now: INSTANT + 1, lastClockTime: INSTANT, clockRefreshMs: settings.clockRefreshMs, timeZone: settings.timeZone })
  assert.equal(assertEnter(first).messages.length, 2)
  assert.equal(assertEnter(second).messages.length, 3)
})

test('a rejected step passes through untouched', () => {
  const decision: PreStepDecision = { kind: 'reject' }
  assert.equal(appendStep(decision, null), decision)
})

test('an aborted turn passes through untouched', () => {
  const decision = enterDecision()
  const result = withClockReading({ decision, aborted: true, now: INSTANT, lastClockTime: null, clockRefreshMs: SETTINGS.clockRefreshMs, timeZone: SETTINGS.timeZone })
  assert.equal(result, decision)
})

test('an empty decision passes through untouched', () => {
  // The loop settles an empty first-step decision without a model call; the reading must not become its only input.
  const decision: EnterDecision = { kind: 'enter', messages: [] }
  assert.equal(appendStep(decision, null), decision)
})

test('the reading renders in the configured zone, including a non-UTC one', () => {
  assert.equal(renderClockReading(INSTANT, SHANGHAI), SHANGHAI_READING)
  assert.equal(renderClockReading(INSTANT, NEW_YORK), 'Current time: 2026-12-11 Friday 20:32:04 -05:00 (America/New_York)')
  assert.ok(lastReminderText(appendStep(enterDecision(), null, SETTINGS.clockRefreshMs, NEW_YORK))?.includes('2026-12-11 Friday 20:32:04 -05:00 (America/New_York)'))
})

test('startsRequestSeries survives the append and stays absent otherwise', () => {
  const entered = assertEnter(appendStep(enterDecision(true), null))
  assert.equal(entered.startsRequestSeries, true)
  assert.equal(entered.messages.length, 2)
  const plain = assertEnter(appendStep(enterDecision(), null))
  assert.ok(!('startsRequestSeries' in plain))
})

test('a reading stays wrapped in one system-reminder frame', () => {
  assert.match(String(lastReminderText(appendStep(enterDecision(), null))), /^<system-reminder>\nCurrent time: .+\n<\/system-reminder>$/)
})
