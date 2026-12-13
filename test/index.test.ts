import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { TimeAwarenessState } from '../src/state.ts'
import { apply } from '../src/index.ts'
import type { Config } from '../src/config.ts'

type Contribution = 'section' | 'tool' | 'listener' | 'projection'

interface Registration {
  readonly contribution: Contribution
  readonly name: string
}

/**
 * The host members `apply` calls, each recording what it registers. The
 * Cordis `Context` is a merge-augmented interface that only a running app
 * builds, so the recording host is asserted to be one; every member the plugin
 * touches is implemented here and nothing else is reached.
 */
function recordingHost(): { ctx: Context; registered: Registration[] } {
  const registered: Registration[] = []
  const state: TimeAwarenessState = { userInserts: [], userInsertsTruncated: false, lastClockTime: null }
  const host = {
    fiber: { assertActive(): void {} },
    systemPrompt: {
      section(definition: { name: string }): () => void {
        registered.push({ contribution: 'section', name: definition.name })
        return () => {}
      },
    },
    tools: {
      register(tool: { name: string }): () => void {
        registered.push({ contribution: 'tool', name: tool.name })
        return () => {}
      },
    },
    sessionProjections: {
      register(definition: { key: string }): Promise<{ stateOf: () => TimeAwarenessState }> {
        registered.push({ contribution: 'projection', name: definition.key })
        return Promise.resolve({ stateOf: () => state })
      },
    },
    on(event: string, _listener: unknown): () => boolean {
      registered.push({ contribution: 'listener', name: event })
      return () => true
    },
  }
  return { ctx: host as unknown as Context, registered }
}

function named(registered: readonly Registration[], contribution: Contribution): string[] {
  return registered.filter(entry => entry.contribution === contribution).map(entry => entry.name)
}

async function contributions(config: Config): Promise<Record<Contribution, string[]>> {
  const { ctx, registered } = recordingHost()
  await apply(ctx, config)
  return {
    section: named(registered, 'section'),
    tool: named(registered, 'tool'),
    listener: named(registered, 'listener'),
    projection: named(registered, 'projection'),
  }
}

test('the default configuration registers the guidance, the three tools, one listener, and one projection', async () => {
  assert.deepEqual(await contributions({}), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: ['agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('turning a feature off registers nothing for it', async () => {
  assert.deepEqual(await contributions({ tools: false, guidance: false }), {
    section: [],
    tool: [],
    listener: ['agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('the clock adds a second listener on the same projection', async () => {
  assert.deepEqual(await contributions({ clock: true }), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: ['agent/pre-step', 'agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('a composition using neither state reader registers no projection and no listener', async () => {
  assert.deepEqual(await contributions({ annotate: false }), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: [],
    projection: [],
  })
})

test('the clock alone still registers the projection', async () => {
  assert.deepEqual(await contributions({ annotate: false, clock: true }), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: ['agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('an invalid configuration registers nothing', async () => {
  const { ctx, registered } = recordingHost()
  await assert.rejects(apply(ctx, { timeZone: 'Mars/Olympus' }), TypeError)
  assert.deepEqual(registered, [])
})
