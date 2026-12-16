/**
 * Read a persisted dsh session log as events, for benchmark evidence. A log
 * is one zstd frame per durable append batch, so each frame is decoded on its
 * own. The reader does not verify the checksums the harness writes.
 * @module
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** A text block of a logged message. */
export interface LogTextBlock {
  readonly type?: string
  readonly text?: string
}

/** A section of a logged system message. */
export interface LogSection {
  readonly name?: string
  readonly order?: number
  readonly contentIndex?: number
}

/** A logged message, limited to the members the benchmarks read. */
export interface LogMessage {
  readonly id?: string
  readonly source?: {
    readonly kind?: string
    readonly form?: string
    readonly summary?: string
    readonly sections?: readonly LogSection[]
  }
  readonly content?: readonly LogTextBlock[]
  /** Tool call a tool message answers. */
  readonly callId?: string
  /** Whether a tool message reports a failed call. */
  readonly isError?: boolean
}

/** The `data` of one logged event, limited to the members the benchmarks read. */
export interface LogData extends LogMessage {
  readonly message?: LogMessage
  readonly header?: { readonly tools?: readonly { readonly name?: string }[] }
  readonly inserted?: readonly LogMessage[]
  readonly target?: string
  /** How a splice ended, for example `canceled` when the inbox dropped its claims. */
  readonly outcome?: string
  /** Tool a `tool/call` event names, with its arguments as the model wrote them. */
  readonly callId?: string
  readonly name?: string
  readonly arguments?: string
}

/** One committed session event. */
export interface LogEvent {
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly data?: LogData
}

const FRAME_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * Decode every zstd frame of a log. A frame starts with the magic sequence,
 * which can also occur inside compressed data: a slice that fails to decode is
 * widened to the next candidate start until it decodes.
 * @param raw - the compressed log.
 * @returns the concatenated decoded frames.
 * @throws Error when the log does not start with a frame or a frame never decodes.
 */
function decodeFrames(raw: Buffer): Buffer {
  const starts: number[] = []
  for (let index = 0; index + FRAME_MAGIC.length <= raw.length; index += 1) {
    if (raw.subarray(index, index + FRAME_MAGIC.length).equals(FRAME_MAGIC)) starts.push(index)
  }
  // Every append writes a whole frame, so anything before the first magic sequence is a damaged log, not an event.
  if (raw.length > 0 && starts[0] !== 0) throw new Error('the session log does not start with a zstd frame')
  const chunks: Buffer[] = []
  let position = 0
  while (position < starts.length) {
    const start = starts[position] ?? 0
    let end = position + 1
    let decoded: Buffer | undefined
    while (decoded === undefined) {
      const stop = starts[end]
      const slice = stop === undefined ? raw.subarray(start) : raw.subarray(start, stop)
      try {
        decoded = zstdDecompressSync(slice)
      } catch (error) {
        if (stop === undefined) throw error
        end += 1
      }
    }
    chunks.push(decoded)
    position = end
  }
  return Buffer.concat(chunks)
}

function parseEvents(text: string): LogEvent[] {
  return text.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as LogEvent)
}

/**
 * Read every event of one session directory.
 * @param sessionDirectory - directory holding `session*.jsonl.zstd`.
 * @returns the events in commit order.
 * @throws Error when the directory holds no session log or the log is damaged.
 */
export function readSessionEvents(sessionDirectory: string): LogEvent[] {
  const file = readdirSync(sessionDirectory).filter(name => /^session.*\.jsonl(\.zstd)?$/.test(name)).sort().at(-1)
  if (file === undefined) throw new Error(`no session log in ${sessionDirectory}`)
  const raw = readFileSync(join(sessionDirectory, file))
  return parseEvents((file.endsWith('.zstd') ? decodeFrames(raw) : raw).toString('utf8'))
}

/**
 * Locate one session directory below a harness home.
 * @param home - the `DSH_HOME` the session was written under.
 * @param sessionId - the session id the CLI printed.
 * @returns the directory, or undefined when the home does not hold the session.
 */
export function findSessionDirectory(home: string, sessionId: string): string | undefined {
  const root = join(home, 'sessions')
  if (!existsSync(root)) return undefined
  for (const entry of readdirSync(root)) {
    const candidate = join(root, entry, sessionId)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/**
 * Read the text blocks of a logged message.
 * @param message - the message, or undefined for none.
 * @returns its text blocks joined by one space.
 */
export function textOf(message: LogMessage | undefined): string {
  return (message?.content ?? []).flatMap(block => (block.text === undefined ? [] : [block.text])).join(' ')
}
