/**
 * The prompt arm of the live check, declared so TypeScript tests can import
 * the plain-JS module.
 */

/** The plugin's registration name. */
export const name: 'time-prompt-arm'
/** Services the plugin injects. */
export const inject: string[]
/**
 * Register the system-prompt section of the prompt arm.
 * @param ctx - a context providing `systemPrompt`.
 * @returns the section disposer.
 */
export function apply(ctx: { systemPrompt: { section(section: { name: string; order: number; text: string; interpolate: false }): () => void } }): () => void
