/**
 * Behavioral coverage for the three time tools: registration names, wall-clock
 * renderings under an injected clock, calendar shifts across the United States
 * 2026 spring-forward, signed spans in both directions, and every classified
 * argument failure including the daylight-saving gap.
 * @module
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolArgsError, validateArgs } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { resolveConfig } from '../src/config.ts'
import type { ResolvedSettings } from '../src/config.ts'
import { TIME_DIFF_PARAMETERS, TIME_NOW_PARAMETERS, TIME_SHIFT_PARAMETERS, installTimeTools } from '../src/tools.ts'
import type { TimeToolsHost } from '../src/tools.ts'

/** New York settings for the daylight-saving and rendering cases. */
const NEW_YORK: ResolvedSettings = resolveConfig({ timeZone: 'America/New_York' })
/** Shanghai settings mirroring the documented reading example. */
const SHANGHAI: ResolvedSettings = resolveConfig({ timeZone: 'Asia/Shanghai' })

/** 2026-12-12T01:32:04Z, a northern-winter instant. */
const CLOCK_TICK = Date.UTC(2026, 11, 12, 1, 32, 4)

/**
 * Install the tools on a capture registry.
 * @param settings - resolved plugin settings.
 * @param clock - the fixed epoch source the tools read.
 * @returns the registered definitions by tool name.
 */
function install(settings: ResolvedSettings, clock: () => number): ReadonlyMap<string, ToolDefinition> {
  const byName = new Map<string, ToolDefinition>()
  const host: TimeToolsHost = {
    tools: {
      register(tool: ToolDefinition): () => void {
        byName.set(tool.name, tool)
        return () => {
          byName.delete(tool.name)
        }
      },
    },
  }
  installTimeTools(host, settings, clock)
  return byName
}

/**
 * Run one tool the way the registry would after schema validation: with typed
 * arguments and a minimal execution context.
 * @param tools - the registered definitions by tool name.
 * @param name - the tool to call.
 * @param args - validated arguments.
 * @returns the canonical value the body answers.
 */
async function callTool(tools: ReadonlyMap<string, ToolDefinition>, name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = tools.get(name)
  if (tool === undefined) throw new Error(`tool ${name} is not registered`)
  const exec: ToolRunContext = {
    callId: ToolCallId('test-call'),
    rootCallId: ToolCallId('test-call'),
    name,
    arguments: { ...args },
    signal: new AbortController().signal,
    // The registry mints executor-internal execution tokens; the fake asserts a plain symbol into the brand.
    token: Symbol('test-execution') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  }
  return tool.execute({ ...args }, exec)
}

/**
 * Build an assert.rejects predicate that requires the tool-argument error and
 * requires its violations to name every given needle.
 * @param needles - substrings the violation text must contain.
 * @returns the predicate.
 */
function expectArgsError(...needles: string[]): (error: unknown) => boolean {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ToolArgsError, `expected ToolArgsError, got ${String(error)}`)
    const text = error.violations.join(' ')
    for (const needle of needles) {
      assert.ok(text.includes(needle), `expected "${needle}" in the violations: ${text}`)
    }
    return true
  }
}

test('registers exactly the three time tools', () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.deepEqual([...tools.keys()].sort(), ['time_diff', 'time_now', 'time_shift'])
})

test('time_now renders the injected clock on the zone wall clock', async () => {
  assert.equal(
    await callTool(install(NEW_YORK, () => CLOCK_TICK), 'time_now', {}),
    '2026-12-11 Friday 20:32:04 -05:00 (America/New_York)',
  )
  assert.equal(
    await callTool(install(SHANGHAI, () => CLOCK_TICK), 'time_now', {}),
    '2026-12-12 Saturday 09:32:04 +08:00 (Asia/Shanghai)',
  )
})

test('time_shift minutes and hours are exact elapsed time', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-12-11 20:30:15', amount: 90, unit: 'minutes' }),
    '2026-12-11 20:30:15 +90 minutes -> 2026-12-11 Friday 22:00:15 -05:00 (America/New_York)',
  )
  // 24 exact hours across the 2026-03-08 spring-forward lands one wall-clock hour later in the day.
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-03-07 17:00:00', amount: 24, unit: 'hours' }),
    '2026-03-07 17:00:00 +24 hours -> 2026-03-08 Sunday 18:00:00 -04:00 (America/New_York)',
  )
})

test('time_shift days and weeks keep the time of day across the spring-forward', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-03-07 09:00:00', amount: 1, unit: 'days' }),
    '2026-03-07 09:00:00 +1 days -> 2026-03-08 Sunday 09:00:00 -04:00 (America/New_York)',
  )
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-03-07 09:00:00', amount: 3, unit: 'days' }),
    '2026-03-07 09:00:00 +3 days -> 2026-03-10 Tuesday 09:00:00 -04:00 (America/New_York)',
  )
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-01-01 12:00:00', amount: 2, unit: 'weeks' }),
    '2026-01-01 12:00:00 +2 weeks -> 2026-01-15 Thursday 12:00:00 -05:00 (America/New_York)',
  )
})

