// How each kind of change reaches the session: the defaults from the settings,
// a link's own choices over them, and whose changes are ignored.
import type { Arm, ArmKind, DeliveryChoice, EventName, IgnoreKey, IgnoredUsers, Link } from '../types'

/** Merge request events. */
export const EVENTS: EventName[] = [
  'comment', 'approved', 'merged', 'closed', 'reopened', 'conflict', 'pipeline_failed', 'pipeline_succeeded',
]
export const ISSUE_EVENTS: EventName[] = ['comment', 'closed', 'reopened', 'labels', 'assignees', 'mr_linked']
export const ALL_EVENTS: EventName[] = [...new Set([...EVENTS, ...ISSUE_EVENTS])]
export const eventsOf = (link: { kind?: 'issue' }) => (link.kind === 'issue' ? ISSUE_EVENTS : EVENTS)

/** The waits each kind of link can take. */
export const MR_ARMS: ArmKind[] = ['pipeline', 'job', 'comment', 'approved', 'merged', 'closed', 'reopened', 'conflict', 'deployed']
export const ISSUE_ARMS: ArmKind[] = ['comment', 'closed', 'reopened', 'label', 'assignees', 'mr_linked']

/** The changes a person makes, so the ones an ignored-user list can name. */
export const PERSON_EVENTS: IgnoreKey[] = [
  'all', 'comment', 'approved', 'merged', 'closed', 'reopened', 'labels', 'assignees', 'mr_linked',
]
export const CHOICES: DeliveryChoice[] = ['always', 'quiet', 'off']

const LABELS: Record<EventName, string> = {
  comment: 'comments',
  approved: 'approvals',
  merged: 'merged',
  closed: 'closed without merging',
  reopened: 'reopened',
  conflict: 'merge conflict',
  pipeline_failed: 'pipeline failed',
  pipeline_succeeded: 'pipeline succeeded',
  labels: 'label changes',
  assignees: 'assignee changes',
  mr_linked: 'merge request linked',
}
export const labelOf = (link: { kind?: 'issue' }, e: EventName) =>
  link.kind === 'issue' && e === 'closed' ? 'closed' : LABELS[e]

export type Defaults = {
  delivery: Partial<Record<EventName, DeliveryChoice>>
  issueDelivery: Partial<Record<EventName, DeliveryChoice>>
  ignored: IgnoredUsers
  unlinkWhenDone: boolean
  unlinkIssueWhenClosed: boolean
}

const BUILT_IN: Partial<Record<EventName, DeliveryChoice>> = {
  comment: 'always', approved: 'always', merged: 'always', closed: 'always', reopened: 'always',
  conflict: 'always', pipeline_failed: 'always', pipeline_succeeded: 'quiet',
}
const ISSUE_BUILT_IN: Partial<Record<EventName, DeliveryChoice>> = {
  comment: 'always', closed: 'always', reopened: 'always', labels: 'quiet', assignees: 'quiet', mr_linked: 'quiet',
}

/** The userConfig field that holds an event's default: deliveryPipelineFailed, issueDeliveryMrLinked. */
const optionName = (e: EventName, isIssue: boolean) =>
  `${isIssue ? 'issueDelivery' : 'delivery'}${e.split('_').map(w => w[0]!.toUpperCase() + w.slice(1)).join('')}`

/** An ignored-users object as given in the settings or a tool call, or why it is wrong. */
export function checkIgnored(value: unknown): { ignored: IgnoredUsers } | { error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'it must be a JSON object' }
  const ignored: IgnoredUsers = {}
  for (const [key, users] of Object.entries(value)) {
    if (!PERSON_EVENTS.includes(key as IgnoreKey)) {
      return { error: `unknown key "${key}"; use ${PERSON_EVENTS.join(', ')} (pipelines and conflicts are never ignored)` }
    }
    if (!Array.isArray(users) || users.some(u => typeof u !== 'string')) return { error: `"${key}" must be a list of usernames` }
    ignored[key as IgnoreKey] = users as string[]
  }
  return { ignored }
}

export function readDefaults(options: Record<string, unknown>): Defaults & { errors: string[] } {
  const errors: string[] = []
  const delivery = { ...BUILT_IN }
  for (const e of EVENTS) {
    const v = options[optionName(e, false)]
    if (CHOICES.includes(v as DeliveryChoice)) delivery[e] = v as DeliveryChoice
  }
  const issueDelivery = { ...ISSUE_BUILT_IN }
  for (const e of ISSUE_EVENTS) {
    const v = options[optionName(e, true)]
    if (CHOICES.includes(v as DeliveryChoice)) issueDelivery[e] = v as DeliveryChoice
  }
  let ignored: IgnoredUsers = { all: ['@me'] }
  const raw = String(options.ignoredUsers ?? '').trim()
  if (raw) {
    let parsed: { ignored: IgnoredUsers } | { error: string }
    try {
      parsed = checkIgnored(JSON.parse(raw))
    } catch {
      parsed = { error: 'it is not valid JSON' }
    }
    if ('error' in parsed) errors.push(`the ignoredUsers setting is not used (${parsed.error}); ignoring only your own changes`)
    else ignored = parsed.ignored
  }
  return {
    delivery, issueDelivery, ignored, errors,
    unlinkWhenDone: options.unlinkWhenDone !== false,
    unlinkIssueWhenClosed: options.unlinkIssueWhenClosed !== false,
  }
}

