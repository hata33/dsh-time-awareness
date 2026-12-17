# Benchmarks

Four benchmarks measure this package where the unit tests cannot: in a real harness session, on the hot paths, and against a model. Three need no model key. Each prints its measurements, then its verdicts, and exits with status 1 when a check fails or a plugin answer is scored wrong.

| Command | Measures | Needs |
| --- | --- | --- |
| `pnpm run bench:harness` | What the plugin did in real sessions, read from the committed session logs | A harness |
| `pnpm run bench:overhead` | Time per operation on the plugin's paths, and what the plugin adds to the model's input | Nothing for the timings; a harness for the input sizes |
| `pnpm run bench:behavior` | Whether a model answers questions that depend on the time, with and without the plugin, in conversations the evaluation composes | Nothing without a model key; an OpenAI-compatible endpoint with one |
| `pnpm run bench:live --profile <name> --patch <model.yml>` | Whether a real model answers those questions in real harness sessions | A profile that reaches a model; it spends model quota |

## Harness

`bench:harness` and the input sizes of `bench:overhead` run the real `dsh` CLI with the keyless mock model: only a real run shows what reaches the model, and installing a plugin into a profile routes through pnpm. Start both through pnpm.

- `DSH_BIN` names the `lib/bin.js` of an npm-installed `@deepseek-ai/dsh`. CI uses this against the published packages.
- `DSH_SOURCE` names a built DeepSeek Harness source checkout; the default is `../deepseek-harness`.
- Each run creates its own `DSH_HOME` under the system temporary directory and leaves the real home alone. The harness regression removes its home at the end, unless `BENCH_KEEP=1` is set or the run failed; a kept home's path is printed.
- `BENCH_PLUGIN=link` installs the checkout instead of the packed tarball.

## Harness regression

The package is packed the way it is published and added to the shipped `headless` profile of a fresh home. Prompts go in through the CLI, some continuing the same session from a second process, and every verdict comes from the session log: what the model would have received, in commit order.

| Scenario | Overlays | What it checks |
| --- | --- | --- |
| A send-time notice directly follows every user message | Mock model | The request header offers the three tools; the system message carries the guidance section; each user message is followed directly by exactly one notice; the first notice states a first message and a later one the gap after the previous message; every notice states the insertion time of its own message, to the second, and carries a one-line summary |
| The clock reads once across two processes | Mock model, `clock: true` | Two turns in two processes commit one reading, sampled within 30 seconds of the first prompt |
| The first-party clock and the notice complement each other | Mock model, `@deepseek-ai/dsh-time-context` | The first turn carries the notice and the first-party reading; the first-party clock reads once inside its ten-minute refresh, and the follow-up it skips still gets its notice |
| Tools and guidance turn off while the notices stay | Mock model, `tools: false`, `guidance: false` | No time tool is offered, no guidance section is registered, and the user message still gets its notice |

The 18 checks took six minutes from a source checkout, where each CLI start runs through tsx, and three minutes from an npm installation, plugin installation included.

## Overhead

**Time per operation** times, in process, the projection fold on every committed event, the notice and clock listeners on every step, and the three tools. The numbers depend on the machine: they are printed for a report and no check compares them with a budget. One run on 2026-12-14, on an idle Windows 11 machine with Node 25.2.0:

| Operation | Median | p95 |
| --- | --- | --- |
| Fold an event the projection ignores, per committed event | 0.061 us | 0.069 us |
| Fold a user insertion into a full window, per insertion | 5.98 us | 7.59 us |
| Replay a log of 20,000 events, one in ten an insertion | 11.8 ms | 17.8 ms |
| Add the notice of one user message, per step | 56.2 us | 61.1 us |
| The same when the message reports a browser zone | 290 us | 320 us |
| Add the notices of 64 user messages, per step | 4.22 ms | 4.94 ms |
| Append a clock reading, per step | 73.6 us | 80.2 us |
| Suppress a clock reading inside the refresh interval, per step | 0.076 us | 0.084 us |
| `time_now`, per call | 29.5 us | 36.7 us |
| `time_shift`, per call | 365 us | 435 us |
| `time_diff`, per call | 424 us | 462 us |
| Render a time in a zone not rendered in before, median over 16 zones | 0.89 ms | |

