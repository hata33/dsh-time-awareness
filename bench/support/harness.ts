/**
 * Launch DeepSeek Harness in an isolated home for keyless benchmark runs. The
 * harness comes from a source checkout or from an npm installation; both give
 * a launcher and the built entries of the plugins an overlay loads by path.
 * @module
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findSessionDirectory, readSessionEvents } from './session-log.ts'
import type { LogEvent } from './session-log.ts'

/** Root directory of this package. */
export const PACKAGE_ROOT: string = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Where a benchmark finds the launcher and the plugin entries. */
export type LauncherMode = 'npm' | 'source'

/** Options of one CLI invocation. */
export interface RunOptions {
  /** Working directory of the invocation. */
  readonly cwd?: string
  /** Environment variables added to the current ones. */
  readonly env?: Readonly<Record<string, string>>
}

/** One installed harness the benchmarks can launch. */
export interface Harness {
  readonly mode: LauncherMode
  /** Directory that identifies the installation in a report. */
  readonly root: string
  /** The launcher: its executable and the arguments that precede those of one invocation. */
  readonly command: readonly string[]
  /** Directory the launcher must start in; undefined when it starts in any directory. */
  readonly directory: string | undefined
  /**
   * Run one dsh CLI invocation.
   * @param args - arguments after `dsh`.
   * @param options - working directory and added environment.
   * @returns the standard output.
   * @throws Error quoting the standard error and output when the invocation exits non-zero or is stopped at the time limit.
   */
  run(args: readonly string[], options?: RunOptions): string
  /**
   * Absolute path of the built entry of one installed plugin package.
   * @param packageName - package name such as `@deepseek-ai/dsh-llm-mock`.
   * @returns the entry file, for a `--patch` row that loads a plugin by path.
   * @throws Error when the package is absent or not built.
   */
  entry(packageName: string): string
}

/** One isolated harness home below the operating system temporary directory. */
export interface BenchHome {
  /** Value of `DSH_HOME`. */
  readonly home: string
  /** Name of the shipped profile the benchmarks run. */
  readonly profile: string
  /**
   * Write one overlay document.
   * @param name - file name under the home's `patches` directory.
   * @param document - overlay text.
   * @returns the absolute path of the file.
   */
  overlay(name: string, document: string): string
  /** Remove the home and everything below it. */
  cleanup(): void
}

/** One prompt sent to a profile. */
export interface PromptInput {
  /** Text of the prompt. */
  readonly text: string
  /** Overlay files applied after the profile layer. */
  readonly patches: readonly string[]
  /** Session to continue; omit to start a new one. */
  readonly sessionId?: string
}

/** What one prompt left behind. */
export interface PromptResult {
  /** Session the prompt ran in. */
  readonly sessionId: string
  /** Every event the session had committed when the invocation returned. */
  readonly events: readonly LogEvent[]
}

/** The overlay files the benchmark cases compose from. */
export interface Overlays {
  /** Routes the default model to the keyless mock adapter. */
  readonly mock: string
  /** Turns on the plugin's own clock. */
  readonly clock: string
  /** Mounts the first-party time context beside the plugin. */
  readonly firstParty: string
  /** Turns off the plugin's tools and guidance and leaves the notices. */
  readonly noticesOnly: string
}

function byPath(harness: Harness, packageName: string): string {
  return `'${harness.entry(packageName).replace(/\\/g, '/')}'`
}

/**
 * Write the overlay that routes the default model to the keyless mock adapter.
 * @param harness - supplies the built entry of the mock adapter.
 * @param home - receives the file.
 * @returns the overlay path.
 */
export function mockOverlay(harness: Harness, home: BenchHome): string {
  return home.overlay('mock.yml', [
    '- insert:',
    '    - id: llm-mock',
    `      name: ${byPath(harness, '@deepseek-ai/dsh-llm-mock')}`,
    '- id: agent-default-model',
    '  config:',
    '    provider: mock',
    '    model: mock',
  ].join('\n'))
}

/**
 * Write the overlay that turns on the plugin's own clock.
 * @param home - receives the file.
 * @returns the overlay path.
 */
export function clockOverlay(home: BenchHome): string {
  return home.overlay('clock.yml', '- id: time-awareness\n  config:\n    clock: true')
}

/**
 * Write the overlay that mounts the first-party time context beside the plugin.
 * @param harness - supplies the built entry of the first-party clock.
 * @param home - receives the file.
 * @returns the overlay path.
 */
