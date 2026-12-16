/**
 * The prompt arm of the live check: a system-prompt sentence as the only time
 * help. It is the strongest strategy a prompt alone can run — instruct the
 * model to read the clock with the shell — and it is what the plugin has to
 * beat to justify its existence. A plain module, so no build step: the
 * overlay loads this file by path.
 */

const name = 'time-prompt-arm'

const inject = ['systemPrompt']

const TEXT = 'When a question depends on the current time or on how long ago a previous message was sent, run a shell command first to read the clock (for example pwsh with Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"), and answer from its output. Never answer such a question from memory, from a timestamp stated earlier in the conversation, or by guessing.'

/**
 * Register the instruction for this plugin's lifetime.
 * @param ctx - plugin context providing `systemPrompt`.
 * @returns the section disposer.
 */
function apply(ctx) {
  return ctx.systemPrompt.section({
    name: 'time-prompt-arm:guidance',
    order: 300,
    text: TEXT,
    interpolate: false,
  })
}

export { name, inject, apply }