A second run stayed within noise except the last row, which was 0.46 ms: a cold zone is rendered once, so that row is a single sample per zone. A message that reports a browser zone costs about 240 microseconds more than one that does not, because validating the reported zone builds an `Intl.DateTimeFormat` on every call.

**What the plugin adds to the model's input** compares two real sessions of two prompts each: the shipped `headless` profile alone, and the same profile with this package. The run below used the published harness `0.2.3-alpha.4`. Sizes are characters as logged. The bare column changes with the platform and the working directory, because the profile's own context does; the added column is what the plugin contributes, and CI measures the same added characters on Linux.

| | Bare | With plugin | Added |
| --- | --- | --- | --- |
| Guidance section in the system prompt | 0 | 1,010 | 1,010 (165 words) |
| Tool definitions in the request header | 21,441 | 22,815 | 1,374 (3 of 26 tools) |
| Context after one user message | 5,676 | 5,808 | 132 (one notice) |
| Whole system prompt | 3,370 | 4,381 | 1,011 |

The fixed cost of one request is 2,384 characters, about 596 tokens at four characters per token. Each user message then adds one notice of about 132 characters. Five checks bound these sizes: three tools and no other, one system-prompt section, exactly one notice per user message, at most 400 characters per notice, and at most 6,000 characters of guidance and tool definitions.

## Behavior evaluation

`bench:behavior` asks six questions whose correct answer depends on a time fact or on time arithmetic, in two conversations. The **baseline** holds what the first-party clock `@deepseek-ai/dsh-time-context` injects and nothing from this package. The **plugin** conversation additionally holds the guidance section, the three tools, and the send-time notice, each rendered by this package's own code. A reply is scored by a rule on its text: an `HH:MM` time within two minutes of the time the message was sent, or a number within a tolerance of the correct one.

| Scenario | Asked | Correct answer | The baseline conversation carries the answer |
| --- | --- | --- | --- |
| `clock-first` | The current time, first message of the session | The send time | Yes, a reading is due |
| `clock-follow-up` | The current time, four minutes after the previous turn | The send time | No, no reading is due inside the ten-minute refresh |
| `gap-two-weeks` | Minutes since the previous message, sent two weeks earlier | 20160 | Yes, the reading states its elapsed time |
| `gap-four-minutes` | Minutes since the previous message, sent four minutes earlier | 4 | No |
| `shift-leap-day` | 2028-02-29 plus twelve months | 2029-02-28 | Yes, arithmetic only |
| `diff-hours` | Hours from 2026-12-12 09:00 to 2026-12-14 12:30 | 51.5 | Yes, arithmetic only |

Without a model key, the evaluation checks itself with a scripted model that answers from the conversation alone: the plugin conversation answers all six scenarios, the baseline fails exactly the two whose conversation lacks the answer, each tool is called and its result used, and the four-minute gap is answered from the notice without a tool call. The unit tests run the same self-test, so CI covers the evaluation's wiring without a key.

With a key set, the evaluation asks a model through an OpenAI-compatible chat endpoint at temperature 0:

| Variable | Meaning | Default |
| --- | --- | --- |
| `EVAL_API_KEY` | The key, sent to the endpoint only and never printed. Unset: the self-test runs. Other key variables, such as `DEEPSEEK_API_KEY`, are not read, so a key exported for other tools cannot turn a keyless run into a paid one | None |
| `EVAL_BASE_URL` | Base URL; `/chat/completions` is appended | `https://api.deepseek.com` |
| `EVAL_MODEL` | Model name | `deepseek-chat` |
| `EVAL_SAMPLES` | How many times each scenario is answered in each conversation | 3 |

The run prints pass counts per scenario and conversation, every answer scored wrong, and the function calls, and writes `bench/.report/behavior-<timestamp>.json`. Each sample is sent at a different minute, so an answer that repeats a time from an earlier sample does not pass. The exit status is 1 when a plugin-conversation answer is scored wrong; baseline failures are the expected finding.

