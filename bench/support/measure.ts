/**
 * Micro-benchmark timing. One measurement takes several samples of a fixed
 * iteration count, each over a state the caller builds afresh, and reports
 * the time per operation.
 * @module
 */

import { performance } from 'node:perf_hooks'

/** Per-operation timings of one measured operation, in nanoseconds. */
export interface Timing {
  /** One value per sample: the sample's total time divided by its iteration count. */
  readonly samples: readonly number[]
  readonly median: number
  readonly minimum: number
  readonly p95: number
  readonly maximum: number
}

/** Inputs of one measurement. */
export interface MeasureInput<State> {
  /** Builds the state one sample runs on; a fresh object graph per sample keeps a fold from running on warmed inputs. */
  readonly setup: () => State
  /** The operation to time; its result reaches the digest, so it cannot be discarded. */
  readonly run: (state: State) => unknown
  /** Operations timed in each sample. */
  readonly iterations: number
  /** Sample count. */
  readonly samples: number
  /** Untimed operations before the first sample. */
  readonly warmup?: number
}

let digest = 0

function quantile(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index] ?? 0
}

function summarize(samples: readonly number[]): Timing {
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    samples,
    median: quantile(sorted, 0.5),
    minimum: sorted[0] ?? 0,
    p95: quantile(sorted, 0.95),
    maximum: sorted.at(-1) ?? 0,
  }
}

/**
 * Time one operation.
 * @param input - the state builder, the operation, and the sample plan.
 * @returns the per-operation timings.
 */
export function measure<State>(input: MeasureInput<State>): Timing {
  const warmup = input.warmup ?? Math.max(1, Math.min(input.iterations, input.samples))
  for (let index = 0; index < warmup; index += 1) digest += String(input.run(input.setup())).length
  const samples: number[] = []
  for (let sample = 0; sample < input.samples; sample += 1) {
    const state = input.setup()
    const started = performance.now()
    for (let index = 0; index < input.iterations; index += 1) digest += String(input.run(state)).length
    samples.push(perOperation(started, input.iterations))
  }
  return summarize(samples)
}

/** Nanoseconds per operation of a sample that ran `iterations` operations since `started` milliseconds. */
function perOperation(started: number, iterations: number): number {
  return ((performance.now() - started) * 1e6) / iterations
}

/** Inputs of one measurement whose operation is asynchronous. */
export interface AsyncMeasureInput<State> {
  /** Builds the state one sample runs on. */
  readonly setup: () => State
  /** The operation to time; each call is awaited before the next one starts. */
  readonly run: (state: State) => Promise<unknown>
  /** Operations timed in each sample. */
  readonly iterations: number
  /** Sample count. */
  readonly samples: number
  /** Untimed operations before the first sample. */
  readonly warmup?: number
}

/**
 * Time one asynchronous operation. The per-operation time includes the
 * promise bookkeeping of its await.
 * @param input - the state builder, the operation, and the sample plan.
 * @returns the per-operation timings.
 */
export async function measureAsync<State>(input: AsyncMeasureInput<State>): Promise<Timing> {
  const warmup = input.warmup ?? Math.max(1, Math.min(input.iterations, input.samples))
  for (let index = 0; index < warmup; index += 1) digest += String(await input.run(input.setup())).length
  const samples: number[] = []
  for (let sample = 0; sample < input.samples; sample += 1) {
    const state = input.setup()
    const started = performance.now()
    for (let index = 0; index < input.iterations; index += 1) digest += String(await input.run(state)).length
    samples.push(perOperation(started, input.iterations))
  }
  return summarize(samples)
}

/** The median of a few individual measurements. */
export function medianOf(values: readonly number[]): number {
  return summarize(values).median
}

/**
 * A digest of every result the timed operations returned. Printing it proves
 * the operations ran and their results were consumed.
 * @returns the digest.
 */
export function resultDigest(): number {
  return digest
}

/**
 * Render a duration for a report.
 * @param nanoseconds - the duration.
 * @returns microseconds below a millisecond, otherwise milliseconds, with three decimals.
 */
export function formatDuration(nanoseconds: number): string {
  return nanoseconds < 1e6 ? `${(nanoseconds / 1e3).toFixed(3)} us` : `${(nanoseconds / 1e6).toFixed(3)} ms`
}
