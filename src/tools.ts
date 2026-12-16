/**
 * The three model-facing time tools: `time_now` reads the current wall clock,
 * `time_shift` moves a wall-clock value by whole units, and `time_diff`
 * measures the signed span between two wall-clock values. Every rendering is
 * on the configured zone, and every failure is a `ToolArgsError` naming the
 * field and the accepted input.
 * @module
 */

import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { IntegerValueSchemaSpec, ParameterSchemaSpec, StringValueSchemaSpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { parseLocalCalendar, resolveLocalInstant } from '@deepseek-ai/dsh-util-time'
import type { LocalCalendarTime } from '@deepseek-ai/dsh-util-time'
import type { ResolvedSettings } from './config.ts'
import { formatDateTime, formatGap, formatWeekday, wallClock, wallClockYear } from './timefmt.ts'

/**
 * Registry surface the tools install on, so tests can substitute a capture
 * registry; the Cordis `Context` satisfies it.
 */
export interface TimeToolsHost {
  /** Tool registry the three time tools register on. */
  readonly tools: {
    /**
     * Register one tool in the calling scope.
     * @param tool - the registry-ready definition.
     * @returns the disposer that unregisters the tool.
     */
    register(tool: ToolDefinition): () => void
  }
}

/** Milliseconds in one exact minute. */
const MS_PER_MINUTE = 60_000
/** Milliseconds in one exact hour. */
const MS_PER_HOUR = 3_600_000
/** Milliseconds in one exact day. */
const MS_PER_DAY = 86_400_000

/**
 * Smallest whole-unit count that cannot land inside years 0001 through 9999
 * from any start inside them, which also keeps the platform date arithmetic
 * inside its range.
 */
const MAX_CALENDAR_SHIFT: Readonly<Record<'days' | 'weeks' | 'months', number>> = {
  days: 3_652_059,
  weeks: 521_723,
  months: 119_988,
}

/** Accepted `time_shift` units, in the order the schema enum lists them. */
const SHIFT_UNITS = ['minutes', 'hours', 'days', 'weeks', 'months'] as const

/** One `time_shift` unit; `minutes` and `hours` are exact, the rest are calendar moves. */
type ShiftUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months'

/** Schema of one required string parameter. */
type RequiredString = StringValueSchemaSpec & { readonly required: true }

/** Schema of one required integer parameter. */
type RequiredInteger = IntegerValueSchemaSpec & { readonly required: true }

/**
 * Shape a `datetime`, `from`, or `to` parameter must spell: a date, optionally
 * a time whose seconds default to zero.
 */
const WALL_CLOCK_PATTERN = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(?::(\d{2}))?)?$/

/** The spellings {@link WALL_CLOCK_PATTERN} accepts, as the parameter descriptions and diagnostics state them. */
const WALL_CLOCK_FORMATS = '"YYYY-MM-DD", "YYYY-MM-DD HH:mm", or "YYYY-MM-DD HH:mm:ss"'

/**
 * Model-facing parameter schema of `time_now`, which reads no parameters.
 * Exported so schema-level tests validate the same object the registry gets.
 */
export const TIME_NOW_PARAMETERS: ParameterSchemaSpec = {}

/**
 * Model-facing parameter schema of `time_shift`.
 * Exported so schema-level tests validate the same object the registry gets.
 */
export const TIME_SHIFT_PARAMETERS: {
  readonly datetime: RequiredString
  readonly amount: RequiredInteger
  readonly unit: RequiredString & { readonly enum: readonly ShiftUnit[] }
} = {
  datetime: {
    type: 'string',
    required: true,
    description: `Wall-clock datetime ${WALL_CLOCK_FORMATS} in the configured time zone.`,
  },
  amount: {
    type: 'integer',
    required: true,
    description: 'Whole number of units to move the datetime; may be negative.',
  },
  unit: {
    type: 'string',
    required: true,
    enum: [...SHIFT_UNITS],
    description: 'Minutes and hours are exact elapsed time; days, weeks, and months keep the time of day across daylight-saving changes.',
  },
}

/**
 * Model-facing parameter schema of `time_diff`.
 * Exported so schema-level tests validate the same object the registry gets.
 */
export const TIME_DIFF_PARAMETERS: {
  readonly from: RequiredString
  readonly to: RequiredString
} = {
  from: {
    type: 'string',
    required: true,
    description: `Start datetime ${WALL_CLOCK_FORMATS} in the configured time zone.`,
  },
  to: {
    type: 'string',
    required: true,
    description: 'End datetime in the same format.',
  },
}

