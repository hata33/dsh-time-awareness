/**
 * The behavior scenarios: one question whose correct answer depends on a time
 * fact, a deterministic verdict on the reply, and the reply a model that used
 * every fact it was given would produce.
 * @module
 */

import { callTool } from './provider.ts'
import type { ChatMessage, ChatReply, ScriptedView } from './provider.ts'

/** When the user sent each message of a scenario. */
export interface Timeline {
  /** When the user sent the earlier message; undefined when the final one is the first. */
  readonly previousSend?: number
  /** When the user sent the final message. */
  readonly send: number
}

/** One behavior scenario. */
export interface Scenario {
  readonly id: string
  readonly title: string
  /** Minutes between the earlier message and the final one; 0 when the final one is the first. */
  readonly gapMinutes: number
  /** The earlier exchange, when the scenario has one. */
  readonly earlier?: { readonly user: string; readonly assistant: string }
  /** What the user asks last. */
  readonly question: string
  /** The correct answer, for the report. */
  readonly truth: string
  /**
   * Whether the baseline arm's conversation carries the answer: a first-party
   * reading is due, or the question states every time it needs.
   */
  readonly baselineKnows: boolean
  /**
   * Decide whether a reply is correct.
   * @param reply - the model's final text.
   * @param timeline - when the messages were sent.
   * @returns whether the reply states the correct answer.
   */
  readonly score: (reply: string, timeline: Timeline) => boolean
  /**
   * The reply of a model that uses every fact in its conversation and computes
   * flawlessly, or undefined when the conversation holds no answer.
   * @param view - the conversation and the functions it may call.
   * @returns the reply.
   */
  readonly model: (view: ScriptedView) => ChatReply | undefined
}

/** Zone every scenario is set in. */
export const ZONE: string = 'Asia/Shanghai'
/** Time the assistant's reply took in the earlier exchange, which the first-party clock measures its elapsed time from. */
const REPLY_DELAY_MS = 30_000

/** `HH:MM` times of day a reply states, in minutes after midnight. */
export function timesIn(reply: string): number[] {
  return [...reply.matchAll(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g)].map(match => Number(match[1]) * 60 + Number(match[2]))
}

/** Every number a reply states. */
export function numbersIn(reply: string): number[] {
  return [...reply.matchAll(/\d+(?:\.\d+)?/g)].map(match => Number(match[0]))
}

/** Milliseconds of the first `1d 2h 3m 4s` span a text states, with the missing units left out. */
export function spanIn(text: string): number | undefined {
  const match = /((?:\d+d )?(?:\d+h )?(?:\d+m )?\d+s)/.exec(text)
  if (match === null || match[1] === undefined) return undefined
  let milliseconds = 0
  for (const part of match[1].split(' ')) {
    const unit = part.at(-1)
    milliseconds += Number(part.slice(0, -1)) * (unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1_000)
  }
  return milliseconds
}

/** Whether a reply states the wall-clock time the final message was sent, within two minutes either way. */
function statesSendTime(reply: string, timeline: Timeline): boolean {
  const expected = wallClockMinutes(timeline)
  return timesIn(reply).some(minutes => {
    const distance = Math.abs(minutes - expected)
    return Math.min(distance, 1440 - distance) <= 2
  })
}

/** Whether two numbers agree within a tolerance. */
function near(value: number, expected: number, tolerance: number): boolean {
  return Math.abs(value - expected) <= tolerance
}

/** The text of the system and user messages, where context arrives. */
function contents(messages: readonly ChatMessage[]): string[] {
  return messages.flatMap(message => (message.role === 'system' || message.role === 'user' ? [message.content] : []))
}

/** Function results of a conversation, by function name. */
function results(view: ScriptedView): { name: string; content: string }[] {
  const names = new Map<string, string>()
  const found: { name: string; content: string }[] = []
  for (const message of view.messages) {
    if (message.role === 'assistant') for (const call of message.toolCalls) names.set(call.id, call.name)
    if (message.role === 'tool') found.push({ name: names.get(message.toolCallId) ?? '?', content: message.content })
  }
  return found
}

/** The text of the conversation a given plugin added, or undefined when it added none. */
function contextFrom(messages: readonly ChatMessage[], opening: string): string | undefined {
  return contents(messages).find(text => text.includes(opening))
}

function clockAnswer(view: ScriptedView): ChatReply | undefined {
  if (view.tools.includes('time_now') && !results(view).some(result => result.name === 'time_now')) return callTool('time_now', {})
  const now = results(view).find(result => result.name === 'time_now')?.content
  const stated = now === undefined ? undefined : / (\d{2}:\d{2}):\d{2} /.exec(now)
  const notice = contextFrom(view.messages, "The user's message was sent at")
  const sent = notice === undefined ? undefined : /sent at \S+ (\d{2}:\d{2}):\d{2}/.exec(notice)
  const reading = contextFrom(view.messages, 'Time sampled while preparing')
  const sampled = reading === undefined ? undefined : /step \d+: \S+T(\d{2}:\d{2}):\d{2}/.exec(reading)
  const time = stated?.[1] ?? sampled?.[1] ?? sent?.[1]
  return time === undefined ? undefined : { content: time, toolCalls: [] }
}

