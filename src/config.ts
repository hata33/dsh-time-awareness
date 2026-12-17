/**
 * Plugin configuration: the loader-validated schema and the one defaulting
 * step every module reads its settings from.
 */

import Schema from '@deepseek-ai/schemastery'
import { resolveZone } from './timefmt.ts'

/** Fields a profile may set on the `time-awareness` row. */
export interface Config {
  /** IANA zone for every time this plugin renders, for example `Asia/Shanghai`. Omit for the Node process zone. */
  timeZone?: string
  /** Append a send-time notice for the user's messages. Default true. */
  annotate?: boolean
  /** Append that notice only when at least this many milliseconds passed since the user's previous message. `0` annotates every message. Default 0. */
  minGapMs?: number
  /** Register the time tools. Default true. */
  tools?: boolean
  /** Register the system-prompt guidance section. Default true. */
  guidance?: boolean
  /** Replacement text for the guidance section; whitespace-only text selects the built-in guidance. */
  guidanceText?: string
  /** Append one sentence to the guidance section telling a compaction summary to carry the conversation's timeline forward. Default true. */
  compactionAxis?: boolean
  /** Append a clock reading, for a composition that mounts no other clock context such as `@deepseek-ai/dsh-time-context`. Default false. */
  clock?: boolean
  /** Minimum milliseconds between two clock readings in one session. Default 600000. */
  clockRefreshMs?: number
}

/** Schemastery validation for {@link Config}; defaults live in {@link DEFAULTS}. */
export const Config: Schema<Config> = Schema.object({
  timeZone: Schema.string(),
  annotate: Schema.boolean(),
  minGapMs: Schema.number(),
  tools: Schema.boolean(),
  guidance: Schema.boolean(),
  guidanceText: Schema.string(),
  compactionAxis: Schema.boolean(),
  clock: Schema.boolean(),
  clockRefreshMs: Schema.number(),
})

/** Default of every optional {@link Config} field. */
export const DEFAULTS = {
  annotate: true,
  minGapMs: 0,
  tools: true,
  guidance: true,
  compactionAxis: true,
  clock: false,
  clockRefreshMs: 600_000,
} as const

/** {@link Config} with every default applied and every value validated. */
export interface ResolvedSettings {
  /** IANA zone every rendering uses, spelled as configured, or the Node process zone's name. */
  readonly timeZone: string
  /** Whether send-time notices are appended. */
  readonly annotate: boolean
  /** Minimum span since the user's previous message for a notice to be appended. */
  readonly minGapMs: number
  /** Whether the time tools are registered. */
  readonly tools: boolean
  /** Whether the guidance section is registered. */
  readonly guidance: boolean
  /** Replacement text for the guidance section; undefined selects the built-in guidance. */
  readonly guidanceText?: string
  /** Whether the guidance section carries the compaction-timeline sentence. */
  readonly compactionAxis: boolean
  /** Whether clock readings are appended. */
  readonly clock: boolean
  /** Minimum span between two clock readings in one session. */
  readonly clockRefreshMs: number
}

function nonNegativeInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`time-awareness: ${field} must be a non-negative safe integer, got ${String(value)}`)
  }
  return value
}

/** The configured text without surrounding whitespace, or undefined when it is absent or empty. */
function trimmedText(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new TypeError(`time-awareness: ${field} must be a string, got ${typeof value}`)
  }
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Apply every default and validate the result.
 * @param config - the configuration the loader validated, or a partial one in tests.
 * @returns the settings every module reads.
 * @throws TypeError when a duration, the guidance text, or the zone is invalid.
 */
export function resolveConfig(config: Config): ResolvedSettings {
  const guidanceText = trimmedText(config.guidanceText, 'guidanceText')
  return {
    timeZone: resolveZone(config.timeZone === undefined ? {} : { timeZone: config.timeZone }),
    annotate: config.annotate ?? DEFAULTS.annotate,
    minGapMs: nonNegativeInteger(config.minGapMs ?? DEFAULTS.minGapMs, 'minGapMs'),
    tools: config.tools ?? DEFAULTS.tools,
    guidance: config.guidance ?? DEFAULTS.guidance,
    compactionAxis: config.compactionAxis ?? DEFAULTS.compactionAxis,
    ...(guidanceText ? { guidanceText } : {}),
    clock: config.clock ?? DEFAULTS.clock,
    clockRefreshMs: nonNegativeInteger(config.clockRefreshMs ?? DEFAULTS.clockRefreshMs, 'clockRefreshMs'),
  }
}
