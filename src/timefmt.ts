/**
 * Model-facing time text: zone resolution, wall-clock fields, and elapsed spans.
 * Zone validation and span decomposition come from the platform and from
 * `@deepseek-ai/dsh-util-time`; this module owns only the rendering.
 */

import { canonicalizeTimeZone, Duration } from '@deepseek-ai/dsh-util-time'

/** Zone selection for every time this plugin renders. */
export interface ZoneOptions {
  /** IANA `Area/Location` name such as `Asia/Shanghai`; omit for the Node process zone. */
  readonly timeZone?: string
}

/** Numeric fields of one instant as read on a wall clock in one zone. */
export interface WallClock {
  /** Calendar day, `YYYY-MM-DD`; years below 1000 keep four digits. */
  readonly date: string
  /** Time of day, `HH:mm:ss`, with midnight as `00`. */
  readonly time: string
  /** UTC offset of the zone at that instant, `+08:00` or `-04:00`, with seconds appended where the zone's history has them. */
  readonly offset: string
}

interface ZoneFormatters {
  readonly parts: Intl.DateTimeFormat
  readonly weekday: Intl.DateTimeFormat
}

const formatters = new Map<string, ZoneFormatters>()

function formattersFor(timeZone: string): ZoneFormatters {
  const existing = formatters.get(timeZone)
  if (existing !== undefined) return existing
  const created: ZoneFormatters = {
    parts: new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
      timeZone,
    }),
    weekday: new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }),
  }
  formatters.set(timeZone, created)
  return created
}

/**
 * Resolve the zone every rendering uses. The platform decides which names are
 * zones (the same check `@deepseek-ai/dsh-time-context` applies); the spelling
 * a caller gave is kept for rendering, so a configured `Asia/Kolkata` is not
 * reported back under the platform's preferred `Asia/Calcutta`.
 * @param options - the configured zone, or none for the Node process zone.
 * @returns the configured zone as written, or the process zone's name.
 * @throws TypeError when the configured or process zone is not a zone the platform accepts.
 */
export function resolveZone(options: ZoneOptions): string {
  const processZone = options.timeZone === undefined
  const candidate = options.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone
  const result = canonicalizeTimeZone(candidate)
  if (result.kind === 'accepted') return candidate
  if (processZone) {
    throw new TypeError(`time-awareness: the Node process time zone ${JSON.stringify(candidate)} is not a zone the platform accepts (${result.reason}); set timeZone explicitly`)
  }
  throw new TypeError(`time-awareness: invalid IANA timeZone ${JSON.stringify(candidate)} (${result.reason}); give a name such as "Asia/Shanghai", or omit it for the process zone`)
}

/**
 * Normalize the platform's `longOffset` zone name so the rendered offset does
 * not depend on the ICU build: the hour always takes two digits and UTC reads
 * `+00:00`.
 * @param zoneName - value of the `timeZoneName` format part.
 * @returns the offset as `+00:00`, `+05:30`, or `+05:53:28`.
 */
function normalizeOffset(zoneName: string): string {
  if (zoneName === 'GMT') return '+00:00'
  return zoneName.replace(/^GMT([+-])(\d{1,2}):/, (_prefix, sign: string, hour: string) => `${sign}${hour.padStart(2, '0')}:`)
}

/**
 * Read one instant on the wall clock of a zone.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone name; the platform throws for an invalid one.
 * @returns the calendar day, time of day, and UTC offset at that instant.
 */
export function wallClock(epochMs: number, timeZone: string): WallClock {
  const parts = formattersFor(timeZone).parts.formatToParts(epochMs)
  const value = (type: Intl.DateTimeFormatPartTypes): string => parts.find(part => part.type === type)?.value ?? ''
  return {
    date: `${value('year').padStart(4, '0')}-${value('month')}-${value('day')}`,
    time: `${value('hour')}:${value('minute')}:${value('second')}`,
    offset: normalizeOffset(value('timeZoneName')),
  }
}

/** Widest instant a `Date` represents, in milliseconds: 100 million days from the epoch. */
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000

/**
 * Read the calendar year of one instant on the wall clock of a zone. The year
 * is the one {@link wallClock} renders, so a zone's offset is already applied.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone name.
 * @returns the year, with years before 1 CE counting down from zero, or NaN for an instant no `Date` represents.
 */
export function wallClockYear(epochMs: number, timeZone: string): number {
  if (!Number.isFinite(epochMs) || Math.abs(epochMs) > MAX_DATE_MILLISECONDS) return Number.NaN
  const [, sign, hour = '0', minute = '0', second = '0'] = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(wallClock(epochMs, timeZone).offset) ?? []
  if (sign === undefined) return Number.NaN
  const seconds = Number(hour) * 3_600 + Number(minute) * 60 + Number(second)
  return new Date(epochMs + (sign === '-' ? -seconds : seconds) * 1000).getUTCFullYear()
}

/**
 * Format an instant as `YYYY-MM-DD HH:mm:ss` in a zone.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone name.
 * @returns the wall-clock date and time.
 */
export function formatDateTime(epochMs: number, timeZone: string): string {
  const clock = wallClock(epochMs, timeZone)
  return `${clock.date} ${clock.time}`
}

/**
 * Format the time of day of an instant as `HH:mm:ss` in a zone.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone name.
 * @returns the wall-clock time of day.
 */
export function formatTime(epochMs: number, timeZone: string): string {
  return wallClock(epochMs, timeZone).time
}

/**
 * Format the weekday name of an instant in a zone.
 * @param epochMs - Unix epoch milliseconds.
 * @param timeZone - IANA zone name.
 * @returns the English weekday, for example `Saturday`.
 */
export function formatWeekday(epochMs: number, timeZone: string): string {
  return formattersFor(timeZone).weekday.format(epochMs)
}

/**
 * Format a span with the units the first-party time context uses: `2d 3h 15m 0s`.
 * Zero higher units are omitted and seconds are always present. A backward
 * clock reading clamps to zero.
 * @param milliseconds - the span; negative values read as zero.
 * @returns the compact span text.
 */
export function formatGap(milliseconds: number): string {
  const { days, hours, minutes, seconds } = Duration.fromMilliseconds(Math.max(0, milliseconds)).decompose()
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}m`)
  parts.push(`${seconds}s`)
  return parts.join(' ')
}
