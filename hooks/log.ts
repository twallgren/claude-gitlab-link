// The activity log: one JSON Lines file per session, so what the mod did and why
// can be read back afterwards. Entries are buffered and written together, since
// the engine has no append: each write rewrites the file.
import type { EngineInterface, PluginOptions } from 'claude-code'

export type LogLevel = 'off' | 'error' | 'info' | 'debug'
export const LEVELS: LogLevel[] = ['off', 'error', 'info', 'debug']
const RANK: Record<LogLevel, number> = { off: 0, error: 1, info: 2, debug: 3 }

/** The most one read can take, so the most a file may hold before it rolls over. */
export const MAX_KB = 4000
export const DEFAULT_FOLDER = '~/.claude/plugins/data/gitlab-link/logs'

export type LogCfg = { level: LogLevel; maxBytes: number; folder: string; keepDays: number }

export function readLogCfg(options: PluginOptions): LogCfg {
  const level = LEVELS.includes(options.logLevel as LogLevel) ? (options.logLevel as LogLevel) : 'info'
  const kb = typeof options.logMaxKB === 'number' && options.logMaxKB > 0 ? Math.min(options.logMaxKB, MAX_KB) : 1024
  const days = typeof options.logKeepDays === 'number' && options.logKeepDays >= 0 ? options.logKeepDays : 14
  return { level, maxBytes: Math.round(kb * 1024), folder: String(options.logFolder ?? '').trim() || DEFAULT_FOLDER, keepDays: days }
}

type Data = Record<string, unknown> & { link?: string }

/** Module state: set again on each load by `startLog`. */
let cfg: LogCfg = { level: 'off', maxBytes: 0, folder: '', keepDays: 0 }
let file = ''
let buffer: string[] = []
let writing: Promise<void> = Promise.resolve()

function add(level: Exclude<LogLevel, 'off'>, msg: string, data?: Data) {
  if (RANK[level] > RANK[cfg.level] || !file) return
  buffer.push(JSON.stringify({ t: new Date(Date.now()).toISOString(), level, ...(data?.link ? { link: data.link } : {}), msg, ...without(data) }))
  // A runaway loop must not grow the buffer without end between writes.
  if (buffer.length > 5000) buffer = buffer.slice(-5000)
}

const without = (d?: Data) => {
  if (!d) return {}
  const { link: _, ...rest } = d
  return rest
}

export const log = {
  error: (msg: string, data?: Data) => add('error', msg, data),
  info: (msg: string, data?: Data) => add('info', msg, data),
  debug: (msg: string, data?: Data) => add('debug', msg, data),
  isDebug: () => cfg.level === 'debug',
}

async function expand($: EngineInterface, path: string): Promise<string> {
  if (path !== '~' && !path.startsWith('~/')) return path
  let home = ''
  try {
    home = (await $.env.get('HOME')) ?? ''
  } catch {
    // No HOME: the path is used as written.
  }
  return home ? `${home}${path.slice(1)}` : path
}

/** The log's file for this session, or null when logging is off. */
export const logFile = () => (cfg.level === 'off' ? null : file || null)

/** Sets the log up for this session, and deletes logs nothing has written to for `keepDays`. */
export async function startLog($: EngineInterface, options: PluginOptions, sessionKey: string) {
  cfg = readLogCfg(options)
  buffer = []
  if (cfg.level === 'off' || !sessionKey) {
    file = ''
    return
  }
  const folder = (await expand($, cfg.folder)).replace(/\/+$/, '')
  const id = sessionKey.split('/').pop()!.replace(/\.jsonl$/, '')
  file = `${folder}/${id}.jsonl`
  if (cfg.keepDays > 0) await prune($, folder, cfg.keepDays)
}

async function prune($: EngineInterface, folder: string, days: number) {
  try {
    if (!(await $.fs.exists(folder))) return
    const cutoff = (await $.clock.now()) - days * 86_400_000
    for (const e of await $.fs.list(folder)) {
      if (e.kind === 'file' && e.name.endsWith('.jsonl') && e.mtimeMs > 0 && e.mtimeMs < cutoff) {
        // remove is newer than some engines this runs on (the throw is caught below): without it, old logs stay.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await ($.fs as any).remove(`${folder}/${e.name}`)
      }
    }
  } catch {
    // An unreadable folder is reported by the first write, if it fails too.
  }
}

/** Writes what is buffered. A file past the size limit becomes `<id>.1.jsonl`, replacing the one before. */
export function flushLog($: EngineInterface): Promise<void> {
  const run = writing.then(() => write($))
  writing = run.catch(() => undefined)
  return run
}

async function write($: EngineInterface) {
  if (!buffer.length || !file) return
  const text = `${buffer.join('\n')}\n`
  buffer = []
  try {
    const st = (await $.fs.exists(file)) ? await $.fs.stat(file) : null
    if (st && st.size + text.length > cfg.maxBytes) {
      // Copied rather than renamed: one write replaces the older file whole.
      await $.fs.write(file.replace(/\.jsonl$/, '.1.jsonl'), await $.fs.read(file))
      await $.fs.write(file, text)
    } else {
      await $.fs.write(file, (st ? await $.fs.read(file) : '') + text)
    }
  } catch (err) {
    // Nowhere to say it but the diagnostics line; keep what was lost out of the next write.
    lastWriteError = String(err).slice(0, 200)
  }
}

let lastWriteError = ''
export const logWriteError = () => lastWriteError
