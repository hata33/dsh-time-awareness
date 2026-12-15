/**
 * The model endpoint of the behavior evaluation: an OpenAI-compatible chat
 * call, and a scripted stand-in that lets the evaluation run without a key.
 * @module
 */

/** One function call a model asked for. */
export interface ToolCall {
  readonly id: string
  readonly name: string
  /** Arguments as the model wrote them, JSON text. */
  readonly argumentsJson: string
}

/** One message of a chat request. */
export type ChatMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly toolCalls: readonly ToolCall[] }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string }

/** One function the model may call. */
export interface ChatTool {
  readonly name: string
  readonly description: string
  readonly parameters: unknown
}

/** One request to the model. */
export interface ChatRequest {
  readonly messages: readonly ChatMessage[]
  /** Functions the model may call; absent when it may call none. */
  readonly tools?: readonly ChatTool[]
}

/** One model answer: final text, or the function calls it asked for instead. */
export interface ChatReply {
  readonly content: string
  readonly toolCalls: readonly ToolCall[]
}

/** A model the evaluation can ask. */
export interface ChatModel {
  /** Name the report records. */
  readonly label: string
  /**
   * Ask the model.
   * @param request - the conversation and the functions it may call.
   * @returns its answer.
   */
  chat(request: ChatRequest): Promise<ChatReply>
}

/** An OpenAI-compatible chat endpoint. */
export interface Endpoint {
  /** Base URL; `/chat/completions` is appended. */
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function post(url: string, apiKey: string, body: unknown, attempts: number): Promise<unknown> {
  let failure: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      })
      if (response.ok) return await response.json()
      const detail = (await response.text()).slice(0, 300)
      // A rate limit or a server fault is worth another attempt; a bad request is not.
      if (response.status !== 429 && response.status < 500) throw new Error(`the model endpoint answered HTTP ${response.status}: ${detail}`)
      failure = new Error(`the model endpoint answered HTTP ${response.status}: ${detail}`)
    } catch (error) {
      failure = error
    }
    if (attempt < attempts) await delay(2_000 * attempt)
  }
  throw failure
}

/** The wire form of one conversation message. */
function wireOf(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'assistant') {
    return {
      role: 'assistant',
      content: message.content === '' ? null : message.content,
      tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.argumentsJson } })),
    }
  }
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
  return { role: message.role, content: message.content }
}

function replyOf(value: unknown): ChatReply {
  if (!isRecord(value) || !Array.isArray(value.choices)) throw new Error('the model endpoint answered without choices')
  const first: unknown = value.choices[0]
  const message = isRecord(first) ? first.message : undefined
  const content = isRecord(message) ? message.content : undefined
  const calls = isRecord(message) ? message.tool_calls : undefined
  return {
    content: typeof content === 'string' ? content : '',
    toolCalls: Array.isArray(calls) ? calls.flatMap((call: unknown) => {
      if (!isRecord(call) || typeof call.id !== 'string' || !isRecord(call.function)) return []
      const name = call.function.name
      const args = call.function.arguments
      return typeof name === 'string' && typeof args === 'string' ? [{ id: call.id, name, argumentsJson: args }] : []
    }) : [],
  }
}

/**
 * A model reached through an OpenAI-compatible chat endpoint.
 * @param endpoint - the endpoint and model.
 * @param temperature - sampling temperature; 0 for the most repeatable answers.
 * @returns the model.
 */
export function httpModel(endpoint: Endpoint, temperature: number): ChatModel {
  const url = `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`
  return {
    label: `${endpoint.model} at ${new URL(url).host}`,
    async chat(request) {
      const body = {
        model: endpoint.model,
        messages: request.messages.map(wireOf),
        temperature,
        stream: false,
        ...(request.tools === undefined ? {} : {
          tools: request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
        }),
      }
      return replyOf(await post(url, endpoint.apiKey, body, 3))
    },
  }
}

/**
 * Read the endpoint from the environment. `EVAL_API_KEY` supplies the key,
 * `EVAL_BASE_URL` the base URL, and `EVAL_MODEL` the model. Only this
 * variable turns the evaluation into a paid run: a key meant for other tools,
 * such as `DEEPSEEK_API_KEY`, is not read.
 * @param env - the environment to read.
 * @returns the endpoint, or undefined when `EVAL_API_KEY` is unset or empty.
 */
export function endpointFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Endpoint | undefined {
  const apiKey = env.EVAL_API_KEY
  if (apiKey === undefined || apiKey === '') return undefined
  return {
    baseUrl: env.EVAL_BASE_URL ?? 'https://api.deepseek.com',
    apiKey,
    model: env.EVAL_MODEL ?? 'deepseek-chat',
  }
}

/** What a scripted model sees of one request. */
export interface ScriptedView {
  /** The conversation so far, including function results. */
  readonly messages: readonly ChatMessage[]
  /** Names of the functions it may call. */
  readonly tools: readonly string[]
}

/** The reply a scripted model cannot derive from what it sees. */
export const NO_ANSWER: string = "I can't tell from this conversation."

/**
 * A model that answers from the conversation alone, the way a model using
 * every fact it is given would. It never calls the network.
 * @param answer - derives a reply from what the request holds, or undefined when it holds no answer.
 * @returns the model.
 */
export function scriptedModel(answer: (view: ScriptedView) => ChatReply | undefined): ChatModel {
  return {
    label: 'scripted model',
    async chat(request) {
      return answer({ messages: request.messages, tools: (request.tools ?? []).map(tool => tool.name) }) ?? { content: NO_ANSWER, toolCalls: [] }
    },
  }
}

/**
 * Ask a model to call one function.
 * @param name - the function.
 * @param args - its arguments.
 * @returns a reply that carries only the call.
 */
export function callTool(name: string, args: Record<string, unknown>): ChatReply {
  return { content: '', toolCalls: [{ id: `call-${name}`, name, argumentsJson: JSON.stringify(args) }] }
}