/** Render one integer as two digits. */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Render parsed wall-clock fields as `YYYY-MM-DD HH:mm:ss`. */
function formatFields(time: LocalCalendarTime): string {
  return `${time.year}-${pad2(time.month)}-${pad2(time.day)} ${pad2(time.hour)}:${pad2(time.minute)}:${pad2(time.second)}`
}

/**
 * Render one instant as the full reading the tools answer:
 * `YYYY-MM-DD weekday HH:mm:ss +08:00 (Zone)`.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone the reading names.
 * @returns the reading text.
 */
function renderReading(epochMs: number, timeZone: string): string {
  const clock = wallClock(epochMs, timeZone)
  return `${clock.date} ${formatWeekday(epochMs, timeZone)} ${clock.time} ${clock.offset} (${timeZone})`
}

/**
 * Format one ratio with at most two decimal places and no trailing zeros.
 * @param value - the ratio, signed.
 * @returns for example `51.5` or `-2.15`.
 */
function formatTotal(value: number): string {
  return String(Number(value.toFixed(2)))
}

/**
 * Parse one wall-clock parameter.
 * @param value - the model-supplied text.
 * @param field - the parameter name the diagnostics name.
 * @returns the parsed fields; a date-only value reads as midnight, and a time without seconds as the first second of that minute.
 * @throws ToolArgsError when the text does not spell the format or names an impossible calendar value.
 */
function parseWallClock(value: string, field: string): LocalCalendarTime {
  const [, date = '', hourMinute = '00:00', second = '00'] = WALL_CLOCK_PATTERN.exec(value) ?? []
  if (date === '') {
    throw new ToolArgsError([`${field} must be ${WALL_CLOCK_FORMATS}, got ${JSON.stringify(value)}`])
  }
  const parsed = parseLocalCalendar(date, `${hourMinute}:${second}`)
  if (parsed.kind === 'rejected') {
    throw new ToolArgsError([`${field} names a calendar value that does not exist: ${JSON.stringify(value)} (${parsed.reason}); give real month, day, hour, minute, and second fields`])
  }
  return parsed.time
}

/**
 * Resolve parsed wall-clock fields to an epoch in the zone.
 * @param time - parsed fields naming a real calendar value.
 * @param subject - the diagnostic label: the field name, or `result` for a computed value.
 * @param timeZone - IANA zone the wall clock belongs to.
 * @returns the epoch milliseconds.
 * @throws ToolArgsError when the wall clock skips forward over the value.
 */
function resolveWallClock(time: LocalCalendarTime, subject: string, timeZone: string): number {
  const epoch = resolveLocalInstant(time, timeZone)
  if (epoch === undefined) {
    const advice = subject === 'result'
      ? 'shift by minutes or hours instead, or start from another time of day'
      : 'use a wall-clock time the zone has'
    throw new ToolArgsError([`${subject} ${formatFields(time)} does not exist on the ${timeZone} wall clock (the zone skips forward over it); ${advice}`])
  }
  return epoch
}

/**
 * Parse and resolve one wall-clock parameter to an epoch.
 * @param value - the model-supplied text.
 * @param field - the parameter name the diagnostics name.
 * @param timeZone - IANA zone the wall clock belongs to.
 * @returns the epoch milliseconds.
 * @throws ToolArgsError when the text is malformed or the wall clock skips the value.
 */
function parseInstant(value: string, field: string, timeZone: string): number {
  return resolveWallClock(parseWallClock(value, field), field, timeZone)
}

/**
 * Day count of one Gregorian month. `Date` owns the leap-year rule: day zero of
 * the following month is the last day of this one.
 * @param year - calendar year.
 * @param month - month from 1 through 12.
 * @returns the day count.
 */
function daysInMonth(year: number, month: number): number {
  const probe = new Date(0)
  probe.setUTCFullYear(year, month, 0)
  return probe.getUTCDate()
}

/**
 * Shift wall-clock fields by whole calendar days, weeks, or months. `Date`
 * normalizes days and weeks across month and year edges; a month move keeps
 * the month and clamps the day to the target month's length.
 * @param time - the fields to move.
 * @param amount - signed whole count.
 * @param unit - `days`, `weeks`, or `months`.
 * @returns the shifted fields, carrying the input time of day.
 */
