// /gitlab-link-settings: list and change this mod's settings from any surface,
// since the desktop app draws no menu for a plugin's userConfig.
import type { ConfigRow, EngineInterface } from 'claude-code'

const field = (row: ConfigRow) => row.key.slice(row.key.lastIndexOf('.') + 1)

const shown = (row: ConfigRow) =>
  `${field(row)} = ${typeof row.value === 'string' ? row.value || '(empty)' : JSON.stringify(row.value)}`
  + `${row.label && row.label !== field(row) ? `  — ${row.label}` : ''}`
  + `${row.options ? `  [${row.options.join(' | ')}]` : ''}${row.isLocked ? '  (locked by policy)' : ''}`

/** The value a row takes from typed text, or why it can't. */
function parse(row: ConfigRow, text: string): { value: boolean | number | string } | { error: string } {
  switch (row.kind) {
    case 'boolean':
      return text === 'true' ? { value: true } : text === 'false' ? { value: false } : { error: `${field(row)} takes true or false` }
    case 'number': {
      const n = Number(text)
      return text !== '' && Number.isFinite(n) ? { value: n } : { error: `${field(row)} takes a number` }
    }
    case 'choice':
      return row.options?.includes(text) ? { value: text } : { error: `${field(row)} takes ${row.options?.join(', ')}` }
    default:
      return { value: text }
  }
}

/** Splits `a=1 b={"x":[1, 2]}` into pairs; a value runs to the next ` name=`. */
export function splitPairs(args: string): { name: string; text: string }[] | { error: string } {
  const starts = [...args.matchAll(/(?:^|\s)([A-Za-z][A-Za-z0-9]*)=/g)]
  if (!starts.length) return { error: 'Write name=value, for example mrPipelineSucceeded=always.' }
  if (args.slice(0, starts[0]!.index).trim()) return { error: `"${args.slice(0, starts[0]!.index).trim()}" is not name=value.` }
  return starts.map((m, i) => ({
    name: m[1]!,
    text: args.slice(m.index! + m[0].length, starts[i + 1]?.index ?? args.length).trim(),
  }))
}

export async function settingsText($: EngineInterface, plugin: string, args: string): Promise<string> {
  const rows = (await $.config.list()).filter(r => r.provider.plugin === plugin || r.provider.plugin.startsWith(`${plugin}@`))
  const usage = 'Change one with /gitlab-link-settings name=value (several at once: a=1 b=2).'
  if (!args.trim()) return [`settings:`, ...rows.map(r => `  ${shown(r)}`), usage].join('\n')
  const pairs = splitPairs(args)
  if ('error' in pairs) return `${pairs.error}\n${usage}`
  const out: string[] = []
  for (const { name, text } of pairs) {
    const row = rows.find(r => field(r) === name)
    if (!row) { out.push(`${name}: no such setting. Run /gitlab-link-settings to list them.`); continue }
    const parsed = parse(row, text)
    if ('error' in parsed) { out.push(parsed.error); continue }
    const r = await $.config.set({ key: row.key, value: parsed.value })
    out.push(r.deny !== undefined ? `${name}: not changed (${r.deny})` : `${name} = ${typeof r.value === 'string' ? r.value : JSON.stringify(r.value)}`)
  }
  return out.join('\n')
}
