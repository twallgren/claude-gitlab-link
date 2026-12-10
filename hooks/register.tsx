// gitlab-link: link GitLab MRs and issues to a session. Each kind of change wakes it, rides
// along on its next turn or is dropped, as the settings or the link say.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ArmKind, DeliveryChoice, EventName } from '../types'
import { ALL_EVENTS, CHOICES, checkIgnored, ISSUE_ARMS, MR_ARMS, PERSON_EVENTS } from './delivery'
import { linkState, outageLine, pageOf, quietText, wakeRow } from './format'
import { shortName } from './mr-ref'
import { flushLog, log, startLog } from './log'
import { restore, save } from './persist'
import { settingsText } from './settings'
import { deliver, linkAndCheck, listText, makeRuntime, tick, unarm, unlink, type LinkChanges, type Runtime } from './runtime'

const P = 'gitlab-link'
const links = atom({ plugin: 'gitlab-link', key: 'links' } as const, {}, { shape: 'links-1' })
const health = atom({ plugin: 'gitlab-link', key: 'health' } as const, {}, { shape: 'health-1' })
const quiet = atom({ plugin: 'gitlab-link', key: 'quiet' } as const, [], { shape: 'lines-1' })
const TICK_MS = 15_000
const KINDS: ArmKind[] = [...new Set([...MR_ARMS, ...ISSUE_ARMS])]
const tool = <N extends string>(name: N) => ({ tool: `mcp__gitlab-link__${name}` as const })
const clipped = (x: unknown) => String(x ?? '').slice(0, 2000)

/** Writes a tool's or command's question to the log. */
function logAsked(name: string, e: unknown) {
  const { tool: _t, tool_use_id: _id, ...input } = e as Record<string, unknown>
  log.info(name.startsWith('/') ? `${name} ${String(input.args ?? '')}`.trim() : `tool ${name}`, name.startsWith('/') ? undefined : { input })
}

/** Writes the answer to the log, then the log to its file, and hands the answer back. */
async function answered<R extends { result: string } | { deny: string } | { text: string }>($: EngineInterface, name: string, r: R): Promise<R> {
  if ('deny' in r) log.info(`${name} refused: ${clipped(r.deny)}`)
  else log.info(`${name} answered`, { answer: clipped('result' in r ? r.result : r.text) })
  await flushLog($)
  return r
}
const mrProp = { type: 'string', description: 'A merge request: its URL, group/project!123, project!123 in the default group, or !123 for this repository (else the default project).' }
const issueProp = { type: 'string', description: 'An issue, instead of mr: its URL (/-/issues/45 or /-/work_items/45), group/project#45, project#45 in the default group, or #45 or 45 for this repository (else the default project).' }

/** The MR or issue a call names, as one reference. */
function targetOf(i: { mr?: string; issue?: string }): string | { error: string } {
  const mr = i.mr?.trim()
  const issue = i.issue?.trim()
  if (mr && issue) return { error: 'Give mr or issue, not both.' }
  if (issue && (issue.includes('!') || issue.includes('/merge_requests/'))) return { error: `${issue} is a merge request: pass it as mr.` }
  if (issue) return issue.split(/[\s,]+/).map(w => (/^\d+$/.test(w) ? `#${w}` : w)).join(' ')
  if (mr) return mr
  return { error: 'Give mr (a merge request) or issue.' }
}

const LINK_DOC =
  'Link a GitLab merge request (mr) or issue to this session (gitlab.com or self-hosted, through glab), or change how a linked one behaves. Each kind of change is delivered as the user\'s settings or this link say: "always" wakes the session each time, "quiet" adds it to your next message, "off" says nothing. Merge request events: comment, approved, merged, closed, reopened, conflict, pipeline_failed, pipeline_succeeded. Issue events: comment, closed, reopened, labels, assignees, mr_linked. The answer lists what wakes this link, what is quiet, who is ignored and what happens once it is done; tell the user. Change delivery, ignored_users or unlink_when_done only when the user asks. Do not poll GitLab yourself for a linked MR or issue.'