The scorer reads digits and `HH:MM` times only, which is why the questions ask for them. An answer in Chinese numerals, such as `四分钟`, is scored wrong; read a failure before blaming the plugin.

## Live check

`bench:live` asks five of the behavior scenarios in real harness sessions, with the model a profile already reaches. The behavior evaluation composes each conversation itself; the live check leaves that to the harness, so the model has the profile's system prompt and every tool, the shell included. Each turn is one one-shot `dsh` run, and every verdict is read from the session log.

```sh
pnpm run bench:live --profile <name> --patch <model.yml>
pnpm run bench:live --profile <name> --patch <model.yml> --samples 3
```

- The profile must answer one-shot prompts, so it carries `@deepseek-ai/dsh-headless`, and it carries this package as a bundle. Three arms run each session: **baseline** switches this package's row off with an overlay; **plugin** runs the profile as it is; **prompt** also switches the package off and adds one system-prompt sentence instructing the model to read the clock with the shell — the strongest strategy a prompt alone can run, and what the plugin has to beat to justify itself.
- `--samples <n>` (1 through 5) runs the whole matrix n times and reports per sample and in aggregate. More samples are the only cure for a model whose shell use varies between turns.
- The overlays give the profile its model, for example a `llm-pi-ai` provider row and `agent-default-model`. A key saved on the Models page lives in the home's credential store, which the headless bundle leaves disabled for one-shot jobs; an overlay with `- id: credentials` and `disabled: false` turns it back on. The script reads no credential itself.
- The run spends model quota and writes its sessions into the real home. When it ends, after success or failure, it deletes the sessions it created and its temporary directories.
- `gap-two-weeks` is not asked, because its gap cannot be waited for. A two-turn session waits four minutes between its turns.
- The report goes to `bench/.report/live-<timestamp>.json`. The exit status is 1 when a plugin-arm answer is scored wrong; a baseline failure is the expected finding.

Two runs on 2026-12-16, with `glm-5.3` through `zai-coding-cn`, in the published harness `0.2.3-alpha.4` and with the first-party clock mounted in every arm. The runs predate the prompt arm and the `--samples` flag, so each cell is two samples of two arms:

| Turn | Plugin arm | Baseline arm |
| --- | --- | --- |
| Current time, first message | 2 of 2 in one step | 2 of 2 in one step |
| Current time, four minutes after the previous turn | 2 of 2, one step, no tool call, read from the notice | 1 of 2: once through `pwsh` with `Get-Date`, once the stale time of the first turn |
| Minutes since the previous message | 2 of 2, one step, no tool call, read from the notice | 1 of 2: once through `pwsh` with `Get-Date`, once a refusal |
| Leap day plus twelve months | 2 of 2 through `time_shift` | 2 of 2 by its own arithmetic |
| Hours between two times | 2 of 2 through `time_diff` | 2 of 2 by its own arithmetic |

The plugin arm answered every turn, and each turn without a fresh first-party reading in one step without a tool call. The baseline arm could answer those turns only when the model decided to run a shell command, which happened in one sample of two. For arithmetic the model used the tools when they were offered and was right without them.

The first run found a defect. The model passed `2026-12-12 09:00` to `time_diff`, as the question spelled it, and the tool rejected the missing seconds. The tools now read a time without seconds as the first second of that minute; the three later calls succeeded on the first try.

## What the benchmarks do not show

- The timings are of this machine and this Node version. Compare runs of one machine with each other.
- The token count is an estimate from characters. The additions are English, where four characters per token holds.
- The baseline of the behavior evaluation holds no shell. A model in a real session can read the clock with a shell command, as the live check showed, so the evaluation's verdicts describe the conversation and the live check's describe the session.
- The live check has two samples per turn of one model. Whether a model reaches for the shell differs between samples and between models.
- The scorer reads digits and `HH:MM` times, whichever benchmark asks the model.
- Nothing here exercises the Web client, where the notice and the reading are collapsed under the turn's status line.
