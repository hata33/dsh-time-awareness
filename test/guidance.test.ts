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
  assert.equal(renderGuidance(settings), `Custom guidance.\n\n${TOOL_SENTENCE}`)
})

test('without guidanceText the built-in paragraph is used', () => {
  assert.ok(renderGuidance(resolveConfig(BASE)).startsWith(DEFAULT_GUIDANCE_TEXT))
  assert.ok(renderGuidance(resolveConfig(BASE)).endsWith(TOOL_SENTENCE))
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
  assert.equal(withoutTools, DEFAULT_GUIDANCE_TEXT)
  const override = renderGuidance(resolveConfig({ ...BASE, tools: false, guidanceText: 'Custom guidance.' }))
  assert.equal(override, 'Custom guidance.')
})

test('the built-in guidance stays one paragraph within the word budget', () => {
  assert.ok(!DEFAULT_GUIDANCE_TEXT.includes('\n'))
  const words = DEFAULT_GUIDANCE_TEXT.split(/\s+/).filter(word => word.length > 0)
  assert.ok(words.length >= 90 && words.length <= 120, `built-in guidance has ${words.length} words`)
})
