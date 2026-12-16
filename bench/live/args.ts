/**
 * The selection a live check is started with: a profile that reaches a model,
 * and the overlays that give it one.
 * @module
 */

/** What the invocation selected. */
export interface LiveOptions {
  /** Profile whose app answers one-shot prompts and whose bundles include this package. */
  readonly profile: string
  /** Overlays that give the profile its real model. */
  readonly patches: readonly string[]
}

/**
 * Parse `--profile <name>` and the repeatable `--patch <path>`.
 * @param argv - the arguments after the script.
 * @returns the selection.
 * @throws Error when the profile is missing or an argument is neither flag.
 */
export function parseLiveArgs(argv: readonly string[]): LiveOptions {
  const patches: string[] = []
  let profile: string | undefined
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag ?? ''} needs a value`)
    if (flag === '--profile') profile = value
    else if (flag === '--patch') patches.push(value)
    else throw new Error(`expected --profile <name> or --patch <path>, got ${flag}`)
  }
  if (profile === undefined) throw new Error('pass --profile <name>: the profile that reaches the model and carries this package')
  return { profile, patches }
}