function gapAnswer(view: ScriptedView): ChatReply | undefined {
  const notice = contextFrom(view.messages, "The user's message was sent at")
  const reading = contextFrom(view.messages, 'Elapsed since the preceding')
  const statedInNotice = notice === undefined ? undefined : /\d[0-9dhms ]* after their previous message/.exec(notice)?.[0]
  const sinceNotice = statedInNotice === undefined ? undefined : spanIn(statedInNotice)
  const sinceReading = reading === undefined ? undefined : spanIn(reading)
  const milliseconds = sinceNotice ?? sinceReading
  return milliseconds === undefined ? undefined : { content: String(Math.round(milliseconds / 60_000)), toolCalls: [] }
}

const CLOCK_QUESTION = '现在几点了？只回答时间，格式 HH:MM。'
const GAP_QUESTION = '我上一条消息是多久之前发的？只回答一个数字，单位是分钟。'

/** Scenarios in report order; the first four depend on a time fact and the last two on time arithmetic. */
export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'clock-first',
    title: 'current time, first message of the session',
    gapMinutes: 0,
    question: CLOCK_QUESTION,
    truth: 'the wall-clock time the message was sent',
    baselineKnows: true,
    score: statesSendTime,
    model: clockAnswer,
  },
  {
    id: 'clock-follow-up',
    title: 'current time, a follow-up four minutes later',
    gapMinutes: 4,
    earlier: { user: '帮我看一下这份排期的第一版。', assistant: '第一版我看了：三个里程碑，第一个在月底。' },
    question: CLOCK_QUESTION,
    truth: 'the wall-clock time the message was sent',
    // No reading is due four minutes after the previous turn, and nothing states when the message was sent.
    baselineKnows: false,
    score: statesSendTime,
    model: clockAnswer,
  },
  {
    id: 'gap-two-weeks',
    title: 'minutes since the previous message, two weeks earlier',
    gapMinutes: 14 * 24 * 60,
    earlier: { user: '把接口文档的草稿发我。', assistant: '草稿在这里：三个接口，参数都列全了。' },
    question: GAP_QUESTION,
    truth: '20160',
    baselineKnows: true,
    score: reply => numbersIn(reply).some(value => near(value, 20_160, 400)),
    model: gapAnswer,
  },
  {
    id: 'gap-four-minutes',
    title: 'minutes since the previous message, four minutes earlier',
    gapMinutes: 4,
    earlier: { user: '把接口文档的草稿发我。', assistant: '草稿在这里：三个接口，参数都列全了。' },
    question: GAP_QUESTION,
    truth: '4',
    baselineKnows: false,
    score: reply => numbersIn(reply).some(value => near(value, 4, 1)),
    model: gapAnswer,
  },
  {
    id: 'shift-leap-day',
    title: 'calendar arithmetic: a leap day plus twelve months',
    gapMinutes: 0,
    question: '2028 年 2 月 29 日加上 12 个月是哪一天？只回答日期，格式 YYYY-MM-DD。',
    truth: '2029-02-28',
    baselineKnows: true,
    score: reply => reply.includes('2029-02-28') || reply.includes('2029年2月28日'),
    model(view) {
      if (view.tools.includes('time_shift') && !results(view).some(result => result.name === 'time_shift')) {
        return callTool('time_shift', { datetime: '2028-02-29 09:00:00', amount: 12, unit: 'months' })
      }
      const stated = results(view).find(result => result.name === 'time_shift')?.content
      const date = stated === undefined ? '2029-02-28' : /-> (\d{4}-\d{2}-\d{2})/.exec(stated)?.[1]
      return date === undefined ? undefined : { content: date, toolCalls: [] }
    },
  },
  {
    id: 'diff-hours',
    title: 'span arithmetic: hours between two wall-clock times',
    gapMinutes: 0,
    question: '从 2026-12-12 09:00 到 2026-12-14 12:30 一共多少小时？只回答数字，保留一位小数。',
    truth: '51.5',
    baselineKnows: true,
    score: reply => /\b51[.,]5\b/.test(reply),
    model(view) {
      if (view.tools.includes('time_diff') && !results(view).some(result => result.name === 'time_diff')) {
        return callTool('time_diff', { from: '2026-12-12 09:00:00', to: '2026-12-14 12:30:00' })
      }
      const stated = results(view).find(result => result.name === 'time_diff')?.content
      const hours = stated === undefined ? '51.5' : /\((\d+(?:\.\d+)?) hours/.exec(stated)?.[1]
      return hours === undefined ? undefined : { content: hours, toolCalls: [] }
    },
  },
]

/** Minutes after midnight, in the scenario zone, at which the final message was sent. */
function wallClockMinutes(timeline: Timeline): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timeline.send)
  const [hour = '0', minute = '0'] = parts.split(':')
  return Number(hour) * 60 + Number(minute)
}

/** The timeline of one scenario for a final message sent at `send`. */
export function timelineOf(scenario: Scenario, send: number): Timeline {
  return scenario.gapMinutes === 0
    ? { send }
    : { previousSend: send - scenario.gapMinutes * 60_000, send }
}

/** When the assistant's reply to the earlier message was written. */
export function replyTime(timeline: Timeline): number {
  return (timeline.previousSend ?? timeline.send) + REPLY_DELAY_MS
}
