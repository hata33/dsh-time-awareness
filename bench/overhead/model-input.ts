/**
 * What the plugin adds to the model's input, measured on the session logs of
 * two real harness runs: the shipped headless profile alone, and the same
 * profile with this package installed. A log holds what the model would have
 * received, so the sizes are of text that was actually sent.
 * @module
 */

import { createHome, installPlugin, mockOverlay, sendPrompt } from '../support/harness.ts'
import type { BenchHome, Harness, PromptInput } from '../support/harness.ts'
import { heading } from '../support/report.ts'
import type { CheckList } from '../support/report.ts'
import { textOf } from '../support/session-log.ts'
import type { LogEvent } from '../support/session-log.ts'

/** Prompts both profiles answer in one session. */
const PROMPTS: readonly string[] = [
  'what time is it, and when is next Thursday?',
  'thanks, and how many days until new year?',
]
/** Conversation length the report projects the per-message cost to. */
const PROJECTED_MESSAGES = 50
/** Largest notice, in characters, that still passes: one notice states a date, a time, and a duration. */
const NOTICE_CEILING = 400
/** Largest combined guidance and tool definitions, in characters, that still pass. */
const FIXED_CEILING = 6_000
/** Characters per token of the estimate in the report; the model's tokenizer decides the real count. */
const CHARS_PER_TOKEN = 4

/** Model-input sizes of one session log. */
interface InputSizes {
  readonly systemChars: number
  readonly sections: readonly string[]
  readonly guidanceChars: number
  readonly guidanceWords: number
  readonly toolCount: number
  readonly toolChars: number
  readonly userMessages: number
  readonly noticeChars: readonly number[]
  readonly otherContextChars: number
}

function sizesOf(events: readonly LogEvent[]): InputSizes {
  const message = events.find(event => event.type === 'system/message')?.data?.message
  const sections = message?.source?.sections ?? []
  const guidance = sections.find(section => section.name === 'time-awareness:guidance')
  const guidanceText = guidance?.contentIndex === undefined ? '' : message?.content?.[guidance.contentIndex]?.text ?? ''
  const tools = events.find(event => event.type === 'request/header')?.data?.header?.tools ?? []
  let userMessages = 0
  const noticeChars: number[] = []
  let otherContextChars = 0
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const kind = event.data?.source?.kind
    if (kind === 'user') userMessages += 1
    else if (kind === 'time-awareness') noticeChars.push(textOf(event.data).length)
    else otherContextChars += textOf(event.data).length
  }
  return {
    systemChars: textOf(message).length,
    sections: sections.map(section => `${String(section.name)}@${String(section.order)}`),
    guidanceChars: guidanceText.length,
    guidanceWords: guidanceText.split(/\s+/).filter(word => word !== '').length,
    toolCount: tools.length,
    toolChars: JSON.stringify(tools).length,
    userMessages,
    noticeChars,
    otherContextChars,
  }
}

async function converse(harness: Harness, home: BenchHome, mock: string): Promise<readonly LogEvent[]> {
  let events: readonly LogEvent[] = []
  let sessionId: string | undefined
  for (const text of PROMPTS) {
    const input: PromptInput = sessionId === undefined ? { text, patches: [mock] } : { text, patches: [mock], sessionId }
    const result = sendPrompt(harness, home, input)
    sessionId = result.sessionId
    events = result.events
  }
  return events
}

function line(label: string, bare: number, withPlugin: number, detail: string): void {
  const added = withPlugin - bare
  const signed = added >= 0 ? `+${added}` : String(added)
  console.log(`${label.padEnd(42)}${String(bare).padStart(8)}${String(withPlugin).padStart(14)}${signed.padStart(10)}   ${detail}`)
}

/**
 * Measure the plugin's share of the model input and check its size.
 * @param harness - the harness that answers both runs.
 * @param plugin - tarball path or checkout directory to install in one of the two homes.
 * @param checks - receives the size checks.
 */
export async function runModelInput(harness: Harness, plugin: string, checks: CheckList): Promise<void> {
  const bare = createHome()
  const withPlugin = createHome()
  let base: InputSizes
  let plus: InputSizes
  try {
    installPlugin(harness, withPlugin, plugin)
    base = sizesOf(await converse(harness, bare, mockOverlay(harness, bare)))
    plus = sizesOf(await converse(harness, withPlugin, mockOverlay(harness, withPlugin)))
  } finally {
    bare.cleanup()
    withPlugin.cleanup()
  }
  const addedSections = plus.sections.filter(name => !base.sections.includes(name))
  const addedTools = plus.toolCount - base.toolCount
  const noticeMean = plus.noticeChars.length === 0 ? 0 : plus.noticeChars.reduce((sum, size) => sum + size, 0) / plus.noticeChars.length
  const otherMean = (events: InputSizes): number => (events.userMessages === 0 ? 0 : events.otherContextChars / events.userMessages)
  const fixed = plus.guidanceChars - base.guidanceChars + plus.toolChars - base.toolChars

  heading('what the plugin adds to the model input (characters as logged)')
  console.log(`${''.padEnd(42)}${'bare'.padStart(8)}${'with plugin'.padStart(14)}${'added'.padStart(10)}`)
  line('guidance section in the system prompt', base.guidanceChars, plus.guidanceChars, `${addedSections.length} section, ${plus.guidanceWords} words`)
  line('tool definitions in the request header', base.toolChars, plus.toolChars, `${addedTools} of ${plus.toolCount} tools`)
  line('context after one user message', Math.round(otherMean(base)), Math.round(otherMean(base) + noticeMean), `${plus.noticeChars.length} notice(s) of ${Math.round(noticeMean)} characters`)
  line('whole system prompt', base.systemChars, plus.systemChars, `${plus.sections.length} sections`)
  console.log(`fixed cost of one request: ${fixed} characters, about ${Math.round(fixed / CHARS_PER_TOKEN)} tokens at ${CHARS_PER_TOKEN} characters per token`)
  console.log(`after ${PROJECTED_MESSAGES} user messages the notices add ${Math.round(noticeMean * PROJECTED_MESSAGES)} characters of history`)

  heading('size checks')
  checks.check('the plugin adds its three tools and no other', addedTools === 3, `${addedTools} added`)
  checks.check('the plugin adds one system-prompt section', addedSections.length === 1 && addedSections[0]?.startsWith('time-awareness:') === true, addedSections.join(' '))
  checks.check('every user message gained exactly one notice', plus.noticeChars.length === plus.userMessages && plus.userMessages === base.userMessages, `${plus.noticeChars.length} notices for ${plus.userMessages} messages`)
  checks.check(`every notice stays below ${NOTICE_CEILING} characters`, plus.noticeChars.every(size => size <= NOTICE_CEILING), plus.noticeChars.join(', '))
  checks.check(`guidance and tool definitions stay below ${FIXED_CEILING} characters`, fixed >= 0 && fixed <= FIXED_CEILING, `${fixed} characters`)
}
