import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDateTime, formatGap, formatTime, formatWeekday, resolveZone, wallClock, wallClockYear } from '../src/timefmt.ts'

const SHANGHAI = 'Asia/Shanghai'
const NEW_YORK = 'America/New_York'
/** 2026-12-12T01:32:04Z. */
const INSTANT = Date.UTC(2026, 11, 12, 1, 32, 4)

test('wallClock reads the wall clock of the zone rather than of the process', () => {
  assert.deepEqual(wallClock(INSTANT, SHANGHAI), { date: '2026-12-12', time: '09:32:04', offset: '+08:00' })
  assert.equal(formatDateTime(INSTANT, 'UTC'), '2026-12-12 01:32:04')
  assert.equal(formatTime(INSTANT, SHANGHAI), '09:32:04')
  assert.equal(formatWeekday(INSTANT, SHANGHAI), 'Saturday')
})

test('midnight is hour 00 and UTC renders a zero offset', () => {
  assert.equal(wallClock(Date.UTC(2026, 11, 11, 16), SHANGHAI).time, '00:00:00')
  assert.equal(wallClock(INSTANT, 'UTC').offset, '+00:00')
})

test('the offset follows the zone across daylight-saving changes', () => {
  const summer = Date.UTC(2026, 6, 1, 12)
  const winter = Date.UTC(2026, 0, 1, 12)
  assert.deepEqual(wallClock(summer, NEW_YORK), { date: '2026-07-01', time: '08:00:00', offset: '-04:00' })
  assert.deepEqual(wallClock(winter, NEW_YORK), { date: '2026-01-01', time: '07:00:00', offset: '-05:00' })
})

test('formatGap uses the first-party units and always keeps seconds', () => {
  assert.equal(formatGap(0), '0s')
  assert.equal(formatGap(59_000), '59s')
  assert.equal(formatGap(185_000), '3m 5s')
  assert.equal(formatGap(184_500_000), '2d 3h 15m 0s')
  assert.equal(formatGap(183_600_000), '2d 3h 0s')
})

test('formatGap clamps a backward clock reading to zero', () => {
  assert.equal(formatGap(-5_000), '0s')
})

test('formatGap drops a fraction of a second and counts days past a hundred', () => {
  assert.equal(formatGap(500), '0s')
  assert.equal(formatGap(100 * 86_400_000 + 3_600_000), '100d 1h 0s')
  assert.equal(formatGap(2192 * 86_400_000), '2192d 0s')
})

test('years below 1000 keep four digits', () => {
  const early = new Date(0)
  // `setUTCFullYear` reads a literal year; `Date.UTC` would map 1 to 1901.
  early.setUTCFullYear(1, 0, 1)
  assert.equal(wallClock(early.getTime(), 'UTC').date, '0001-01-01')
  early.setUTCFullYear(999, 4, 5)
  assert.equal(wallClock(early.getTime(), 'UTC').date, '0999-05-05')
})

test('the offset keeps fractional hours and the seconds of a historical offset', () => {
  const noon = Date.UTC(2026, 11, 13, 4)
  assert.equal(wallClock(noon, 'Asia/Kolkata').offset, '+05:30')
  assert.equal(wallClock(noon, 'Asia/Kathmandu').offset, '+05:45')
  assert.equal(wallClock(noon, 'Pacific/Marquesas').offset, '-09:30')
  // Amsterdam kept local mean time, +00:17:30, until 1937.
  assert.deepEqual(wallClock(Date.UTC(1850, 0, 1, 12), 'Europe/Amsterdam'), { date: '1850-01-01', time: '12:17:30', offset: '+00:17:30' })
})

test('wallClockYear reads the year the zone renders', () => {
  // 9999-12-31 10:00 UTC is still year 9999 in UTC and already 10000-01-01 at +14:00.
  const edge = Date.UTC(9999, 11, 31, 10)
  assert.equal(wallClockYear(edge, 'UTC'), 9999)
  assert.equal(wallClockYear(edge, 'Pacific/Kiritimati'), 10000)
  // 0001-01-01 11:00 UTC is year 1 in UTC and already 0000-12-31 23:00 at -12:00.
  const dawn = -62_135_596_800_000 + 11 * 3_600_000
  assert.equal(wallClockYear(dawn, 'UTC'), 1)
  assert.equal(wallClockYear(dawn, 'Etc/GMT+12'), 0)
  assert.ok(Number.isNaN(wallClockYear(Number.POSITIVE_INFINITY, 'UTC')))
  assert.ok(Number.isNaN(wallClockYear(1e20, 'UTC')))
})

test('resolveZone accepts UTC, the one zone name outside `Area/Location`', () => {
  assert.equal(resolveZone({ timeZone: 'UTC' }), 'UTC')
})

test('resolveZone keeps the configured spelling and reports the process zone when omitted', () => {
  assert.equal(resolveZone({ timeZone: SHANGHAI }), SHANGHAI)
  // The platform prefers `Asia/Calcutta` for this zone; the name given is the name rendered.
  assert.equal(resolveZone({ timeZone: 'Asia/Kolkata' }), 'Asia/Kolkata')
  assert.equal(resolveZone({ timeZone: 'US/Eastern' }), 'US/Eastern')
  assert.equal(resolveZone({}), new Intl.DateTimeFormat().resolvedOptions().timeZone)
})

test('resolveZone refuses a zone the platform does not know', () => {
  assert.throws(() => resolveZone({ timeZone: 'Mars/Olympus' }), /time-awareness: invalid IANA timeZone "Mars\/Olympus" \(unsupported\)/)
  assert.throws(() => resolveZone({ timeZone: 'Shanghai' }), TypeError)
})
