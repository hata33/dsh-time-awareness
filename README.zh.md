# dsh-time-awareness

[English](README.md) | 中文

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供时间感知：时间计算工具、用户消息的精确发送时刻提示，以及使用时间信息的引导。它是对内置 `@deepseek-ai/dsh-time-context` 时钟的补充，不是替代。

## 为什么需要它

对话到达模型时是一串没有时间戳的消息，所以隔三秒的追问和隔两周的续聊看起来一模一样。DeepSeek Harness 在 `standard`、`cordis`、`ptc` 三个 Web 预设和 `sdk-app` 里挂载了 `@deepseek-ai/dsh-time-context`。那个插件在准备步骤时采样时钟，报告距上一条模型可见消息的流逝时长，默认每十分钟至多报告一次。本插件补上它够不着的部分：

| 需求 | 内置时间上下文 | 本插件 |
|---|---|---|
| 当前时间 | 在合格步骤给一条读数 | 给没有挂任何时钟的组合一个可选读数 |
| 用户消息何时发出 | 准备步骤时采样 | 精确的入队时刻，agent 忙碌期间排队的消息同样准确 |
| 用户两条消息之间的间隔 | 距上一条模型可见消息，每十分钟一次 | 距用户的上一条消息，每条都报告 |
| 相对时间计算（"下周三""三周后"） | 无 | `time_now`、`time_shift`、`time_diff` |
| 如何依据时间行动 | 只有时区解释 | 一段引导文字 |

## 模型看到什么

用户的每条消息后面紧跟一条发送时刻提示。下面两条来自同一个真实会话，第二条消息是次日发的：

```text
<system-reminder>
The user's message was sent at 2026-12-12 23:32:45 +08:00. It is the first message in this session.
</system-reminder>

<system-reminder>
The user's message was sent at 2026-12-13 12:05:37 +08:00, 12h 32m 51s after their previous message.
</system-reminder>
```

工具按配置的时区作答。天、周、月按墙上时钟移动，所以跨夏令时 09:00 仍是 09:00；小时和分钟是精确的流逝时间：

```text
time_now    2026-12-12 Saturday 09:32:04 +08:00 (Asia/Shanghai)
time_shift  2026-03-07 09:00:00 +1 days -> 2026-03-08 Sunday 09:00:00 -04:00 (America/New_York)
time_shift  2026-03-07 09:00:00 +24 hours -> 2026-03-08 Sunday 10:00:00 -04:00 (America/New_York)
time_diff   2026-12-12 09:00:00 -> 2026-12-14 12:30:00: 2d 3h 30m 0s later (51.5 hours, 2.15 days)
```

在 Web 客户端里，提示不是聊天气泡，用户自己消息的文本也不会被修改。先展开轮次的状态行，再展开“已注入上下文”（英文界面为 `Injected context`）：提示是标为 `time-awareness` 的“上下文注入”行，摘要为 `Sent 12:05:37, 12h 32m 51s after the previous message`，展开该行可看全文。

当 harness 压缩长会话时，压缩器会原样重放会话的系统提示——指导段落也在其中。它的最后一句（`compactionAxis`，默认开启）要求压缩器保留时间轴，使检查点仍然记录用户各条消息的发送时刻及其间隔。

## 安装

要求 DeepSeek Harness `>=0.2.3-alpha.4 <0.3.0` 和 Node.js 24 或更高版本。该包尚未发布到 npm，请安装源码目录或 tarball：

```sh
git clone https://github.com/hata33/dsh-time-awareness.git
cd dsh-time-awareness
pnpm install
pnpm pack
dsh plugin --profile <name> add ./dsh-time-awareness-0.1.0.tgz
```

如果要持续修改源码，改为链接源码目录：`dsh plugin --profile <name> add /path/to/dsh-time-awareness`。每次改动后运行 `pnpm run build`；profile 加载的是 `lib/index.js`。

也可以直接从本仓库安装：

```sh
dsh plugin --profile <name> add github:hata33/dsh-time-awareness
```

git 来源的插件在安装时要通过 `prepare` 脚本构建，pnpm 默认会拦截，需要先在 profile 的 `pnpm-workspace.yaml` 里把它加入白名单，然后重试上面的命令：

```yaml
allowBuilds:
  "dsh-time-awareness@git+ssh://git@github.com/hata33/dsh-time-awareness.git": true
```

安装会加入只含一行 `time-awareness` 的 bundle 层，并拒绝 `engines.dsh` 范围之外的 DSH。用 `dsh --profile <name> --dump-config` 确认，输出里会有一层 `# == dsh-time-awareness`。

## 配置

在该行的 `config` 下设置字段。profile 的 patch 会整体替换 `config` 值，所以需要的字段要全部写出。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeZone` | Node 进程时区 | 本插件渲染所有时间所用的 IANA 时区，例如 `Asia/Shanghai`。渲染时保留你写的拼写。 |
| `annotate` | `true` | 为用户的每条消息追加发送时刻提示。 |
| `minGapMs` | `0` | 仅当距用户上一条消息至少过了这么多毫秒才追加提示。首条消息总是会被标注。 |
| `tools` | `true` | 注册 `time_now`、`time_shift`、`time_diff`。 |
| `guidance` | `true` | 注册系统提示词中的引导段落。 |
| `guidanceText` | 内置文字 | 引导段落的替换文字。 |
| `compactionAxis` | `true` | 在引导段落末尾追加一句话，告诉压缩摘要保留会话的时间轴——用户各条消息的发送时刻及其间隔。压缩器会原样重放系统提示，这句话因此能到达它。 |
| `clock` | `false` | 追加时钟读数。仅在没有挂载其他时钟上下文时开启。 |
| `clockRefreshMs` | `600000` | 同一会话中两条时钟读数之间的最小毫秒间隔。`0` 表示每个合格步骤都追加。 |

```yaml
- id: time-awareness
  config:
    timeZone: Asia/Shanghai
    minGapMs: 60000
