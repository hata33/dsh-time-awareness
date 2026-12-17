# dsh-time-awareness

English | [中文](README.zh.md)

Time awareness for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): time-math tools, exact send-time notices for the user's messages, and guidance on using time. It complements the built-in `@deepseek-ai/dsh-time-context` clock and does not replace it.

## Why

A conversation reaches the model as messages without timestamps, so a reply that follows after three seconds and one that follows after two weeks look the same. DeepSeek Harness mounts `@deepseek-ai/dsh-time-context` in its `standard`, `cordis`, and `ptc` Web presets and in `sdk-app`. That plugin samples the clock while a step is prepared and reports the time elapsed since the preceding model-visible message, at most once every ten minutes by default. This bundle adds what stays out of its reach:

| Need | Built-in time context | This bundle |
|---|---|---|
| Current time | A reading at eligible steps | An optional reading for a composition that mounts none |
| When the user's message was sent | Sampled when the step is prepared | The exact inbox insertion time, also for a message that queued while the agent was busy |
| Interval between the user's messages | Since the preceding model-visible message, once per ten minutes | Since the user's previous message, for every message |
| Relative-time arithmetic ("next Wednesday", "in three weeks") | None | `time_now`, `time_shift`, `time_diff` |
| How to act on time | Zone interpretation only | One guidance section |

## What the model sees

A send-time notice directly follows each of the user's messages. These two come from one real session whose second message arrived the next day:

```text
<system-reminder>
The user's message was sent at 2026-12-12 23:32:45 +08:00. It is the first message in this session.
</system-reminder>

<system-reminder>
The user's message was sent at 2026-12-13 12:05:37 +08:00, 12h 32m 51s after their previous message.
</system-reminder>
```

The tools answer on the configured zone. Days, weeks, and months move the wall clock, so 09:00 stays 09:00 across a daylight-saving change; hours and minutes are exact elapsed time:

```text
time_now    2026-12-12 Saturday 09:32:04 +08:00 (Asia/Shanghai)
time_shift  2026-03-07 09:00:00 +1 days -> 2026-03-08 Sunday 09:00:00 -04:00 (America/New_York)
time_shift  2026-03-07 09:00:00 +24 hours -> 2026-03-08 Sunday 10:00:00 -04:00 (America/New_York)
time_diff   2026-12-12 09:00:00 -> 2026-12-14 12:30:00: 2d 3h 30m 0s later (51.5 hours, 2.15 days)
```

In the Web client a notice is not a chat bubble, and the text of the user's own message is never modified. Expand the turn's status line and then `Injected context` (`已注入上下文` in the Chinese UI): the notice is the `Context injection` row labelled `time-awareness` with the summary `Sent 12:05:37, 12h 32m 51s after the previous message`, and the row expands to its full text.

When the harness compacts a long session, the summarizer replays the conversation's system prompt — the guidance section included. Its last sentence (`compactionAxis`, default on) tells the summarizer to carry the timeline forward, so the checkpoint keeps when the user's messages were sent and the intervals between them.

## Install

Requires DeepSeek Harness `>=0.2.3-alpha.4 <0.3.0` and Node.js 24 or later. The package is not on npm yet, so install a checkout or a tarball:

```sh
git clone https://github.com/hata33/dsh-time-awareness.git
cd dsh-time-awareness
pnpm install
pnpm pack
dsh plugin --profile <name> add ./dsh-time-awareness-0.1.0.tgz
```

To keep editing the source, link the checkout instead: `dsh plugin --profile <name> add /path/to/dsh-time-awareness`. Run `pnpm run build` after each change; the profile loads `lib/index.js`.

Or install straight from this repository:

```sh
dsh plugin --profile <name> add github:hata33/dsh-time-awareness
```

A git-hosted plugin builds on install through its `prepare` script, which pnpm blocks until the package is allowlisted. Add this under `allowBuilds:` in the profile's `pnpm-workspace.yaml`, then run the command again:

```yaml
allowBuilds:
  "dsh-time-awareness@git+ssh://git@github.com/hata33/dsh-time-awareness.git": true
```

Installation adds the bundle layer with one row, `time-awareness`, and refuses a DSH outside `engines.dsh`. Confirm with `dsh --profile <name> --dump-config`, which lists a `# == dsh-time-awareness` layer.

## Configure

Set fields under the row's `config`. A profile patch replaces the whole `config` value, so restate every field you need.

| Field | Default | Meaning |
|---|---|---|
| `timeZone` | Node process zone | IANA zone for every time this plugin renders, for example `Asia/Shanghai`. The spelling you give is the spelling rendered. |
| `annotate` | `true` | Append a send-time notice for each of the user's messages. |
| `minGapMs` | `0` | Append that notice only when at least this many milliseconds passed since the user's previous message. A first message is always annotated. |
| `tools` | `true` | Register `time_now`, `time_shift`, and `time_diff`. |
| `guidance` | `true` | Register the system-prompt guidance section. |
| `guidanceText` | Built-in text | Replacement text for the guidance section. |
| `compactionAxis` | `true` | Append one sentence to the guidance section telling a compaction summary to carry the conversation's timeline forward — when the user's messages were sent and the intervals between them. The compactor replays the system prompt, so this is how the instruction reaches it. |
| `clock` | `false` | Append a clock reading. Turn it on only where no other clock context is mounted. |
| `clockRefreshMs` | `600000` | Minimum milliseconds between two clock readings in one session. `0` adds one to every eligible step. |

