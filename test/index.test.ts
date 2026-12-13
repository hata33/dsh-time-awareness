import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { apply } from '../src/index.ts'
import type { Config } from '../src/config.ts'
import { reduceTimeState, TIME_STATE_KEY } from '../src/state.ts'
import type { TimeAwarenessState } from '../src/state.ts'

type Contribution = 'section' | 'tool' | 'listener' | 'projection'

/** One thing `apply` registers. */
type Registration =
  | { readonly contribution: 'section' | 'tool' | 'projection'; readonly name: string }
  | { readonly contribution: 'listener'; readonly name: string; readonly prepend: boolean }

/** The projection definition as `apply` passes it; the host type is overload-wide, so the test names the members it reads. */
interface ProjectionDefinition {
  readonly key: string
  readonly stateVersion: number
  readonly stateSchema: { parse(value: unknown): unknown; safeParse(value: unknown): { success: boolean } }
  readonly init: () => TimeAwarenessState
  readonly apply: (state: TimeAwarenessState, event: SessionEvent) => TimeAwarenessState
}

/** The projection handle as the two listeners read it. */
interface ProjectionView {
  stateOf: () => TimeAwarenessState
}

interface RecordingHost {
  readonly ctx: Context
  readonly registered: Registration[]
  /** The projection registration `apply` awaits; the test settles it. */
  readonly registration: PromiseWithResolvers<ProjectionView>
  /** The one projection definition `apply` passed, once it did. */
  projectionDefinition(): ProjectionDefinition
}

function initialState(): TimeAwarenessState {
  return { userInserts: [], userInsertsTruncated: false, lastClockTime: null }
}

/**
 * The host members `apply` calls, each recording what it registers. The
 * Cordis `Context` is a merge-augmented interface that only a running app
 * builds, so the recording host is asserted to be one; every member the plugin
 * touches is implemented here and nothing else is reached.
 */
function recordingHost(): RecordingHost {
  const registered: Registration[] = []
  const registration = Promise.withResolvers<ProjectionView>()
  let definition: ProjectionDefinition | undefined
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
      register(passed: ProjectionDefinition): Promise<ProjectionView> {
        registered.push({ contribution: 'projection', name: passed.key })
        definition = passed
        return registration.promise
      },
    },
    on(event: string, _listener: unknown, options?: { prepend?: boolean }): () => boolean {
      registered.push({ contribution: 'listener', name: event, prepend: options?.prepend === true })
      return () => true
    },
  }
  return {
    ctx: host as unknown as Context,
    registered,
    registration,
    projectionDefinition: () => {
      assert.ok(definition !== undefined, 'apply registered no projection')
      return definition
    },
  }
}

function names(registered: readonly Registration[], contribution: Contribution): string[] {
  return registered.filter(entry => entry.contribution === contribution).map(entry => entry.name)
}

/** Run `apply` with a settled projection registration and return what it registered. */
async function contributions(config: Config): Promise<RecordingHost> {
  const host = recordingHost()
  const pending = apply(host.ctx, config)
  host.registration.resolve({ stateOf: initialState })
  await pending
  return host
}

async function contributionNames(config: Config): Promise<Record<Contribution, string[]>> {
  const { registered } = await contributions(config)
  return {
    section: names(registered, 'section'),
    tool: names(registered, 'tool'),
    listener: names(registered, 'listener'),
    projection: names(registered, 'projection'),
  }
}

test('the default configuration registers the guidance, the three tools, one listener, and one projection', async () => {
  assert.deepEqual(await contributionNames({}), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: ['agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('turning a feature off registers nothing for it', async () => {
  assert.deepEqual(await contributionNames({ tools: false, guidance: false }), {
    section: [],
    tool: [],
    listener: ['agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('the clock adds a second listener on the same projection', async () => {
  assert.deepEqual(await contributionNames({ clock: true }), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: ['agent/pre-step', 'agent/pre-step'],
    projection: ['timeAwareness'],
  })
})

test('a composition using neither state reader registers no projection and no listener', async () => {
  assert.deepEqual(await contributionNames({ annotate: false }), {
    section: ['time-awareness:guidance'],
    tool: ['time_now', 'time_shift', 'time_diff'],
    listener: [],
    projection: [],
  })
})

test('the clock alone still registers the projection', async () => {
  assert.deepEqual(await contributionNames({ annotate: false, clock: true }), {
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

test('the projection is registered with its key, version, schema, initial state, and fold', async () => {
  const { projectionDefinition } = await contributions({})
  const definition = projectionDefinition()
  assert.equal(definition.key, TIME_STATE_KEY)
  assert.equal(definition.stateVersion, 2)
  const initial = definition.init()
  assert.deepEqual(definition.stateSchema.parse(initial), initial)
  assert.equal(definition.stateSchema.safeParse({ ...initial, userInserts: 'none' }).success, false)
  const message = createUserMessage({ content: [{ type: 'text', text: 'typed' }], source: { kind: 'user' } })
  const inserted: SessionEvent = {
    type: 'agent/inbox/spliced',
    seq: SessionSeq(1),
    time: 1000,
    data: { target: 'next-turn', start: 0, inserted: [message] },
  }
  assert.deepEqual(definition.apply(initial, inserted), reduceTimeState(initial, inserted))
  assert.deepEqual(definition.apply(initial, inserted).userInserts, [{ id: message.id, time: 1000 }])
  const turnStart: SessionEvent = { type: 'turn/start', seq: SessionSeq(2), time: 1001, data: { turn: 1 } }
  assert.equal(definition.apply(initial, turnStart), initial, 'an event that changes nothing returns the state itself')
})

test('every pre-step listener is prepended ahead of the other step context', async () => {
  const { registered } = await contributions({ clock: true })
  assert.deepEqual(
    registered.flatMap(entry => (entry.contribution === 'listener' ? [entry.prepend] : [])),
    [true, true],
  )
})

test('apply resolves only once the projection registration completes', async () => {
  const { ctx, registration } = recordingHost()
  let settled = false
  const pending = apply(ctx, {}).then(() => { settled = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  registration.resolve({ stateOf: initialState })
  await pending
  assert.equal(settled, true)
})

test('a failed projection registration rejects apply', async () => {
  const { ctx, registration } = recordingHost()
  const failure = new Error('the projection registry refused the key')
  const pending = apply(ctx, {})
  registration.reject(failure)
  await assert.rejects(pending, (error: unknown) => error === failure)
})