const WAIT_DOC =
  'Add a one-time wake for one condition on a GitLab merge request (mr) or issue (links it if needed). It works whatever the delivery settings are and leaves them alone: the session is woken once when it is met, then the wake is gone. If it is already met, this returns that at once and nothing stays set. Merge request conditions: pipeline (the head pipeline of the current commit reaches a final status; status=failed or success for that result only), job (job_id finishes), comment (a new comment from someone not ignored; from=username for one person, even an ignored one, or @me), approved, merged, closed, reopened, conflict, deployed (target = a configured deploy target or a GitLab environment name; job = require one job of the target; fires only after the merge). Issue conditions: comment, closed, reopened, label (label = one label, action = added or removed; without label, any label change), assignees, mr_linked. If the user wants only one more wake for something set to "always", use gitlab_link with delivery "once" instead.'

/** The link changes a call asks for, or why they are wrong. */
function readChanges(i: {
  delivery?: Record<string, string>; ignored_users?: Record<string, unknown>; unlink_when_done?: unknown
}): LinkChanges | { error: string } {
  for (const [e, c] of Object.entries(i.delivery ?? {})) {
    if (!ALL_EVENTS.includes(e as EventName)) return { error: `Unknown event ${e}. Use ${ALL_EVENTS.join(', ')}.` }
    if (![...CHOICES, 'once', 'default'].includes(c as DeliveryChoice)) return { error: `delivery.${e} must be ${CHOICES.join(', ')}, once or default.` }
  }
  for (const [key, users] of Object.entries(i.ignored_users ?? {})) {
    const checked = checkIgnored({ [key]: users === 'default' ? [] : users })
    if ('error' in checked) return { error: `ignored_users: ${checked.error}.` }
  }
  // The engine may pass a boolean as text, the property allowing either.
  const given = i.unlink_when_done
  const u = given === 'true' ? true : given === 'false' ? false : given
  if (u !== undefined && u !== true && u !== false && u !== 'default') return { error: 'unlink_when_done must be true, false or default.' }
  return { delivery: i.delivery as LinkChanges['delivery'], ignored: i.ignored_users as LinkChanges['ignored'], unlinkWhenDone: u }
}

// The tools' work, apart from their hooks so each call can be logged.
async function gitlab_link($: EngineInterface, rt: Runtime, e: unknown): Promise<{ result: string } | { deny: string }> {
  const i = e as unknown as {
    mr?: string; issue?: string; delivery?: Record<string, string>; ignored_users?: Record<string, unknown>
    unlink_when_done?: boolean | 'default'
  }
  const changes = readChanges(i)
  if ('error' in changes) return { deny: changes.error }
  const target = targetOf(i)
  if (typeof target !== 'string') return { deny: target.error }
  const r = await linkAndCheck($, rt, target, changes)
  return 'error' in r ? { deny: r.error } : { result: r.text }
}

async function gitlab_wake_on($: EngineInterface, rt: Runtime, e: unknown): Promise<{ result: string } | { deny: string }> {
  const i = e as unknown as {
    mr?: string; issue?: string; condition: ArmKind; status?: 'any' | 'failed' | 'success'; job_id?: number
    from?: string; since?: string; target?: string; job?: string; label?: string; action?: 'added' | 'removed'
  }
  if (!KINDS.includes(i.condition)) return { deny: `Unknown condition ${i.condition}.` }
  if (i.status !== undefined && !['any', 'failed', 'success'].includes(i.status)) return { deny: 'status must be any, failed or success.' }
  if (i.condition === 'job' && !i.job_id) return { deny: 'job needs job_id.' }
  if (i.condition === 'deployed' && !i.target) return { deny: 'deployed needs target.' }
  if (i.since && Number.isNaN(Date.parse(i.since))) return { deny: `since is not a time: "${i.since}". Use ISO 8601.` }
  if (i.action !== undefined && i.action !== 'added' && i.action !== 'removed') return { deny: 'action must be added or removed.' }
  const where = targetOf(i)
  if (typeof where !== 'string') return { deny: where.error }
  const r = await linkAndCheck($, rt, where, {}, {
    kind: i.condition, status: i.status, jobId: i.job_id, from: i.from,
    since: i.since, target: i.target, job: i.job,
    ...(i.condition === 'label' ? { label: i.label?.trim() || undefined, action: i.label ? i.action ?? 'added' : undefined } : {}),
  })
  return 'error' in r ? { deny: r.error } : { result: r.text }
}

async function gitlab_cancel_wake($: EngineInterface, rt: Runtime, e: unknown): Promise<{ result: string } | { deny: string }> {
  const i = e as unknown as { mr?: string; issue?: string; wake_id?: string; condition?: string }
  const target = targetOf(i)
  if (typeof target !== 'string') return { deny: target.error }
  return { result: await unarm($, rt, target, i.wake_id, i.condition) }
}

