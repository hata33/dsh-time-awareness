/**
 * Pass counts of the live check, per scenario and arm, across samples.
 * @module
 */

import { SCENARIOS } from '../behavior/scenarios.ts'
import type { Scored } from './run.ts'

/** The compositions a tally names. */
export type TallyArm = 'baseline' | 'plugin' | 'prompt'

/** Pass counts of one scenario in one arm, across samples. */
export interface Tally {
  readonly scenario: string
  readonly arm: TallyArm
  readonly passed: number
  readonly total: number
}

/**
 * Count the answers of one scenario in one arm across samples.
 * @param scored - every scored answer.
 * @param scenario - the scenario id to tally.
 * @param arm - the arm to tally.
 * @returns passed and total; zero total when the combination was never run.
 */
export function tallyOf(scored: readonly Scored[], scenario: string, arm: TallyArm): Tally {
  const answers = scored.filter(answer => answer.scenario.id === scenario && answer.arm === arm)
  return { scenario, arm, passed: answers.filter(answer => answer.ok).length, total: answers.length }
}

/**
 * Tally every scenario in every arm.
 * @param scored - every scored answer.
 * @returns one row per scenario and arm that has at least one answer.
 */
export function tallies(scored: readonly Scored[]): Tally[] {
  const rows: Tally[] = []
  for (const scenario of SCENARIOS) {
    for (const arm of ['baseline', 'plugin', 'prompt'] as const) {
      const row = tallyOf(scored, scenario.id, arm)
      if (row.total > 0) rows.push(row)
    }
  }
  return rows
}
