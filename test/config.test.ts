import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveConfig } from '../src/config.ts'

const PROCESS_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone

test('every optional field falls back to its documented default', () => {
  assert.deepEqual(resolveConfig({}), {
    timeZone: PROCESS_ZONE,
    annotate: true,
    minGapMs: 0,
    tools: true,
    guidance: true,
    compactionAxis: true,
    clock: false,
    clockRefreshMs: 600_000,
  })
})

test('explicit values are kept and a guidance override is trimmed', () => {
  const settings = resolveConfig({
    timeZone: 'Asia/Tokyo',
    annotate: false,
    minGapMs: 60_000,
    tools: false,
    guidance: false,
    guidanceText: '  Use the clock.  ',
    compactionAxis: false,
    clock: true,
    clockRefreshMs: 0,
  })
  assert.deepEqual(settings, {
    timeZone: 'Asia/Tokyo',
    annotate: false,
    minGapMs: 60_000,
    tools: false,
    guidance: false,
    guidanceText: 'Use the clock.',
    compactionAxis: false,
    clock: true,
    clockRefreshMs: 0,
  })
  assert.equal(resolveConfig({ guidanceText: '   ' }).guidanceText, undefined)
})

test('a negative or fractional duration is refused with the field named', () => {
  assert.throws(() => resolveConfig({ minGapMs: -1 }), /time-awareness: minGapMs must be a non-negative safe integer, got -1/)
  assert.throws(() => resolveConfig({ minGapMs: 1.5 }), /time-awareness: minGapMs/)
  assert.throws(() => resolveConfig({ clockRefreshMs: -1 }), /time-awareness: clockRefreshMs/)
  assert.throws(() => resolveConfig({ clockRefreshMs: Number.NaN }), /time-awareness: clockRefreshMs/)
  assert.throws(() => resolveConfig({ minGapMs: Number.NaN }), /time-awareness: minGapMs must be a non-negative safe integer, got NaN/)
})

test('a guidanceText that is not text is refused with the field named', () => {
  // The loader schema rejects or coerces such a value first; a programmatic caller still learns which field is wrong.
  assert.throws(
    // @ts-expect-error the interface asks for text; a non-string is the value this check exists for
    () => resolveConfig({ guidanceText: 7 }),
    /time-awareness: guidanceText must be a string, got number/,
  )
})

test("'UTC' is accepted as a configured zone", () => {
  assert.equal(resolveConfig({ timeZone: 'UTC' }).timeZone, 'UTC')
})

test('a zone the platform does not know is refused at load', () => {
  assert.throws(() => resolveConfig({ timeZone: 'Mars/Olympus' }), /time-awareness: invalid IANA timeZone "Mars\/Olympus"/)
})
