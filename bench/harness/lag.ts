/**
 * How far a clock reading was taken after the insertion it answers. A reading
 * states whole seconds and drops its milliseconds, so it is compared with the
 * start of the second the insertion fell in: a reading taken in that same
 * second has a lag of zero.
 * @module
 */

/** A wall-clock instant a reading states. */
export interface StatedInstant {
  /** `YYYY-MM-DD` on this process's clock. */
  readonly date: string
  /** `HH:mm:ss` on this process's clock. */
  readonly time: string
}

/**
 * Epoch of a wall-clock instant on this process's clock.
 * @param instant - the stated instant.
 * @returns epoch milliseconds.
 */
export function epochOf(instant: StatedInstant): number {
  const [year = 0, month = 1, day = 1] = instant.date.split('-').map(Number)
  const [hour = 0, minute = 0, second = 0] = instant.time.split(':').map(Number)
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/**
 * Lag of a clock reading behind the insertion it answers.
 * @param stated - the instant the reading states, or undefined when it states none.
 * @param insertedAt - epoch milliseconds of the insertion.
 * @returns the lag in milliseconds; a reading before the insertion's second is negative, and no stated instant gives NaN.
 */
export function readingLag(stated: StatedInstant | undefined, insertedAt: number): number {
  if (stated === undefined) return Number.NaN
  return epochOf(stated) - Math.floor(insertedAt / 1000) * 1000
}
