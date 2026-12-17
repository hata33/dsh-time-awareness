import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { resolveConfig } from '../src/config.ts'
import { DEFAULT_GUIDANCE_TEXT, GUIDANCE_SECTION_NAME, GUIDANCE_SECTION_ORDER, installGuidance, renderGuidance } from '../src/guidance.ts'

/**
 * Capture section registrations; the single cast supplies only the
 * `systemPrompt.section` seam `installGuidance` touches.
 * @param dispose - the disposer the registrar hands back for every section.
 */
function guidanceContext(dispose: () => void = () => {}): { ctx: Context; sections: PromptSection[] } {
  const sections: PromptSection[] = []
  const ctx = {
    systemPrompt: {
      section: (section: PromptSection): (() => void) => {
        sections.push(section)
        return dispose
      },
    },
  } as Context
  return { ctx, sections }
}

const BASE = { timeZone: 'Asia/Shanghai', clock: true }
const TOOL_SENTENCE = 'For date arithmetic, use the time_now, time_shift, and time_diff tools.'
const COMPACTION_SENTENCE = 'When a request asks you to condense this conversation into a checkpoint summary'

test('installGuidance registers exactly one section under the guidance name and order', () => {
  const { ctx, sections } = guidanceContext()
  const dispose = installGuidance(ctx, resolveConfig(BASE))
  assert.equal(typeof dispose, 'function')
  assert.equal(sections.length, 1)
  assert.equal(sections[0]?.name, GUIDANCE_SECTION_NAME)
  assert.equal(sections[0]?.order, GUIDANCE_SECTION_ORDER)
})

test('installGuidance returns the disposer the registrar handed it', () => {
  const registrarDisposer = (): void => {}
  const { ctx } = guidanceContext(registrarDisposer)
  assert.equal(installGuidance(ctx, resolveConfig(BASE)), registrarDisposer)
})

test('the configured guidance text replaces the built-in paragraph', () => {
  const settings = resolveConfig({ ...BASE, guidanceText: '  Custom guidance.  ' })
  const [paragraph, toolSentence, compactionSentence] = renderGuidance(settings).split('\n\n')
  assert.equal(paragraph, 'Custom guidance.')
  assert.equal(toolSentence, TOOL_SENTENCE)
  assert.ok(compactionSentence?.startsWith(COMPACTION_SENTENCE))
})

test('without guidanceText the built-in paragraph is used and the sentences follow it', () => {
  const rendered = renderGuidance(resolveConfig(BASE))
  assert.ok(rendered.startsWith(DEFAULT_GUIDANCE_TEXT))
  assert.ok(rendered.includes(TOOL_SENTENCE))
  assert.ok(rendered.includes(COMPACTION_SENTENCE))
})

test('the compaction sentence appears only while compactionAxis is on', () => {
  assert.ok(renderGuidance(resolveConfig(BASE)).includes(COMPACTION_SENTENCE))
  const without = renderGuidance(resolveConfig({ ...BASE, compactionAxis: false }))
  assert.equal(without, `${DEFAULT_GUIDANCE_TEXT}\n\n${TOOL_SENTENCE}`)
  const custom = renderGuidance(resolveConfig({ ...BASE, guidanceText: 'Custom.', compactionAxis: false }))
  assert.equal(custom, `Custom.\n\n${TOOL_SENTENCE}`)
  // With no tools and no compaction sentence, the section is exactly the paragraph.
  const bare = renderGuidance(resolveConfig({ ...BASE, tools: false, compactionAxis: false }))
  assert.equal(bare, DEFAULT_GUIDANCE_TEXT)
})

test('the section is registered with interpolation disabled', () => {
  const { ctx, sections } = guidanceContext()
  installGuidance(ctx, resolveConfig(BASE))
  assert.equal(sections[0]?.interpolate, false)
})

test('tool names appear only while the time tools are registered', () => {
  const withTools = renderGuidance(resolveConfig(BASE))
  assert.ok(withTools.includes('time_now'))
  assert.ok(withTools.includes('time_shift'))
  assert.ok(withTools.includes('time_diff'))
  const withoutTools = renderGuidance(resolveConfig({ ...BASE, tools: false }))
  assert.ok(withoutTools.startsWith(DEFAULT_GUIDANCE_TEXT))
  assert.ok(withoutTools.includes(COMPACTION_SENTENCE))
  assert.ok(!withoutTools.includes('time_now'))
  const override = renderGuidance(resolveConfig({ ...BASE, tools: false, guidanceText: 'Custom guidance.' }))
  const overrideParts = override.split('\n\n')
  assert.equal(overrideParts[0], 'Custom guidance.')
  assert.ok(overrideParts.at(-1)?.startsWith(COMPACTION_SENTENCE))
})

test('the built-in guidance stays one paragraph within the word budget', () => {
  assert.ok(!DEFAULT_GUIDANCE_TEXT.includes('\n'))
  const words = DEFAULT_GUIDANCE_TEXT.split(/\s+/).filter(word => word.length > 0)
  assert.ok(words.length >= 90 && words.length <= 120, `built-in guidance has ${words.length} words`)
})
