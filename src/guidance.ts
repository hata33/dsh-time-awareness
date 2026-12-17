/**
 * The system-prompt section that teaches the model how to use the time facts
 * this plugin and the first-party clock supply: authoritative readings,
 * zone-aware resolution of relative phrases, and stale-context care.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ResolvedSettings } from './config.ts'

/** Literal name of the guidance section. */
export type GuidanceSectionName = 'time-awareness:guidance'

/** `PromptSection.name` of the guidance section; stable across reloads, resumes, and forks. */
export const GUIDANCE_SECTION_NAME: GuidanceSectionName = 'time-awareness:guidance'

/**
 * Placement after the deployment persona prefix (order 0) and the workspace
 * instructions (order 100) and before `PLAN_POLICY` (500); 300 is absent from
 * the centrally allocated `SECTION_ORDERS`, so it cannot collide with a
 * reserved position.
 */
export const GUIDANCE_SECTION_ORDER = 300 as const

/**
 * Built-in guidance for a composition that registers no time tools: readings
 * are authoritative, relative phrases resolve in the user's zone, off-hours
 * messages adapt tone, and a long gap calls for a staleness check.
 */
export const DEFAULT_GUIDANCE_TEXT: string = 'Timestamps and elapsed-time readings in this conversation are authoritative; never guess the current time or an interval. Resolve relative phrases such as "today" or "in an hour" against the current time in the user\'s time zone, and ask when reported zones are mixed or unavailable. Let the hour and weekday inform tone and assumptions: a late-night or off-hours message is often a quick check rather than an urgent request, so adapt, and do not comment on the time unless asked. After a long gap, assume context may be stale: briefly restate where things stood and confirm the request, files, or findings still apply before acting. Treat time as a weak signal; ask when timing would change what you do.'

/** One sentence naming the time tools; appended only while the tools are registered. */
const TOOL_SENTENCE: string = 'For date arithmetic, use the time_now, time_shift, and time_diff tools.'

/**
 * One sentence addressed to a compaction summary; appended only while
 * `compactionAxis` is on. The summarizer replays the conversation's system
 * prompt verbatim, so this is the one seam a plugin has to instruct it.
 */
const COMPACTION_SENTENCE: string = 'When a request asks you to condense this conversation into a checkpoint summary, carry its timeline forward: preserve when the user\'s messages were sent and the intervals between them, from the send-time notices in the conversation.'

/**
 * Render the guidance section text.
 * @param settings - the settings every module reads; `guidanceText` replaces the built-in paragraph, and `tools` and `compactionAxis` control the appended sentences.
 * @returns the full section text; tool names appear only when `settings.tools` is true, and the compaction instruction only when `settings.compactionAxis` is true.
 */
export function renderGuidance(settings: ResolvedSettings): string {
  const parts: string[] = [settings.guidanceText ?? DEFAULT_GUIDANCE_TEXT]
  if (settings.tools) parts.push(TOOL_SENTENCE)
  if (settings.compactionAxis) parts.push(COMPACTION_SENTENCE)
  return parts.join('\n\n')
}

/**
 * Register the guidance section for the lifetime of `ctx`. The text is static:
 * it changes only when a profile reloads the plugin with new settings.
 * `interpolate: false` keeps operator text literal, so `{{...}}`-looking
 * groups in it never fail prompt assembly.
 * @param ctx - plugin context; disposal retires the section.
 * @param settings - the settings every module reads.
 * @returns the section disposer.
 */
export function installGuidance(ctx: Context, settings: ResolvedSettings): () => void {
  return ctx.systemPrompt.section({
    name: GUIDANCE_SECTION_NAME,
    order: GUIDANCE_SECTION_ORDER,
    text: renderGuidance(settings),
    interpolate: false,
  })
}