async function gitlab_unlink($: EngineInterface, rt: Runtime, e: unknown): Promise<{ result: string } | { deny: string }> {
  const target = targetOf(e as unknown as { mr?: string; issue?: string })
  if (typeof target !== 'string') return { deny: target.error }
  return { result: await unlink($, rt, target) }
}

export const register: Register = (on, options) => {
  const rt = makeRuntime(options)

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'gitlab_link',
      isDeferred: false,
      description: LINK_DOC,
      inputSchema: {
        type: 'object',
        properties: {
          mr: mrProp,
          issue: issueProp,
          delivery: {
            type: 'object',
            description: 'This link\'s own delivery per event. "once": wake for the next change only (not one already there), then go back to the earlier choice ("quiet" if it was "always"). "default": use the settings.',
            properties: Object.fromEntries(ALL_EVENTS.map(e => [e, { type: 'string', enum: [...CHOICES, 'once', 'default'] }])),
            additionalProperties: false,
          },
          ignored_users: {
            type: 'object',
            description: `Users whose changes are ignored on this link, per key (${PERSON_EVENTS.join(', ')}); @me is glab's user. A list replaces the settings' list for that key ([] ignores nobody there); "default" goes back to the settings.`,
            properties: Object.fromEntries(PERSON_EVENTS.map(k => [k, { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string', enum: ['default'] }] }])),
            additionalProperties: false,
          },
          unlink_when_done: {
            description: 'Unlink once merged or closed and no one-time wake remains: true, false, or "default".',
            anyOf: [{ type: 'boolean' }, { type: 'string', enum: ['default'] }],
          },
        },
      },
    })
    await $.tool.register({
      name: 'gitlab_wake_on',
      isDeferred: false,
      description: WAIT_DOC,
      inputSchema: {
        type: 'object',
        properties: {
          mr: mrProp,
          issue: issueProp,
          condition: { type: 'string', enum: KINDS },
          status: { type: 'string', enum: ['any', 'failed', 'success'], description: 'pipeline: any final status (default), or failed or success only.' },
          job_id: { type: 'number', description: 'job: the job id.' },
          from: { type: 'string', description: 'comment: only this username.' },
          since: { type: 'string', description: 'comment: count comments after this ISO time (default: now).' },
          target: { type: 'string', description: 'deployed: the deploy target or environment.' },
          job: { type: 'string', description: 'deployed: require this one job of the target.' },
          label: { type: 'string', description: 'label (issues): this label only; without it, any label change.' },
          action: { type: 'string', enum: ['added', 'removed'], description: 'label: wake when it is added (default) or removed.' },
        },
        required: ['condition'],
      },
    })
    await $.tool.register({
      name: 'gitlab_cancel_wake',
      description: 'Cancel one-time wakes on a linked MR or issue: one by wake_id, all of one condition, or all. A short reference (#45, !12, traderos#45) is matched against what is linked first, whatever repository the session is in.',
      inputSchema: {
        type: 'object',
        properties: { mr: mrProp, issue: issueProp, wake_id: { type: 'string' }, condition: { type: 'string', enum: KINDS } },
      },
    })
    await $.tool.register({
      name: 'gitlab_unlink',
      description: 'Unlink MRs or issues from this session; their one-time wakes go with them. A short reference (#45, !12, traderos#45) is matched against what is linked first, whatever repository the session is in. mr "all" (or "*") unlinks everything.',
      inputSchema: {
        type: 'object',
        properties: {
          mr: { type: 'string', description: 'A merge request (URL, group/project!123, project!123, !123), several split by spaces, or "all".' },
          issue: { type: 'string', description: 'An issue (URL, group/project#45, project#45, #45 or 45), or several split by spaces.' },
        },
      },
    })
    await $.tool.register({
      name: 'gitlab_list_links',
      description: "List this session's linked MRs and issues, their status, how each behaves, their one-time wakes and any GitLab outage.",
      inputSchema: { type: 'object', properties: {} },
    })
    await $.command.register({
      name: 'gitlab-link',
      description: 'Link a GitLab MR or issue to this session, or list what is linked',
      argumentHint: '[MR or issue url | group/project!123 | project#45 | !123 | #45]',
    })
    await $.command.register({
      name: 'gitlab-unlink',
      description: 'Unlink GitLab MRs or issues from this session, or all of them',
      argumentHint: '<all | MR or issue url | project!123 | project#45 | !123 | #45 ...>',
    })
    await $.command.register({
      name: 'gitlab-link-settings',
      description: "List or change gitlab-link's settings (works in the desktop app, which has no menu for them)",
      argumentHint: '[name=value ...]',
    })
    rt.sessionKey = (await $.session.info()).transcriptPath
    await startLog($, options, rt.sessionKey)
    log.info(`loaded: version ${(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).then(t => JSON.parse(t).version as string).catch(() => '?'))}`, { options })
    await restore($, rt.sessionKey)
    $.clock.every(TICK_MS, () => tick($, rt))
    return next(e)
  })

  on('tool.run', tool('gitlab_link'), async ($, e) => {
    logAsked('gitlab_link', e)
    return answered($, 'gitlab_link', await gitlab_link($, rt, e))
  })

  on('tool.run', tool('gitlab_wake_on'), async ($, e) => {
    logAsked('gitlab_wake_on', e)
    return answered($, 'gitlab_wake_on', await gitlab_wake_on($, rt, e))
  })

  on('tool.run', tool('gitlab_cancel_wake'), async ($, e) => {
    logAsked('gitlab_cancel_wake', e)
    return answered($, 'gitlab_cancel_wake', await gitlab_cancel_wake($, rt, e))
  })

  on('tool.run', tool('gitlab_unlink'), async ($, e) => {
    logAsked('gitlab_unlink', e)
    return answered($, 'gitlab_unlink', await gitlab_unlink($, rt, e))
  })

  on('tool.run', tool('gitlab_list_links'), async ($, e) => {
    logAsked('gitlab_list_links', e)
    return answered($, 'gitlab_list_links', { result: await listText($, rt) })
  })

  on('command.run', { command: 'gitlab-link' }, async ($, e) => {
    logAsked('/gitlab-link', e)
    if (!e.args.trim()) return answered($, '/gitlab-link', { text: await listText($, rt) })
    const r = await linkAndCheck($, rt, e.args, {}, undefined, true)
    return answered($, '/gitlab-link', { text: 'error' in r ? r.error : r.text })
  })

  on('command.run', { command: 'gitlab-link-settings' }, async ($, e) => {
    logAsked('/gitlab-link-settings', e)
    return answered($, '/gitlab-link-settings', { text: await settingsText($, P, e.args) })
  })

  on('command.run', { command: 'gitlab-unlink' }, async ($, e) => {
    logAsked('/gitlab-unlink', e)
    return answered($, '/gitlab-unlink', { text: await unlink($, rt, e.args) })
  })

  // Hold wakes while the main loop runs a turn, so they arrive as one.
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      rt.isBusy = true
      rt.mainTurn = e.turnId
      log.debug('turn started')
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.turnId === rt.mainTurn) {
      rt.isBusy = false
      rt.mainTurn = null
      log.debug('turn complete')
      await deliver($, rt)
      await flushLog($)
    }
    return done
  })

  // Quiet changes ride along on the next prompt, whoever starts it.
  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    if ((await read($, quiet)).length === 0) return next(e)
    let lines: string[] = []
    await update($, quiet, l => {
      lines = l
      return []
    })
    await save($, rt.sessionKey)
    log.info(`quiet changes added to the next message: ${lines.length}`)
    return next({ ...e, context: [...(e.context ?? []), quietText(lines)] })
  })

  // A wake is a plugin prompt the chat shows as a message row: draw only the part
  // written for the person. The terminal's ctrl+o shows all. The desktop app marks
  // every row expanded, so it is shortened there regardless.
  on('ui.render', { component: 'UserMessage' }, async (_$, e, next) => {
    const o = e.props.origin
    const isOurs = o.kind === 'plugin' && o.name === 'gitlab-link'
    if (!isOurs || (e.props.isExpanded && e.surface !== 'desktop')) return next(e)
    const text = wakeRow(e.props.text, e.surface === 'desktop')
    return text === null ? next(e) : next({ ...e, props: { ...e.props, text } })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const all = Object.values(await read($, links))
    const hs = Object.entries(await read($, health))
    if (e.props.hasSurvey || (all.length === 0 && hs.length === 0)) return next(e)
    const { Box, Link, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    return (
      <Box flexDirection="column">
        {all.map(l => <Text dimColor><Link href={pageOf(l)}>{shortName(l)}</Link>{` · ${linkState(l)}`}</Text>)}
        {hs.map(([host, h]) => <Text color="warning">{outageLine(host, h, now)}</Text>)}
      </Box>
    )
  })
}
