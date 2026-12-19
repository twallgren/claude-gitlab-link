// Parsing the ways a person or the model names an MR.
import type { EngineInterface } from 'claude-code'

import { api, resolveGlab, setupHelp } from './glab'

export type MrRef = { host: string; project: string; iid: number; kind?: 'issue' }

const mark = (r: { kind?: 'issue' }) => (r.kind === 'issue' ? '#' : '!')

export const linkKey = (r: MrRef) => `${r.host}/${r.project}${mark(r)}${r.iid}`

/** `app!168` or `app#45`: the short name used in wakes and the band. */
export const shortName = (r: { project: string; iid: number; kind?: 'issue' }) =>
  `${r.project.split('/').pop()}${mark(r)}${r.iid}`

/**
 * The linked MRs or issues a short reference names, matched against what is linked rather
 * than the session's repository: `#1008`, `!12` or `12` by number, `traderos#1008` or
 * `61c/traderos#1008` by the end of the project path. Null when the text is not such a
 * reference (a URL), so the caller parses it the usual way.
 */
export function matchLinked<L extends MrRef>(text: string, linked: L[]): L[] | null {
  const m = text.trim().match(/^(?:([\w.-]+(?:\/[\w.-]+)*)(?=[!#]))?([!#]?)(\d+)$/)
  if (!m) return null
  const [, project, sigil, iid] = m
  return linked.filter(l =>
    l.iid === Number(iid)
    && (!sigil || (sigil === '#') === (l.kind === 'issue'))
    && (!project || l.project === project || l.project.endsWith(`/${project}`)))
}

/** The `defaultGroup` and `defaultProject` settings: what a reference leaves out. */
export type RefDefaults = { group?: string; project?: string }

/** A project path with the default group put in front when the path has no group of its own. */
function withGroup(project: string, group?: string): string | null {
  if (project.includes('/')) return project
  return group ? `${group.replace(/^\/+|\/+$/g, '')}/${project}` : null
}

/**
 * Accepts an MR or issue URL, `group/project!123` or `group/project#45`, `project#45` in the
 * default group, or `!123`, `123` or `#45` for the session's own repository, else the default
 * project.
 */
export async function parseMr(
  $: EngineInterface,
  text: string,
  glabPath: string,
  names: RefDefaults = {},
): Promise<MrRef | { error: string }> {
  const s = text.trim()
  const url = s.match(/^https?:\/\/([^/]+)\/(.+?)\/-\/(merge_requests|issues|work_items)\/(\d+)/)
  if (url) return { host: url[1]!, project: url[2]!, iid: Number(url[4]), ...(url[3] !== 'merge_requests' ? { kind: 'issue' as const } : {}) }

  const named = s.match(/^([\w.-]+(?:\/[\w.-]+)*)([!#])(\d+)$/)
  const bare = s.match(/^([!#]?)(\d+)$/)
  if (!named && !bare) {
    return { error: `Not an MR or issue: "${s}". Give its URL, group/project!123 or group/project#45, project#45 when defaultGroup is set, or !123 or #45.` }
  }
  const kind = (named?.[2] ?? bare?.[1]) === '#' ? { kind: 'issue' as const } : {}
  const iid = Number(named ? named[3] : bare![2])
  const repo = await repoOfSession($, glabPath)
  let project: string
  if (named) {
    const p = withGroup(named[1]!, names.group)
    if (!p) return { error: `"${s}" has no group: give group/${s}, or set the defaultGroup setting.` }
    project = p
  } else if (!('error' in repo)) {
    return { host: repo.host, project: repo.project, iid, ...kind }
  } else {
    const p = names.project ? withGroup(names.project, names.group) : null
    if (!p) return { error: `${repo.error} Or set the defaultProject setting.` }
    project = p
  }
  // The host: the session repository's, else GITLAB_HOST (glab's own default
  // when set), else the one host glab is logged in to.
  if (!('error' in repo)) return { host: repo.host, project, iid, ...kind }
  const fromEnv = await envHost($)
  if (fromEnv) return { host: fromEnv, project, iid, ...kind }
  const only = await onlyGlabHost($, glabPath)
  if ('error' in only) return { error: `Can't tell which GitLab host ${project} is on: ${only.error}` }
  return { host: only.host, project, iid, ...kind }
}

/** GITLAB_HOST as glab reads it: a host (with any port), or a URL whose host is taken. */
async function envHost($: EngineInterface): Promise<string | null> {
  let value: string | undefined
  try {
    value = await $.env.get('GITLAB_HOST')
  } catch {
    return null
  }
  const v = (value ?? '').trim()
  if (!v) return null
  return v.match(/^https?:\/\/([^/]+)/)?.[1] ?? v.replace(/\/+$/, '')
}

/** The host glab is logged in to, when it is logged in to exactly one. */
async function onlyGlabHost($: EngineInterface, glabPath: string): Promise<{ host: string } | { error: string }> {
  const glab = await resolveGlab($, glabPath)
  if (!glab.ok) return { error: setupHelp(glab.kind, '<your GitLab host>') ?? glab.detail }
  let out
  try {
    out = await $.process.run([glab.data, 'auth', 'status', '--all'], { env: { NO_COLOR: '1', GLAB_CHECK_UPDATE: 'false' } })
  } catch (err) {
    return { error: `glab auth status failed: ${String(err).slice(0, 200)}` }
  }
  // glab exits 1 when any host's login fails, the token-less gitlab.com entry of its default
  // config included, so only the hosts it reports as logged in count.
  const hosts = [...new Set([...`${out.stdout}\n${out.stderr}`.matchAll(/Logged in to (\S+) as/g)].map(m => m[1]!))]
  if (hosts.length === 1) return { host: hosts[0]! }
  if (hosts.length === 0) {
    return { error: 'glab is not logged in to any GitLab host. Give the URL, and have the person log in with `glab auth login --hostname <host>`.' }
  }
  return { error: `glab is logged in to several hosts (${hosts.join(', ')}). Give the URL instead.` }
}

/** The GitLab host and project of the session's own repository, from its origin remote. */
async function repoOfSession(
  $: EngineInterface,
  glabPath: string,
): Promise<{ host: string; project: string } | { error: string }> {
  let remote = ''
  try {
    const r = await $.process.run(['git', 'remote', 'get-url', 'origin'])
    remote = r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    remote = ''
  }
  const https = remote.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/)
  if (https) return { host: https[1]!, project: https[2]! }
  const ssh = remote.match(/^(?:ssh:\/\/)?[^@]+@([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?$/)
  if (ssh) {
    // An ssh remote's port is the ssh port, not the web one: ask GitLab for the web URL.
    const project = await api<{ web_url: string }>(
      $, ssh[1]!, `projects/${encodeURIComponent(ssh[2]!)}`, glabPath,
    )
    const web = project.ok ? project.data.web_url.match(/^https?:\/\/([^/]+)\//) : null
    if (web) return { host: web[1]!, project: ssh[2]! }
    return { host: ssh[1]!, project: ssh[2]! }
  }
  return { error: 'This session is not in a GitLab repository; give the URL, group/project!123 or group/project#45.' }
}