```

## 工作原理

**发送时刻提示。** 消息进入 agent 收件箱时，harness 会提交一条 `agent/inbox/spliced` 会话事件，其时间就是入队时刻。一个仅宿主可见的会话投影把这些事件折叠成最近的用户入队时刻，所以恢复的会话能从日志重建状态。随后，一个前置的 `agent/pre-step` 监听器在获准的步骤里把提示紧跟在每条用户消息之后，模型读到的每条提示都紧挨着它描述的消息。轮次被中断后归还消息，或用户把排队的消息转向下一步时，harness 会用同一个 id 重新入队；这样的入队不会改变首次入队的时间。

每条提示都是一条持久的 user 角色消息，来源类型为 `time-awareness`，因此模型看到的内容都在日志里。内容只做追加，KV 缓存中可复用的部分不受影响。提示只陈述记录的历史能够支持的事实。更早的记录被丢弃后，保留下来最旧的那条不会自称是首条消息。没有保留记录的消息，在窗口已经溢出时写作“早于保留下来最早的那条发送”，否则写作“发送时刻未记录”。

**工具。** 工具通过 `defineTool` 注册到 `ctx.tools`。解析和时区规则来自 `@deepseek-ai/dsh-util-time`；日历算术来自平台 `Date`。非法输入，以及落在夏令时空隙里的结果，都会以 harness 的工具参数错误失败，并指出字段名。渲染出的年份始终是四位；如果按该时区的墙上时钟会越出 0001 到 9999 年，这次平移会被拒绝。

**引导。** 系统提示词中 order 为 300 的一段，位于 persona 之后、各工具说明之前。它告诉模型：时间读数是权威的；如何解析相对时间说法；按小时调整语气但不要评论时间；长间隔之后先确认上下文是否仍然有效。只有在工具已注册时，它才会提到这些工具。

**时钟。** 时钟默认关闭。开启后，节流所需的上一次读数时间取自会话状态中的已提交记录，因此重启后依然有效；决策里没有消息的步骤不加读数。

**与内置时间上下文并存。** 两个插件向同一步骤追加内容，互不冲突。内置读数从上一条模型可见消息起算；提示从用户的上一条消息起算。凡是挂载了 `@deepseek-ai/dsh-time-context` 的地方都不要开 `clock`，否则模型会收到两个时钟。

## 无需模型密钥的验证

在 DeepSeek Harness 源码目录中，把默认模型指到无需密钥的 mock 适配器，向同一会话发送两条提示：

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
pnpm dsh --profile <name> --patch /path/to/mock.patch.yml --json "第一条消息"
pnpm dsh --profile <name> --patch /path/to/mock.patch.yml --json --session-id <首跑得到的 id> "第二条消息"
```

随后 `$DSH_HOME/sessions/` 下的会话日志里，每条输入后面都紧跟一条来源类型为 `time-awareness` 的 `user/message` 事件，首个请求头里会列出三个工具。该日志每次追加写一帧 zstd，需要逐帧解码。

## 开发

```sh
pnpm install
pnpm run check   # 类型检查、lint、测试、构建
dsh plugin --profile <name> add /path/to/this/checkout
```

- 通过 `dsh plugin add` 做验证。用 `--patch` 以绝对路径加载本源码目录的插件行，不会被路由到宿主的 peer 副本。
- `zod` 钉在 `4.6.6`，即本版本的已发布 `@deepseek-ai/dsh-*` 包所依赖的版本。多出一份副本会让会话投影的类型不兼容。
- `@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/cordis` 同时声明在 `peerDependencies` 和 `devDependencies` 中，因此加载的是宿主的实例。

## 基准

四个基准从单元测试之外度量本包：在真实 harness 中的回归运行、事件与步骤路径上的开销、行为评测、以及用真实模型在真实 harness 会话里做的真实会话检查。前三个不需要模型密钥。见 [bench/README.zh.md](bench/README.zh.md)。

## 局限与路线图

- Harness 的 API 尚未稳定。本包针对 `0.2.3-alpha.4` 构建和验证，并拒绝其他发布线。
- 投影保留最近 64 条用户入队记录。消息自己的记录已经离开这个窗口之后才被 harness 重新入队的，会以重新入队的时刻为准。
- `clientTimeZone` 按 Web Host 记录在消息来源上的方式读取；已发布的 `0.2.3-alpha.4` 类型声明里没有这个字段。
- 与内置时钟的边界：本包的存在理由是 `@deepseek-ai/dsh-time-context` 没有覆盖的东西——用户消息的发送时刻，以及不挂时钟的 profile 里的时间。如果未来的 harness 版本在自己的读数里写明发送时刻，或把时钟挂进其余自带的 profile，本包随之收缩：重叠的监听器和配置字段在跟进该变化的那个版本里退役；工具和指导只在它们仍比模型自己算得强时保留。
- 计划中：发布到 npm。
