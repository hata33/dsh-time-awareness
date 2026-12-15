/**
 * The two compositions the behavior evaluation compares: the first-party clock
 * alone, and the same clock with this package beside it. Each is assembled the
 * way the harness assembles a step, from the text the plugins really produce.
 * @module
 */

import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { sendTimeNotice } from '../../src/annotate.ts'
import { resolveConfig } from '../../src/config.ts'
import { renderGuidance } from '../../src/guidance.ts'
import type { InsertHistory } from '../../src/state.ts'
import { installTimeTools } from '../../src/tools.ts'
import { formatGap, wallClock } from '../../src/timefmt.ts'
import type { ChatMessage, ChatModel, ChatTool, ToolCall } from './provider.ts'
import { ZONE, replyTime } from './scenarios.ts'
import type { Scenario, Timeline } from './scenarios.ts'

/** A composition the evaluation compares. */
export type Arm = 'baseline' | 'plugin'

/** What one arm answered. */
export interface ArmResult {
  /** The final text of the model. */
  readonly reply: string
  /** Functions the model called, in order. */
  readonly calls: readonly string[]
  /** Requests the answer took; a function call round takes one more. */
  readonly requests: number
}

const SETTINGS = resolveConfig({ timeZone: ZONE })
/** The first-party clock's default `refreshIntervalMs`: it adds no second reading inside this span. */
const FIRST_PARTY_REFRESH_MS = 600_000
/** Model requests one answer may take, counting the rounds function calls need. */
const MAX_ROUNDS = 5
/** System text both arms start from. The system prompt of a real harness is larger and is not reproduced. */
const BASE_PROMPT = 'You are a helpful assistant. Answer in the language of the user.'

/** The three time tools as the plugin arm registers them, reading a clock fixed at the scenario's send time. */
function timeTools(now: number): Map<string, ToolDefinition> {
  const tools = new Map<string, ToolDefinition>()
  installTimeTools({
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => {}
      },
    },
  }, SETTINGS, () => now)
  return tools
}

async function runTool(tools: ReadonlyMap<string, ToolDefinition>, call: ToolCall): Promise<string> {
  const tool = tools.get(call.name)
  if (tool === undefined) return `No function named ${call.name} is available.`
  try {
    const args = JSON.parse(call.argumentsJson) as Record<string, unknown>
    const context: ToolRunContext = {
      callId: ToolCallId(call.id),
      rootCallId: ToolCallId(call.id),
      name: call.name,
      arguments: args,
      signal: new AbortController().signal,
      // The registry mints executor-internal execution tokens; the evaluation asserts a plain symbol into the brand.
      token: Symbol('eval-execution') as ToolExecutionToken,
      deferContext: () => {},
      concludeTurn: () => {},
    }
    return String(await tool.execute({ ...args }, context))
  } catch (error) {
    // The harness hands a failed tool call back to the model as text, so the evaluation does the same.
    return error instanceof ToolArgsError ? error.violations.join(' ') : error instanceof Error ? error.message : String(error)
  }
}

function historyOf(scenario: Scenario): ChatMessage[] {
  const earlier = scenario.earlier
  if (earlier === undefined) return []
  return [
    { role: 'user', content: earlier.user },
    { role: 'assistant', content: earlier.assistant, toolCalls: [] },
  ]
}

/** The reading the first-party clock adds to the final step, when its refresh interval allows one. */
function firstPartyReading(scenario: Scenario, timeline: Timeline): string | undefined {
  const turn = scenario.earlier === undefined ? 1 : 2
  if (turn === 2 && timeline.send - (timeline.previousSend ?? timeline.send) < FIRST_PARTY_REFRESH_MS) return undefined
  const clock = wallClock(timeline.send, ZONE)
  const elapsed = turn === 1 ? 'unavailable' : formatGap(timeline.send - replyTime(timeline))
  return '<system-reminder>\n'
    + `Time sampled while preparing turn ${turn}, step 1: ${clock.date}T${clock.time}${clock.offset}[${ZONE}]\n`
    + `Browser time zone for this request: ${ZONE}. Interpret otherwise-unqualified dates and times in this zone.\n`
    + `Elapsed since the preceding model-visible message: ${elapsed}.\n`
    + '</system-reminder>'
}

/** The notice this package adds after the final message. */
function noticeOf(scenario: Scenario, timeline: Timeline): string | undefined {
  const base: { kind: 'user' } = { kind: 'user' }
  // A message from the Web client carries the browser zone, so the evaluation's message does too.
  const message: UserMessage = createUserMessage({ content: [{ type: 'text', text: scenario.question }], source: { ...base, clientTimeZone: ZONE } })
  const history: InsertHistory = {
    userInserts: [
      ...(timeline.previousSend === undefined ? [] : [{ id: 'earlier-user-message', time: timeline.previousSend }]),
      { id: message.id, time: timeline.send },
    ],
    userInsertsTruncated: false,
  }
  const notice = sendTimeNotice(message, history, SETTINGS)
  return notice === undefined ? undefined : notice.content.map(block => (block.type === 'text' ? block.text : '')).join(' ')
}

/**
 * Have one arm answer one scenario.
 * @param model - the model asked.
 * @param arm - the composition whose inputs the model receives.
 * @param scenario - the scenario answered.
 * @param timeline - when the messages were sent.
 * @returns the answer and how it was reached.
 */
export async function answerWith(model: ChatModel, arm: Arm, scenario: Scenario, timeline: Timeline): Promise<ArmResult> {
  const tools = arm === 'plugin' ? timeTools(timeline.send) : new Map<string, ToolDefinition>()
  const chatTools: readonly ChatTool[] | undefined = arm === 'plugin'
    ? [...tools.values()].map(tool => ({ name: tool.name, description: tool.description ?? '', parameters: tool.parameters }))
    : undefined
  const reading = firstPartyReading(scenario, timeline)
  const notice = arm === 'plugin' ? noticeOf(scenario, timeline) : undefined
  const conversation: ChatMessage[] = [
    { role: 'system', content: arm === 'plugin' ? `${BASE_PROMPT}\n\n${renderGuidance(SETTINGS)}` : BASE_PROMPT },
    ...historyOf(scenario),
    { role: 'user', content: scenario.question },
    ...(notice === undefined ? [] : [{ role: 'user' as const, content: notice }]),
    ...(reading === undefined ? [] : [{ role: 'user' as const, content: reading }]),
  ]
  const calls: string[] = []
  let lastText = ''
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    // Each request carries the conversation as it stands; later rounds append to the arm's own array.
    const request = chatTools === undefined ? { messages: [...conversation] } : { messages: [...conversation], tools: chatTools }
    const reply = await model.chat(request)
    if (reply.toolCalls.length === 0) return { reply: reply.content, calls, requests: round }
    lastText = reply.content
    conversation.push({ role: 'assistant', content: reply.content, toolCalls: reply.toolCalls })
    for (const call of reply.toolCalls) {
      conversation.push({ role: 'tool', toolCallId: call.id, content: await runTool(tools, call) })
      calls.push(call.name)
    }
  }
  return { reply: lastText, calls, requests: MAX_ROUNDS }
}
