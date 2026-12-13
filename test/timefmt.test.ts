import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDateTime, formatGap, formatTime, formatWeekday, resolveZone, wallClock } from '../src/timefmt.ts'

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