function shiftCalendarFields(time: LocalCalendarTime, amount: number, unit: 'days' | 'weeks' | 'months'): LocalCalendarTime {
  if (unit === 'months') {
    const totalMonths = time.year * 12 + (time.month - 1) + amount
    const year = Math.floor(totalMonths / 12)
    const month = totalMonths - year * 12 + 1
    return { ...time, year, month, day: Math.min(time.day, daysInMonth(year, month)) }
  }
  const civil = new Date(0)
  // `setUTCFullYear` reads a literal year; `Date.UTC` would map 0 through 99 to 1900 through 1999.
  civil.setUTCFullYear(time.year, time.month - 1, time.day)
  civil.setUTCDate(civil.getUTCDate() + amount * (unit === 'weeks' ? 7 : 1))
  return { ...time, year: civil.getUTCFullYear(), month: civil.getUTCMonth() + 1, day: civil.getUTCDate() }
}

/**
 * Register `time_now`, `time_shift`, and `time_diff` on the tool registry.
 * Each registration hands its disposer to the registry fiber, so disposing
 * the plugin context unregisters the tools.
 * @param ctx - context carrying the tool registry; disposal removes the tools.
 * @param settings - resolved plugin settings; `timeZone` names every rendering zone.
 * @param clock - source of the current epoch milliseconds; tests inject a fixed one.
 */
export function installTimeTools(ctx: TimeToolsHost, settings: ResolvedSettings, clock: () => number = Date.now): void {
  const zone = settings.timeZone

  ctx.tools.register(defineTool({
    name: 'time_now',
    description: "Current date and time on the user's wall clock. Read it before answering about \"now\", \"today\", or any relative time.",
    parameters: TIME_NOW_PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return renderReading(clock(), zone)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'time_shift',
    description: "Move a wall-clock datetime by a whole number of units in the user's time zone and answer the shifted wall clock.",
    parameters: TIME_SHIFT_PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const from = parseWallClock(args.datetime, 'datetime')
      const fromEpoch = resolveWallClock(from, 'datetime', zone)
      const shift = `${args.amount < 0 ? '-' : '+'}${Math.abs(args.amount)} ${args.unit}`
      let toEpoch: number
      if (args.unit === 'minutes' || args.unit === 'hours') {
        toEpoch = fromEpoch + args.amount * (args.unit === 'minutes' ? MS_PER_MINUTE : MS_PER_HOUR)
        // The bound is the year the zone renders: its offset can carry the local date past either end of a UTC year that is still in range.
        const year = wallClockYear(toEpoch, zone)
        if (!(year >= 1 && year <= 9999)) {
          throw new ToolArgsError([`datetime ${shift} lands outside the four-digit years (0001 through 9999) this tool formats`])
        }
      } else {
        if (Math.abs(args.amount) >= MAX_CALENDAR_SHIFT[args.unit]) {
          throw new ToolArgsError([`datetime ${shift} lands outside the four-digit years (0001 through 9999) this tool formats`])
        }
        const shifted = shiftCalendarFields(from, args.amount, args.unit)
        if (shifted.year < 1 || shifted.year > 9999) {
          throw new ToolArgsError([`datetime ${shift} lands in year ${shifted.year}, outside the four-digit years (0001 through 9999) this tool formats`])
        }
        toEpoch = resolveWallClock(shifted, 'result', zone)
      }
      return `${args.datetime} ${shift} -> ${renderReading(toEpoch, zone)}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'time_diff',
    description: "Signed span between two wall-clock datetimes in the user's time zone, in day/hour/minute/second units plus hour and day totals.",
    parameters: TIME_DIFF_PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const fromEpoch = parseInstant(args.from, 'from', zone)
      const toEpoch = parseInstant(args.to, 'to', zone)
      const gapMs = toEpoch - fromEpoch
      const direction = gapMs < 0 ? 'earlier' : gapMs > 0 ? 'later' : 'the same instant'
      const separator = gapMs === 0 ? ', ' : ' '
      return `${formatDateTime(fromEpoch, zone)} -> ${formatDateTime(toEpoch, zone)}: `
        + `${formatGap(Math.abs(gapMs))}${separator}${direction} `
        + `(${formatTotal(gapMs / MS_PER_HOUR)} hours, ${formatTotal(gapMs / MS_PER_DAY)} days)`
    },
  }))
}
