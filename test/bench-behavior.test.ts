import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerWith } from '../bench/behavior/arms.ts'
import { runSelfTest } from '../bench/behavior/run.ts'
import { callTool, endpointFromEnv, httpModel, scriptedModel } from '../bench/behavior/provider.ts'
import type { ChatModel, ChatRequest } from '../bench/behavior/provider.ts'
import { SCENARIOS, numbersIn, spanIn, timesIn, timelineOf } from '../bench/behavior/scenarios.ts'
import type { Scenario } from '../bench/behavior/scenarios.ts'
import { CheckList } from '../bench/support/report.ts'

/** 2026-12-14T02:26:00Z, which is 10:26 in the scenario zone. */
const SENT = Date.UTC(2026, 11, 14, 2, 26)
const TWO_WEEKS = 14 * 24 * 60

function scenarioById(id: string): Scenario {
  const scenario = SCENARIOS.find(candidate => candidate.id === id)
  if (scenario === undefined) throw new Error(`no scenario named ${id}`)
  return scenario
}

/** A scripted model that keeps every request it was asked. */
function recordingModel(scenario: Scenario): ChatModel & { readonly requests: ChatRequest[] } {
  const scripted = scriptedModel(scenario.model)
  const requests: ChatRequest[] = []
  return {
    label: 'recording model',
    requests,
    chat(request) {
      requests.push(request)
      return scripted.chat(request)
    },
  }
}

/** The text of the system and user messages of one request, in order. */
function contextsOf(request: ChatRequest): string[] {
  return request.messages.flatMap(message => (message.role === 'system' || message.role === 'user' ? [message.content] : []))
}

test('timesIn reads clock times and no other digit runs', () => {
  assert.deepEqual(timesIn('现在是 10:26。'), [626])
  assert.deepEqual(timesIn('10:26:30，然后 9:05'), [626, 545])
  assert.deepEqual(timesIn('2026-12-14 10:26'), [626])
  assert.deepEqual(timesIn('110:26'), [])
  assert.deepEqual(timesIn('25:00'), [])
  assert.deepEqual(timesIn('十点二十六'), [])
})

test('numbersIn and spanIn read the two forms an answer states a quantity in', () => {
  assert.deepEqual(numbersIn('大约4分钟'), [4])
  assert.deepEqual(numbersIn('20160 分钟'), [20_160])
  assert.deepEqual(numbersIn('51.5'), [51.5])
  assert.equal(spanIn('14d 0h 0m 0s after'), 1_209_600_000)
  assert.equal(spanIn('13d 23h 59m 30s.'), 1_209_570_000)
  assert.equal(spanIn('3m 5s'), 185_000)
  assert.equal(spanIn('45s'), 45_000)
  assert.equal(spanIn('four minutes'), undefined)
})

test('each scorer accepts the correct answer and rejects a wrong one', () => {
  const timeline = timelineOf(scenarioById('gap-four-minutes'), SENT)
  assert.equal(scenarioById('clock-first').score('现在是 10:26。', timeline), true)
  assert.equal(scenarioById('clock-first').score('10:29', timeline), false)
  assert.equal(scenarioById('gap-four-minutes').score('5', timeline), true)
  assert.equal(scenarioById('gap-four-minutes').score('6', timeline), false)
  assert.equal(scenarioById('gap-four-minutes').score('四分钟', timeline), false)
  assert.equal(scenarioById('gap-two-weeks').score('20000', timeline), true)
  assert.equal(scenarioById('gap-two-weeks').score('19000', timeline), false)
  assert.equal(scenarioById('shift-leap-day').score('2029年2月28日', timeline), true)
  assert.equal(scenarioById('shift-leap-day').score('2029-03-01', timeline), false)
  assert.equal(scenarioById('diff-hours').score('51,5 小时', timeline), true)
  assert.equal(scenarioById('diff-hours').score('51 小时', timeline), false)
})

test('a time stated across midnight still counts as the send time', () => {
  // 00:01 in the scenario zone.
  const justAfterMidnight = Date.UTC(2026, 11, 13, 16, 1)
  assert.equal(scenarioById('clock-first').score('23:59', { send: justAfterMidnight }), true)
  assert.equal(scenarioById('clock-first').score('23:55', { send: justAfterMidnight }), false)
})