/** The link's choice, else the default. Links saved before 0.4.0 carried `problems`. */
export function choiceFor(link: Link, e: EventName, d: Defaults): DeliveryChoice {
  const own = link.delivery?.[e]
  if (own) return own
  if (link.kind === 'issue') return d.issueDelivery[e] ?? 'off'
  const old = e === 'pipeline_failed' ? 'pipeline' : e === 'conflict' || e === 'closed' ? e : null
  if (old && link.problems && !link.problems.includes(old)) return 'quiet'
  return d.delivery[e] ?? 'off'
}

const defaultFor = (link: Link, e: EventName, d: Defaults) =>
  (link.kind === 'issue' ? d.issueDelivery[e] : d.delivery[e]) ?? 'off'

/** The events a wait reports. */
export function armEvents(arm: Arm): EventName[] {
  switch (arm.kind) {
    case 'pipeline':
      return arm.status === 'failed' ? ['pipeline_failed']
        : arm.status === 'success' ? ['pipeline_succeeded']
        : ['pipeline_failed', 'pipeline_succeeded']
    case 'job':
    case 'deployed':
      return []
    case 'label':
      return ['labels']
    default:
      return [arm.kind]
  }
}

/** Whether a change of this kind can still happen on an MR in this state. */
export const canStillHappen = (link: Link, e: EventName, state: string) =>
  state === 'opened' || e === 'comment' || (state === 'closed' && e === 'reopened')
  || (link.kind === 'issue' && e !== 'closed')

/** The "once" choices still waiting for a change that can happen. */
export const pendingOnce = (link: Link, state: string) =>
  eventsOf(link).filter(e => link.once?.[e] && canStillHappen(link, e, state))

export const ignoredFor = (link: Link, key: IgnoreKey, d: Defaults) => link.ignored?.[key] ?? d.ignored[key] ?? []

/** Every name ignored for an event: the `all` list and the event's own. */
export const ignoreList = (link: Link, key: IgnoreKey, d: Defaults) =>
  [...ignoredFor(link, 'all', d), ...ignoredFor(link, key, d)]

/** Whether `user` is on the list; `@me` is glab's user. An unknown author is never ignored. */
export function isListed(list: string[], user: string | null | undefined, me: string | null): boolean {
  if (!user) return false
  const name = user.toLowerCase()
  return list.some(u => {
    const entry = u === '@me' ? me : u.replace(/^@/, '')
    return entry?.toLowerCase() === name
  })
}

export const unlinksWhenDone = (link: Link, d: Defaults) =>
  link.unlinkWhenDone ?? (link.kind === 'issue' ? d.unlinkIssueWhenClosed : d.unlinkWhenDone)

/** What the person and the model read about how a link behaves. */
export function describeDelivery(link: Link, d: Defaults): string[] {
  const by = (c: DeliveryChoice) => {
    const names = eventsOf(link).filter(e => !link.once?.[e] && choiceFor(link, e, d) === c).map(e => labelOf(link, e))
    return names.length ? names.join(', ') : 'nothing'
  }
  const changed = eventsOf(link).filter(e => choiceFor(link, e, d) !== defaultFor(link, e, d))
    .map(e => `${labelOf(link, e)} (default ${defaultFor(link, e, d)})`)
  const ignored = PERSON_EVENTS
    .filter(k => ignoredFor(link, k, d).length > 0)
    .map(k => `${k}: ${ignoredFor(link, k, d).join(', ')}`)
  const once = eventsOf(link).filter(e => link.once?.[e])
    .map(e => `${labelOf(link, e)} (then ${choiceFor(link, e, d) === 'always' ? 'quiet' : choiceFor(link, e, d)})`)
  return [
    ...(once.length ? [`wakes you once more for: ${once.join(', ')}`] : []),
    `wakes you for: ${by('always')}`,
    `added to your next message: ${by('quiet')}`,
    `off: ${by('off')}`,
    ...(changed.length ? [`changed for this link: ${changed.join(', ')}`] : []),
    `ignored users (@me is glab's user): ${ignored.length ? ignored.join('; ') : 'none'}${link.ignored ? ' (changed for this link)' : ''}`,
    unlinksWhenDone(link, d)
      ? `once ${link.kind === 'issue' ? 'closed' : 'merged or closed'}: unlinks when no one-time wait or "once" choice remains, and reports nothing after that`
      : `once ${link.kind === 'issue' ? 'closed' : 'merged or closed'}: stays linked until you unlink it`,
  ]
}
