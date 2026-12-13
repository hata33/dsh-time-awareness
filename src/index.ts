/**
 * Time awareness for DeepSeek Harness, complementing the first-party
 * `@deepseek-ai/dsh-time-context` clock: time-math tools, a send-time notice
 * for each user message, guidance on using time, and an optional clock for a
 * composition that mounts no other one.
 * @module dsh-time-awareness
 */

import type { Context } from '@deepseek-ai/cordis'
import { installSendTimeNotices } from './annotate.ts'
import { installClockReadings } from './clock.ts'
import { Config, resolveConfig } from './config.ts'
import { installGuidance } from './guidance.ts'
import { registerTimeState } from './state.ts'
import { installTimeTools } from './tools.ts'

export { Config, DEFAULTS, resolveConfig, type ResolvedSettings } from './config.ts'

/** `MessageSource.kind` of every message this plugin appends; the export also publishes the `MessageSourceMap` augmentation. */
export { SOURCE_KIND } from './source.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'time-awareness'

/** Services this plugin registers against; every base-backed profile mounts them. */
export const inject: string[] = ['agents', 'sessionProjections', 'systemPrompt', 'tools']

/**
 * Register the enabled contributions on `ctx`.
 * @param ctx - plugin context; every registration is disposed with it.
 * @param config - validated plugin configuration; defaults are applied here.
 * @throws TypeError when a configuration value is invalid.
 * @throws when the session state projection cannot register, which leaves no listener active.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const settings = resolveConfig(config)
  if (settings.guidance) installGuidance(ctx, settings)
  if (settings.tools) installTimeTools(ctx, settings)
  // Only the two listeners read session state; a composition using neither registers no projection.
  if (settings.annotate || settings.clock) {
    const state = registerTimeState(ctx)
    if (settings.annotate) installSendTimeNotices(ctx, settings, state)
    if (settings.clock) installClockReadings(ctx, settings, state)
    await state
  }
}
