/**
 * Named checks and notes for one benchmark case, printed as they are added.
 * @module
 */

/** One named check of a benchmark case. */
export interface Check {
  readonly label: string
  readonly ok: boolean
  readonly evidence: string
}

/** Collects the checks of one benchmark case. */
export class CheckList {
  private readonly checks: Check[] = []

  /**
   * Record one check.
   * @param label - what the check establishes.
   * @param ok - whether it holds.
   * @param evidence - the measured value shown beside the verdict.
   */
  check(label: string, ok: boolean, evidence = ''): void {
    this.checks.push({ label, ok, evidence })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${evidence === '' ? '' : ` :: ${evidence}`}`)
  }

  /**
   * Print one line of detail that is not a verdict.
   * @param text - the detail.
   */
  note(text: string): void {
    console.log(`     ${text}`)
  }

  /** The checks recorded so far. */
  get recorded(): readonly Check[] {
    return this.checks
  }

  /** How many recorded checks failed. */
  get failures(): number {
    return this.checks.filter(check => !check.ok).length
  }
}

/**
 * Print a section heading.
 * @param text - the heading.
 */
export function heading(text: string): void {
  console.log(`\n== ${text}`)
}