test('time_shift months move the month and clamp the day in both directions', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-01-31 09:00:00', amount: 1, unit: 'months' }),
    '2026-01-31 09:00:00 +1 months -> 2026-02-28 Saturday 09:00:00 -05:00 (America/New_York)',
  )
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-11-30 08:00:00', amount: 3, unit: 'months' }),
    '2026-11-30 08:00:00 +3 months -> 2027-02-28 Sunday 08:00:00 -05:00 (America/New_York)',
  )
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-03-31 05:00:00', amount: -1, unit: 'months' }),
    '2026-03-31 05:00:00 -1 months -> 2026-02-28 Saturday 05:00:00 -05:00 (America/New_York)',
  )
})

test('time_shift accepts negative amounts and date-only input', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-03-08 09:00:00', amount: -1, unit: 'days' }),
    '2026-03-08 09:00:00 -1 days -> 2026-03-07 Saturday 09:00:00 -05:00 (America/New_York)',
  )
  assert.equal(
    await callTool(tools, 'time_shift', { datetime: '2026-12-12', amount: -2, unit: 'weeks' }),
    '2026-12-12 -2 weeks -> 2026-11-28 Saturday 00:00:00 -05:00 (America/New_York)',
  )
})

test('time_diff reports the signed span with hour and day totals', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_diff', { from: '2026-12-12 09:00:00', to: '2026-12-14 12:30:00' }),
    '2026-12-12 09:00:00 -> 2026-12-14 12:30:00: 2d 3h 30m 0s later (51.5 hours, 2.15 days)',
  )
  assert.equal(
    await callTool(tools, 'time_diff', { from: '2026-12-14 12:30:00', to: '2026-12-12 09:00:00' }),
    '2026-12-14 12:30:00 -> 2026-12-12 09:00:00: 2d 3h 30m 0s earlier (-51.5 hours, -2.15 days)',
  )
  assert.equal(
    await callTool(tools, 'time_diff', { from: '2026-12-12 09:00:00', to: '2026-12-12 09:00:00' }),
    '2026-12-12 09:00:00 -> 2026-12-12 09:00:00: 0s, the same instant (0 hours, 0 days)',
  )
})

test('time_diff measures exact elapsed time across the spring-forward', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  assert.equal(
    await callTool(tools, 'time_diff', { from: '2026-03-07 09:00:00', to: '2026-03-08 09:00:00' }),
    '2026-03-07 09:00:00 -> 2026-03-08 09:00:00: 23h 0s later (23 hours, 0.96 days)',
  )
})

test('time_shift rejects a datetime outside the accepted format', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: 'March 8 2026', amount: 1, unit: 'days' }),
    expectArgsError('datetime', 'YYYY-MM-DD'),
  )
})

test('time tools reject impossible calendar values, naming the field', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: '2026-02-30 09:00:00', amount: 1, unit: 'days' }),
    expectArgsError('datetime'),
  )
  await assert.rejects(
    callTool(tools, 'time_diff', { from: '2026-01-01 25:00:00', to: '2026-01-02 09:00:00' }),
    expectArgsError('from'),
  )
})

test('a wall-clock time inside the spring-forward gap fails on the input and on the result', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: '2026-03-08 02:30:00', amount: 1, unit: 'days' }),
    expectArgsError('datetime', 'America/New_York', '2026-03-08 02:30:00'),
  )
  // The input exists, but a calendar shift can land in the gap.
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: '2026-03-07 02:30:00', amount: 1, unit: 'days' }),
    expectArgsError('result', '2026-03-08 02:30:00'),
  )
})

test('a shift beyond the four-digit years fails with an actionable error', async () => {
  const tools = install(NEW_YORK, () => CLOCK_TICK)
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: '2026-01-01 00:00:00', amount: 999_999_999, unit: 'days' }),
    expectArgsError('four-digit years'),
  )
  await assert.rejects(
    callTool(tools, 'time_shift', { datetime: '9999-12-31 23:59:00', amount: 5, unit: 'minutes' }),
    expectArgsError('four-digit years'),
  )
})

test('the schemas let the registry reject unknown units, fractional amounts, and missing fields', () => {
  assert.ok(
    validateArgs(TIME_SHIFT_PARAMETERS, { datetime: '2026-01-01 09:00:00', amount: 1, unit: 'fortnights' }).length > 0,
    'an unknown unit must be rejected',
  )
  assert.ok(
    validateArgs(TIME_SHIFT_PARAMETERS, { datetime: '2026-01-01 09:00:00', amount: 1.5, unit: 'days' }).length > 0,
    'a fractional amount must be rejected',
  )
  assert.ok(
    validateArgs(TIME_SHIFT_PARAMETERS, { datetime: '2026-01-01 09:00:00' }).length > 0,
    'missing required fields must be rejected',
  )
  assert.deepEqual(
    validateArgs(TIME_SHIFT_PARAMETERS, { datetime: '2026-01-01 09:00:00', amount: -2, unit: 'hours' }),
    [],
    'well-formed shift arguments must be accepted',
  )
  assert.deepEqual(
    validateArgs(TIME_DIFF_PARAMETERS, { from: '2026-01-01', to: '2026-01-02' }),
    [],
    'well-formed diff arguments must be accepted',
  )
  assert.deepEqual(
    validateArgs(TIME_NOW_PARAMETERS, {}),
    [],
    'time_now accepts an empty argument object',
  )
})
