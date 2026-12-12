import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedSettings } from './config.ts'

/**
 * Register the time-math tools on `ctx.tools`.
 * @param ctx - plugin context; disposal removes the tools.
 * @param settings - resolved plugin settings.
 */
export function installTimeTools(_ctx: Context, _settings: ResolvedSettings): void {}