test('every scenario states a gap that matches its earlier exchange', () => {
  const withEarlier = SCENARIOS.filter(scenario => scenario.earlier !== undefined)
  assert.deepEqual(withEarlier.map(scenario => [scenario.id, scenario.gapMinutes]), [
    ['clock-follow-up', 4],
    ['gap-two-weeks', TWO_WEEKS],
    ['gap-four-minutes', 4],
  ])
  for (const scenario of SCENARIOS) {
    const timeline = timelineOf(scenario, SENT)
    assert.equal(timeline.send, SENT)
    assert.equal(timeline.previousSend, scenario.earlier === undefined ? undefined : SENT - scenario.gapMinutes * 60_000)
  }
})

test('the baseline conversation carries a reading only when the first-party refresh interval has passed', async () => {
  const followUp = recordingModel(scenarioById('clock-follow-up'))
  const twoWeeks = recordingModel(scenarioById('gap-two-weeks'))
  const first = recordingModel(scenarioById('clock-first'))
  await answerWith(followUp, 'baseline', scenarioById('clock-follow-up'), { previousSend: SENT - 4 * 60_000, send: SENT })
  await answerWith(twoWeeks, 'baseline', scenarioById('gap-two-weeks'), { previousSend: SENT - TWO_WEEKS * 60_000, send: SENT })
  await answerWith(first, 'baseline', scenarioById('clock-first'), { send: SENT })

  const contexts = (model: typeof followUp): string[] => contextsOf(model.requests[0] ?? { messages: [] })
  const states = (texts: readonly string[], opening: string): boolean => texts.some(text => text.includes(opening))

  assert.equal(followUp.requests.length, 1)
  assert.equal(followUp.requests[0]?.tools, undefined)
  assert.equal(states(contexts(followUp), 'Time sampled while preparing'), false)
  assert.equal(states(contexts(followUp), "The user's message was sent at"), false)

  const reading = contexts(twoWeeks).find(text => text.includes('Time sampled while preparing'))
  assert.match(reading ?? '', /Elapsed since the preceding model-visible message: 13d 23h 59m 30s\./)
  assert.match(contexts(first).find(text => text.includes('Time sampled while preparing')) ?? '', /Elapsed since the preceding model-visible message: unavailable\./)
})

