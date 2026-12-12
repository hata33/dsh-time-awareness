import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedSettings } from './config.ts'
import type { TimeState } from './state.ts'

/**
 * Append a send-time notice to each admitted step that carries a user message.
 * @param ctx - plugin context; disposal removes the listener.
 * @param settings - resolved plugin settings.
 * @param state - the session state projection.
 */
export function installSendTimeNotices(_ctx: Context, _settings: ResolvedSettings, _state: TimeState): void {}