export function firstPartyOverlay(harness: Harness, home: BenchHome): string {
  return home.overlay('first-party.yml', ['- insert:', '    - id: time-context', `      name: ${byPath(harness, '@deepseek-ai/dsh-time-context')}`].join('\n'))
}

/**
 * Write the overlay that turns off the plugin's tools and guidance.
 * @param home - receives the file.
 * @returns the overlay path.
 */
export function noticesOnlyOverlay(home: BenchHome): string {
  return home.overlay('notices-only.yml', '- id: time-awareness\n  config:\n    tools: false\n    guidance: false')
}

/**
 * Write every overlay the benchmark cases compose from.
 * @param harness - supplies the built entries two overlays load by path.
 * @param home - receives the files.
 * @returns the overlay paths.
 */
export function writeOverlays(harness: Harness, home: BenchHome): Overlays {
  return {
    mock: mockOverlay(harness, home),
    clock: clockOverlay(home),
    firstParty: firstPartyOverlay(harness, home),
    noticesOnly: noticesOnlyOverlay(home),
  }
}

/** The packed artifact of this package and the way to remove it. */
export interface PackedPlugin {
  /** Absolute path of the tarball. */
  readonly file: string
  /** Remove the tarball and its directory. */
  cleanup(): void
}

/** An error from `execFileSync` carries the output its child produced. */
interface CommandError {
  readonly stdout?: unknown
  readonly stderr?: unknown
  readonly killed?: unknown
}

function isCommandError(error: unknown): error is CommandError {
  return typeof error === 'object' && error !== null
}

function captured(error: unknown, key: 'stdout' | 'stderr'): string {
  return isCommandError(error) ? String(error[key] ?? '') : ''
}

/** `execFileSync` sets `killed` when it ended the child at the `timeout`. */
function timedOut(error: unknown): boolean {
  return isCommandError(error) && error.killed === true
}

