/**
 * The selection a live check is started with: a profile that reaches a model,
 * the overlays that give it one, and how many samples to take.
 * @module
 */

/** Largest sample count one invocation may run; each sample is a full matrix of real turns. */
export const MAX_SAMPLES: number = 5

/** What the invocation selected. */
export interface LiveOptions {
  /** Profile whose app answers one-shot prompts and whose bundles include this package. */
  readonly profile: string
  /** Overlays that give the profile its real model. */
  readonly patches: readonly string[]
  /** How many times the whole matrix runs. */
  readonly samples: number
}

function samplesOf(value: string | undefined): number {
  if (value === undefined || value === '') return 1
  const samples = Number(value)
  if (!Number.isInteger(samples) || samples < 1 || samples > MAX_SAMPLES) {
    throw new Error(`--samples must be an integer from 1 through ${MAX_SAMPLES}, got ${String(value)}`)
  }
  return samples
}

/**
 * Parse `--profile <name>`, the repeatable `--patch <path>`, and `--samples <n>`.
 * @param argv - the arguments after the script.
 * @returns the selection.
 * @throws Error when the profile is missing or an argument is not a flag the check takes.
 */
export function parseLiveArgs(argv: readonly string[]): LiveOptions {
  const patches: string[] = []
  let profile: string | undefined
  let samples = 1
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--samples') {
      const raw = argv[index + 1]
      if (raw === undefined || raw.startsWith('--')) throw new Error('--samples needs a count')
      samples = samplesOf(raw)
      index += 1
      continue
    }
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag ?? ''} needs a value`)
    if (flag === '--profile') profile = value
    else if (flag === '--patch') patches.push(value)
    else throw new Error(`expected --profile <name>, --patch <path>, or --samples <n>, got ${flag}`)
    index += 1
  }
  if (profile === undefined) throw new Error('pass --profile <name>: the profile that reaches the model and carries this package')
  return { profile, patches, samples }
}