```yaml
- id: time-awareness
  config:
    timeZone: Asia/Shanghai
    minGapMs: 60000
```

## How it works

**Send-time notices.** When a message enters an agent's inbox, the harness commits an `agent/inbox/spliced` Session event whose time is the insertion time. A host-only session projection folds those events into the latest user insertion times, so a resumed session rebuilds the state from its log. A prepended `agent/pre-step` listener then places one notice directly after each user message in the admitted step, so the model reads each notice with the message it describes. The harness re-queues a message under the same id when an interrupted turn returns it or the user steers it; such a splice leaves the time of the first insertion unchanged.

Each notice is a durable user-role message with the source kind `time-awareness`, so what the model sees is in the log. Content is only appended, which keeps the reusable part of the KV cache intact. A notice states only what the recorded history supports. The oldest retained record after older ones were dropped makes no first-message claim. A message with no retained record is reported as sent before the oldest retained one once the window has overflowed, and as having no recorded send time otherwise.

**Tools.** The tools are registered with `defineTool` on `ctx.tools`. Parsing and zone rules come from `@deepseek-ai/dsh-util-time`; calendar arithmetic comes from the platform `Date`. Invalid input, and a result that falls inside a daylight-saving gap, fail with the harness tool-arguments error and name the field. Every rendered year keeps four digits, and a shift is refused when the wall clock of the zone would leave years 0001 through 9999.

**Guidance.** One system-prompt section at order 300 sits after the persona and before the tool guidance. It tells the model that time readings are authoritative, how to resolve relative phrases, to adapt to the hour without commenting on it, and to confirm that context is still current after a long gap. It names the tools only while they are registered.

**Clock.** The clock is off by default. Where it is on, the throttle reads the time of the last committed reading from the session state, so it survives a restart, and a step whose decision carries no messages gets no reading.

**Beside the built-in time context.** Both plugins append to the same step without conflict. The built-in reading measures from the preceding model-visible message; the notice measures from the user's previous message. Leave `clock` off wherever `@deepseek-ai/dsh-time-context` is mounted, or the model receives two clocks.

## Verify without a model key

From a DeepSeek Harness source checkout, route the default model to the keyless mock adapter and send two prompts into one session:

```yaml
# mock.patch.yml
- insert:
    - id: llm-mock
      name: '/path/to/deepseek-harness/packages/experimental/llm-mock/lib/index.js'
- id: agent-default-model
  config:
    provider: mock
    model: mock
```

```sh
pnpm dsh --profile <name> --patch /path/to/mock.patch.yml --json "first message"
pnpm dsh --profile <name> --patch /path/to/mock.patch.yml --json --session-id <id from the first run> "second message"
```

The session log under `$DSH_HOME/sessions/` then holds one `user/message` event with the source kind `time-awareness` directly after each prompt, and the first request header lists the three tools. The log is one zstd frame per append, so decode it frame by frame.

## Develop

```sh
pnpm install
pnpm run check   # typecheck, lint, test, build
dsh plugin --profile <name> add /path/to/this/checkout
```

- Verify through `dsh plugin add`. A plugin row that loads this checkout by absolute path through `--patch` is not routed to the host's copies of its peers.
- `zod` is pinned to `4.6.6`, the version the published `@deepseek-ai/dsh-*` packages of this release depend on. A second copy makes the session projection types incompatible.
- `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-tools`, and `@deepseek-ai/cordis` are declared in both `peerDependencies` and `devDependencies`, so the host's instances are the ones loaded.

## Benchmarks

Four benchmarks measure this package from outside the unit tests: a regression run through a real harness, the overhead on the event and step paths, a behavior evaluation, and a live check in real harness sessions with a real model. The first three need no model key. See [bench/README.md](bench/README.md).

## Limitations and roadmap

- Harness APIs are pre-stable. The package is built and verified against `0.2.3-alpha.4` and refuses other release lines.
- The projection retains the last 64 user insertions. A message the harness re-queues after its own record has left that window is stamped with the re-queue time.
- `clientTimeZone` is read from the message source as the Web Host records it; the published `0.2.3-alpha.4` types do not declare the field.
- Boundary with the built-in clock: this package exists for what `@deepseek-ai/dsh-time-context` does not cover — the send time of the user's messages, and time in profiles that mount no clock. If a future harness release states the send time in its own reading or mounts the clock in the remaining shipped profiles, this package narrows accordingly: the overlapping listeners and config fields are retired in the release that tracks such a change, and the tools and the guidance remain only while they still add to what the model computes by itself.
- Planned: npm publication.