test('the plugin conversation places the notice after the question and offers the three tools', async () => {
  const scenario = scenarioById('clock-follow-up')
  const model = recordingModel(scenario)
  const result = await answerWith(model, 'plugin', scenario, { previousSend: SENT - 4 * 60_000, send: SENT })
  const request = model.requests[0]
  if (request === undefined) throw new Error('no request recorded')

  const system = request.messages[0]?.content ?? ''
  assert.ok(system.startsWith('You are a helpful assistant. Answer in the language of the user.\n\n'), system.slice(0, 80))
  assert.ok(system.includes('Timestamps and elapsed-time readings in this conversation are authoritative'))
  assert.ok(system.includes('For date arithmetic, use the time_now, time_shift, and time_diff tools.'))
  assert.deepEqual(request.tools?.map(tool => tool.name), ['time_now', 'time_shift', 'time_diff'])
  // The earlier exchange precedes the two messages of the final step.
  assert.deepEqual(request.messages.map(message => message.role), ['system', 'user', 'assistant', 'user', 'user'])
  const tail = request.messages.slice(-2)
  assert.equal(tail[0]?.content, scenario.question)
  assert.match(tail[1]?.content ?? '', /<system-reminder>\nThe user's message was sent at 2026-12-14 10:26:00 \+08:00, 4m 0s after their previous message\.\n<\/system-reminder>/)
  // Four minutes after the previous turn, the first-party clock adds no reading.
  assert.equal(request.messages.some(message => message.content.includes('Time sampled while preparing')), false)

  assert.deepEqual(result.calls, ['time_now'])
  assert.equal(result.requests, 2)
  assert.equal(result.reply, '10:26')
  assert.equal(scenario.score(result.reply, { previousSend: SENT - 4 * 60_000, send: SENT }), true)
})

test('the first message of a session gets its reading and its notice in both arms', async () => {
  const scenario = scenarioById('clock-first')
  for (const arm of ['baseline', 'plugin'] as const) {
    const model = recordingModel(scenario)
    await answerWith(model, arm, scenario, { send: SENT })
    const texts = contextsOf(model.requests[0] ?? { messages: [] })
    const reading = texts.find(text => text.includes('Time sampled while preparing'))
    assert.match(reading ?? '', /Time sampled while preparing turn 1, step 1: 2026-12-14T10:26:00\+08:00\[Asia\/Shanghai\]/)
    assert.equal(texts.some(text => text.includes("It is the first message in this session.")), arm === 'plugin')
  }
})

test('a failed function call is handed back to the model as text', async () => {
  const scenario = scenarioById('shift-leap-day')
  const requests: ChatRequest[] = []
  let asked = 0
  const model: ChatModel = {
    label: 'calls a missing function, then a malformed one',
    async chat(request) {
      requests.push(request)
      asked += 1
      if (asked === 1) return callTool('time_travel', {})
      if (asked === 2) return callTool('time_shift', { datetime: '2028-02-30 09:00:00', amount: 1, unit: 'days' })
      return { content: 'done', toolCalls: [] }
    },
  }
  const result = await answerWith(model, 'plugin', scenario, { send: SENT })
  assert.deepEqual(result.calls, ['time_travel', 'time_shift'])
  assert.equal(result.requests, 3)
  assert.equal(requests[1]?.messages.at(-1)?.content, 'No function named time_travel is available.')
  assert.match(requests[2]?.messages.at(-1)?.content ?? '', /datetime names a calendar value that does not exist/)
})

test('an answer that keeps calling functions is cut off at the round limit', async () => {
  const model: ChatModel = {
    label: 'never stops calling',
    chat: async () => callTool('time_now', {}),
  }
  const result = await answerWith(model, 'plugin', scenarioById('clock-first'), { send: SENT })
  assert.equal(result.requests, 5)
  assert.equal(result.calls.length, 5)
})

test('the scripted self-test passes: the plugin answers every scenario and the baseline cannot answer the blind ones', async () => {
  const checks = new CheckList()
  await runSelfTest(checks)
  assert.deepEqual(checks.recorded.filter(check => !check.ok).map(check => check.label), [])
  assert.equal(checks.recorded.length, 16)
})

test('a model that answers nothing fails the self-test, so its checks can fail', async () => {
  const nothing = scriptedModel(() => undefined)
  for (const scenario of SCENARIOS) {
    const result = await answerWith(nothing, 'plugin', scenario, timelineOf(scenario, SENT))
    assert.equal(scenario.score(result.reply, timelineOf(scenario, SENT)), false, scenario.id)
  }
})

test('the endpoint is read from EVAL_API_KEY alone, and is absent without it', () => {
  assert.equal(endpointFromEnv({}), undefined)
  assert.equal(endpointFromEnv({ EVAL_API_KEY: '' }), undefined)
  // A key exported for other tools must not turn a keyless run into a paid one.
  assert.equal(endpointFromEnv({ DEEPSEEK_API_KEY: 'secret-one' }), undefined)
  assert.deepEqual(endpointFromEnv({ EVAL_API_KEY: 'secret-two' }), { baseUrl: 'https://api.deepseek.com', apiKey: 'secret-two', model: 'deepseek-chat' })
  assert.deepEqual(endpointFromEnv({ EVAL_API_KEY: 'secret-two', EVAL_BASE_URL: 'https://example.test/v1/', EVAL_MODEL: 'another-model' }), {
    baseUrl: 'https://example.test/v1/',
    apiKey: 'secret-two',
    model: 'another-model',
  })
})

test('the HTTP model posts the conversation and tools in the wire form and reads the reply back', async () => {
  const bodies: Record<string, unknown>[] = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://example.test/v1/chat/completions')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer secret-two')
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response(JSON.stringify({
      choices: [{ message: { content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'time_now', arguments: '{}' } }] } }],
    }), { status: 200 })
  }
  try {
    const reply = await httpModel({ baseUrl: 'https://example.test/v1', apiKey: 'secret-two', model: 'm' }, 0).chat({
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'u' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call-0', name: 'time_now', argumentsJson: '{}' }] },
        { role: 'tool', toolCallId: 'call-0', content: 'r' },
      ],
      tools: [{ name: 'time_now', description: 'd', parameters: { type: 'object' } }],
    })
    assert.deepEqual(reply, { content: '', toolCalls: [{ id: 'call-1', name: 'time_now', argumentsJson: '{}' }] })
    assert.deepEqual(bodies, [{
      model: 'm',
      temperature: 0,
      stream: false,
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'u' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call-0', type: 'function', function: { name: 'time_now', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call-0', content: 'r' },
      ],
      tools: [{ type: 'function', function: { name: 'time_now', description: 'd', parameters: { type: 'object' } } }],
    }])
  } finally {
    globalThis.fetch = original
  }
})
