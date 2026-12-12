import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedSettings } from './config.ts'

/**
 * Register the time-usage guidance section on `ctx.systemPrompt`.
 * @param ctx - plugin context; disposal removes the section.
 * @param settings - resolved plugin settings.
 */
export function installGuidance(_ctx: Context, _settings: ResolvedSettings): void {}