function launch(command: readonly string[], args: readonly string[], options?: RunOptions): string {
  const executable = command[0]
  if (executable === undefined) throw new Error('empty command')
  try {
    return execFileSync(executable, [...command.slice(1), ...args], {
      cwd: options?.cwd,
      env: { ...process.env, ...options?.env },
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 300_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const outcome = timedOut(error) ? `did not finish within 300 s and was stopped` : 'exited non-zero'
    throw new Error(`dsh ${args.join(' ')} ${outcome}\n${captured(error, 'stderr')}\n${captured(error, 'stdout')}`)
  }
}

/**
 * The entry of the pnpm that started this process, for running pnpm without a
 * shell.
 * @returns the path of pnpm's script.
 * @throws Error when this process was not started through pnpm.
 */
export function pnpmEntry(): string {
  const entry = process.env.npm_execpath
  if (entry === undefined || !/^pnpm\.(cjs|mjs|js)$/.test(basename(entry))) {
    throw new Error('start the benchmark with pnpm, for example `pnpm run bench:harness`')
  }
  return entry
}

function packageEntry(directory: string, packageName: string): string {
  const manifest = join(directory, 'package.json')
  if (!existsSync(manifest)) throw new Error(`${packageName} is not installed; expected ${manifest}`)
  const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { main?: string }
  const file = join(directory, parsed.main ?? 'lib/index.js')
  if (!existsSync(file)) throw new Error(`${packageName} is not built; ${file} is missing`)
  return file
}

function findWorkspacePackage(source: string, packageName: string): string {
  const groups = join(source, 'packages')
  for (const group of readdirSync(groups, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    const groupDirectory = join(groups, group.name)
    for (const item of readdirSync(groupDirectory, { withFileTypes: true })) {
      if (!item.isDirectory()) continue
      const manifest = join(groupDirectory, item.name, 'package.json')
      if (!existsSync(manifest)) continue
      const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }
      if (parsed.name === packageName) return dirname(manifest)
    }
  }
  throw new Error(`${packageName} is not a package of the checkout ${source}`)
}

function nearestNodeModules(directory: string): string | undefined {
  let current = directory
  while (true) {
    if (basename(current) === 'node_modules') return current
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** The options with `directory` as the working directory when the caller named none. */
function inDirectory(options: RunOptions | undefined, directory: string | undefined): RunOptions | undefined {
  return options?.cwd === undefined && directory !== undefined ? { ...options, cwd: directory } : options
}

function sourceHarness(source: string): Harness {
  const command = [process.execPath, pnpmEntry(), '--dir', source, 'dsh']
  return {
    mode: 'source',
    root: source,
    command,
    // The source launch resolves workspace imports through the checkout's tsconfig, so it starts nowhere else.
    directory: source,
    run: (args, options) => launch(command, args, inDirectory(options, source)),
    entry: packageName => packageEntry(findWorkspacePackage(source, packageName), packageName),
  }
}

function npmHarness(bin: string): Harness {
  const nodeModules = nearestNodeModules(dirname(bin))
  if (nodeModules === undefined) throw new Error(`DSH_BIN ${bin} is not inside a node_modules directory`)
  return {
    mode: 'npm',
    root: nodeModules,
    command: [process.execPath, bin],
    directory: undefined,
    run: (args, options) => launch([process.execPath, bin], args, options),
    entry: packageName => packageEntry(join(nodeModules, ...packageName.split('/')), packageName),
  }
}

/**
 * Resolve the harness the benchmarks launch. `DSH_BIN` names the `lib/bin.js`
 * of an npm-installed `@deepseek-ai/dsh`; otherwise `DSH_SOURCE`, or
 * `../deepseek-harness` beside this package, names a built source checkout.
 * @returns the harness.
 * @throws Error when neither installation is available.
 */
export function resolveHarness(): Harness {
  const bin = process.env.DSH_BIN
  if (bin !== undefined && bin !== '') return npmHarness(resolve(bin))
  const source = resolve(process.env.DSH_SOURCE ?? join(PACKAGE_ROOT, '..', 'deepseek-harness'))
  if (!existsSync(join(source, 'apps', 'cli', 'src', 'bin.ts'))) {
    throw new Error('no harness found: set DSH_BIN to an installed @deepseek-ai/dsh bin.js, or DSH_SOURCE to a built deepseek-harness checkout')
  }
  return sourceHarness(source)
}

/**
 * Create an empty isolated home.
 * @returns the home.
 */
export function createHome(): BenchHome {
  const home = mkdtempSync(join(tmpdir(), 'dsh-time-awareness-'))
  return {
    home,
    profile: 'headless',
    overlay(name, document) {
      const patches = join(home, 'patches')
      mkdirSync(patches, { recursive: true })
      const file = join(patches, name)
      writeFileSync(file, document.endsWith('\n') ? document : `${document}\n`)
      return file
    },
    cleanup() {
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/**
 * Add this package to the home's profile.
 * @param harness - the harness that owns the home.
 * @param home - an isolated home; a fresh one gets its shipped profile initialized.
 * @param spec - a tarball path or a checkout directory.
 */
export function installPlugin(harness: Harness, home: BenchHome, spec: string): void {
  harness.run(['plugin', '--profile', home.profile, 'add', spec], { env: { DSH_HOME: home.home } })
}

/**
 * Pack this package the way it is published.
 * @returns the tarball.
 */
export function packPlugin(): PackedPlugin {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-time-awareness-pack-'))
  const cleanup = (): void => rmSync(directory, { recursive: true, force: true })
  try {
    execFileSync(process.execPath, [pnpmEntry(), 'pack', '--pack-destination', directory], {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    cleanup()
    throw new Error(`pnpm pack failed\n${captured(error, 'stderr')}\n${captured(error, 'stdout')}`)
  }
  const packed = readdirSync(directory).find(name => name.endsWith('.tgz'))
  if (packed === undefined) {
    cleanup()
    throw new Error('pnpm pack wrote no tarball')
  }
  return { file: join(directory, packed), cleanup }
}

function sessionIdOf(stdout: string): string | undefined {
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    const value = JSON.parse(line) as { type?: string; sessionId?: string }
    if (value.type === 'session' && typeof value.sessionId === 'string') return value.sessionId
  }
  return undefined
}

/**
 * Send one prompt and read the session it ran in.
 * @param harness - the harness to launch.
 * @param home - the isolated home whose profile answers.
 * @param input - the prompt, its overlays, and the session to continue.
 * @returns the session id and every committed event.
 * @throws Error when the CLI prints no session id or the home holds no log for it.
 */
export function sendPrompt(harness: Harness, home: BenchHome, input: PromptInput): PromptResult {
  const args = ['--profile', home.profile, ...input.patches.flatMap(patch => ['--patch', patch]), '--json']
  if (input.sessionId !== undefined) args.push('--session-id', input.sessionId)
  args.push(input.text)
  const stdout = harness.run(args, { env: { DSH_HOME: home.home } })
  const sessionId = sessionIdOf(stdout) ?? input.sessionId
  if (sessionId === undefined) throw new Error(`dsh printed no session id for: ${input.text}`)
  const directory = findSessionDirectory(home.home, sessionId)
  if (directory === undefined) throw new Error(`no session log for ${sessionId} under ${home.home}`)
  return { sessionId, events: readSessionEvents(directory) }
}
