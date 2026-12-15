/**
 * Overhead benchmark: the time the plugin's own code takes on the event and
 * step paths, and what it adds to the model's input in a real harness.
 * @module
 */

import { PACKAGE_ROOT, packPlugin, resolveHarness } from '../support/harness.ts'
import type { Harness } from '../support/harness.ts'
import { heading } from '../support/report.ts'
import { CheckList } from '../support/report.ts'
import { runModelInput } from './model-input.ts'
import { runPerf } from './perf.ts'

async function main(): Promise<number> {
  const checks = new CheckList()
  await runPerf()
  let harness: Harness
  try {
    harness = resolveHarness()
  } catch (error) {
    console.log(`\nskipped: model-input sizes need a harness. ${error instanceof Error ? error.message : String(error)}`)
    return 0
  }
  const linked = process.env.BENCH_PLUGIN === 'link'
  const packed = linked ? undefined : packPlugin()
  try {
    await runModelInput(harness, packed?.file ?? PACKAGE_ROOT, checks)
  } catch (error) {
    console.error(`\nFAILED while measuring the model input: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    packed?.cleanup()
  }
  const failed = checks.failures
  heading(`${checks.recorded.length - failed} of ${checks.recorded.length} checks passed`)
  return failed === 0 ? 0 : 1
}

process.exitCode = await main()
