import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { formatDuration, medianOf, measure, measureAsync, resultDigest } from '../bench/support/measure.ts'
import { findSessionDirectory, readSessionEvents, textOf } from '../bench/support/session-log.ts'
import type { LogEvent } from '../bench/support/session-log.ts'

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-time-awareness-bench-'))
}

function removed(directory: string): void {
  rmSync(directory, { recursive: true, force: true })
}

function loggedEvents(): LogEvent[] {
  return [1, 2, 3, 4, 5].map(seq => ({ type: 'agent/inbox/spliced', seq, data: { inserted: [{ id: `m-${seq}`, content: [{ type: 'text', text: `message ${seq}` }] }] } }))
}

/** Compress the events into the given number of zstd frames, one per durable append. */
function compressedLog(events: readonly LogEvent[], frames: number): Buffer {
  const lines = events.map(event => `${JSON.stringify(event)}\n`)
  const perFrame = Math.ceil(lines.length / frames)
  return Buffer.concat(Array.from({ length: frames }, (_, index) => zstdCompressSync(Buffer.from(lines.slice(index * perFrame, (index + 1) * perFrame).join('')))))
}

test('a session log is read across as many zstd frames as it was appended in', () => {
  const events = loggedEvents()
  for (const frames of [1, 2, 5]) {
    const directory = temporaryDirectory()
    try {
      writeFileSync(join(directory, 'session.v4.jsonl.zstd'), compressedLog(events, frames))
      assert.deepEqual(readSessionEvents(directory), events)
    } finally {
      removed(directory)
    }
  }
})

test('an uncompressed log is read as it lies, and the newest log of a directory wins', () => {
  const directory = temporaryDirectory()
  try {
    const older: LogEvent = { type: 'session/created', seq: 0 }
    writeFileSync(join(directory, 'session.v3.jsonl'), `${JSON.stringify(older)}\n`)
    writeFileSync(join(directory, 'session.v4.jsonl'), loggedEvents().map(event => `${JSON.stringify(event)}\n`).join(''))
    assert.deepEqual(readSessionEvents(directory), loggedEvents())
  } finally {
    removed(directory)
  }
})

test('a log that is not zstd data fails to read instead of returning events', () => {
  const directory = temporaryDirectory()
  const file = join(directory, 'session.v4.jsonl.zstd')
  try {
    assert.throws(() => readSessionEvents(directory), /no session log/)
    writeFileSync(file, 'not a compressed frame')
    assert.throws(() => readSessionEvents(directory), /does not start with a zstd frame/)
    writeFileSync(file, Buffer.concat([Buffer.from('damaged bytes before the first frame'), compressedLog(loggedEvents(), 1)]))
    assert.throws(() => readSessionEvents(directory), /does not start with a zstd frame/)
  } finally {
    removed(directory)
  }
})

test('a session is located below the home whatever working directory key it was stored under', () => {
  const home = temporaryDirectory()
  try {
    const sessions = join(home, 'sessions', 'a-working-directory-key', 'session-42')
    mkdirSync(sessions, { recursive: true })
    assert.equal(findSessionDirectory(home, 'session-42'), sessions)
    assert.equal(findSessionDirectory(home, 'session-43'), undefined)
    assert.equal(findSessionDirectory(join(home, 'absent'), 'session-42'), undefined)
  } finally {
    removed(home)
  }
})

test('the text of a logged message joins its text blocks', () => {
  assert.equal(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a b')
  assert.equal(textOf({ content: [] }), '')
  assert.equal(textOf(undefined), '')
})

function busyWait(milliseconds: number): () => void {
  return () => {
    const end = performance.now() + milliseconds
    while (performance.now() < end) {
      // Spin until the wall clock passes the wait.
    }
  }
}

test('measure reports nanoseconds per operation, checked against a one-millisecond wait', () => {
  const timing = measure({ setup: () => null, run: busyWait(1), iterations: 5, samples: 5, warmup: 1 })
  assert.equal(timing.samples.length, 5)
  assert.ok(timing.median >= 900_000, `median ${timing.median}`)
  assert.ok(timing.median < 50_000_000, `median ${timing.median}`)
  assert.ok(timing.minimum <= timing.median && timing.median <= timing.maximum)
  assert.ok(resultDigest() > 0)
})

test('measureAsync reports the awaited time per operation', async () => {
  const timing = await measureAsync({ setup: () => null, run: async () => busyWait(1)(), iterations: 5, samples: 5, warmup: 1 })
  assert.ok(timing.median >= 900_000, `median ${timing.median}`)
  assert.ok(timing.median < 50_000_000, `median ${timing.median}`)
})

test('the median is the middle sample once sorted, and durations print in their unit', () => {
  assert.equal(medianOf([3, 1, 2]), 2)
  assert.equal(medianOf([4, 1, 3, 2]), 2)
  assert.equal(formatDuration(1_500), '1.500 us')
  assert.equal(formatDuration(2_500_000), '2.500 ms')
})
