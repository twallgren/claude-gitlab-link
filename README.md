<img src=".claude-plugin/icon.png" alt="" width="96" align="right">

# gitlab-link

**Hand a merge request to Claude and get on with something else.** gitlab-link watches GitLab merge requests and issues for a Claude Code session and wakes the session when something happens that it should act on: a pipeline fails, a reviewer comments, the MR merges, a deploy finishes. Claude picks up from there, reading the failed job, answering the review or starting the next step, without you passing anything along.

It works with gitlab.com and self-hosted GitLab.

## What it's for

- **Fixing CI without watching it.** *"Push this and fix the pipeline if it fails."* The session is woken when the pipeline finishes, with the failed jobs named.
- **Answering review.** A reviewer's comment wakes the session with its text, so Claude can work on it while you're away.
- **Chaining steps across a merge.** *"When !42 is deployed to production, run the smoke test."*
- **Following an issue.** Hear when it's commented on, closed, relabelled or gets a merge request.

## Why not just ask Claude to check?

Without it, Claude either polls GitLab, spending a paid model turn on every check and tying up the session while it does, or never hears about the change at all. Claude Code's built-in pull-request integration is GitHub-only, and the GitLab plugin in Anthropic's directory only answers when the model asks.

gitlab-link does the checking itself, inside Claude Code, and costs no model tokens until something you care about happens. You decide what that is: each kind of change can wake the session, wait quietly for your next message, or be dropped, and your own actions are left out by default. Everything one check finds arrives in one wake, and a band above the prompt shows each link where the app draws it, its name a link to its page.

## Quick start

1. Install [glab](https://gitlab.com/gitlab-org/cli) 1.79 or later and log in to your GitLab: `glab auth login --hostname gitlab.example.com`.
2. Install the mod (see [Install](#install)).
3. In a session, ask Claude to link an MR and set a wake on it, for example: *"Link !42 and wake me when its pipeline finishes."* Claude calls `gitlab_link` and `gitlab_wake_on`, which answer with the MR's status:

   ```
   app!42 · opened · pipeline running · wakes on: pipeline
     Add the export button https://gitlab.example.com/group/app/-/merge_requests/42
     wakes you for: comments, approvals, merged, closed without merging, reopened, merge conflict, pipeline failed
     added to your next message: pipeline succeeded
     off: nothing
     ignored users (@me is glab's user): all: @me
     once merged or closed: unlinks when no one-time wake remains, and reports nothing after that
     one-time wake a1x9k2: pipeline (since 2026-11-25T21:24:15.905Z)
   ```

4. Carry on, or leave the session idle. When the pipeline finishes, the session wakes with a turn like this. It shows in the conversation as a message from the plugin, drawn as its first line only, which is written for you. In the terminal, ctrl+o shows the rest, written for Claude. The desktop app has no way to expand it, so when one wake carries several events, it lists each of them under the first line. The full message is:

   ```
   Automatic GitLab update, not typed by you: app!42: pipeline #1234 failed (failed jobs: test:unit).

   <gitlab-mr-event>
   From the gitlab-link mod: a one-time wake fired, or something happened that is set to wake you.
   - app!42: pipeline #1234 failed (failed jobs: test:unit) https://gitlab.example.com/group/app/-/pipelines/1234
   No one-time wakes remain.
   </gitlab-mr-event>
   ```

You can also link from the prompt yourself: `/gitlab-link <MR or issue>` links one, and `/gitlab-link` with no argument lists the links.

## Install

Requires [glab](https://gitlab.com/gitlab-org/cli) 1.79 or later, installed and logged in to each GitLab host you use. Built and tested on Claude Code 2.1.330. Mods are a new part of Claude Code, so a later release may need an update.

At the prompt of a Claude Code terminal session:

```
/plugin install gitlab-link --marketplace twallgren/claude-gitlab-link
```

Answer `y` to add the marketplace, pick a scope (user scope loads the mod in every session), and set any options on the screen that follows. From a shell instead:

```bash
claude plugin install gitlab-link --marketplace twallgren/claude-gitlab-link
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `twallgren/claude-gitlab-link`, then **Add plugin**.

### Update and uninstall

```bash
claude plugin marketplace update claude-gitlab-link
claude plugin update gitlab-link@claude-gitlab-link
```

The first line fetches the latest version from GitHub; the second installs it. Restart the session to load the update. To remove the mod:

```bash
claude plugin uninstall gitlab-link@claude-gitlab-link
```

## Use

The model gets these tools; people get `/gitlab-link [MR or issue]`, `/gitlab-unlink <MR or issue, several, or all>` and [`/gitlab-link-settings`](#settings).

An MR can be named by its URL, as `group/project!123`, or as `!123` for the session's own repository. An issue is named the same way with `#`: its URL (`/-/issues/45` or `/-/work_items/45`), `group/project#45` or `#45`; the tools take it as `issue` in place of `mr`. Outside a repository, `group/project!123` uses the host in `GITLAB_HOST` when it is set (as glab does), else the one host glab is logged in to; with several hosts and no `GITLAB_HOST`, give the URL.

Set `defaultGroup` (for example `61c`) and a project can be named without its group: `801built#40` means `61c/801built#40`. Set `defaultProject` (`61c/traderos`, or `traderos` with a default group) and `#45` or `!12` means that project when the session is not in a GitLab repository; inside one, its own project still wins.

| Tool | What it does |
| --- | --- |
| `gitlab_link` | Links an MR or issue and returns its status and how it behaves. On one already linked, changes its delivery, ignored users or unlinking. |
| `gitlab_wake_on` | Adds a one-time wake for one condition. It leaves your delivery choices alone. If the condition is already met, the tool says so at once. |
| `gitlab_cancel_wake` | Cancels a one-time wake by id, all of one kind, or all. Takes the same short references as `gitlab_unlink`. |
| `gitlab_unlink` | Unlinks an MR or issue, several at once, or `all` (`*`). A short reference such as `#1008` or `traderos#1008` is matched against what is linked, so it works from any folder. Its one-time wakes, and any change found but not yet delivered, go with it. |
| `gitlab_list_links` | Lists the links, how each behaves, their one-time wakes and any outage. |

To change something for one MR or issue, ask Claude: *"don't wake me for comments on this one"*, *"wake me just once more for a comment"*, *"keep it linked after it merges"*. Claude calls `gitlab_link` again on the linked one, which changes only what you asked for; there is no need to unlink first, and its one-time wakes and what it has already reported are kept. Setting an event back to `default` returns it to your settings.

### Delivery

Each kind of change has a default in the [settings](#settings), used for every linked MR or issue unless you change it for a specific one.

| Choice | What happens |
| --- | --- |
| **Always wake** (`always`) | Wakes the session each time. |
| **Quiet** (`quiet`) | Added to your next message, without waking. |
| **Off** (`off`) | Nothing. |
| **Wake once** (`once`) | For a specific MR or issue only. Wakes for the next change (not one already there), then goes back to the earlier choice; if that was "always", it becomes "quiet". |

Whatever the choice, a one-time wake (`gitlab_wake_on`) wakes you once when its condition is met.

| Event | Default |
| --- | --- |
| `comment`: a new comment | always |
| `approved`: someone approves | always |
| `merged` | always |
| `closed`: closed without merging | always |
| `reopened` | always |
| `conflict`: a merge conflict appears | always |
| `pipeline_failed`: the head pipeline fails (the wake names the failed jobs) | always |
| `pipeline_succeeded`: the head pipeline succeeds | quiet |

A pipeline's other status changes, such as starting to run, are added quietly unless both pipeline events are off. What is already true when an MR is linked, such as a pipeline that has already failed, shows in its status but is not delivered.

### Ignored users

The `ignoredUsers` setting says whose changes you don't want to hear about. `@me` is the account glab uses, and the default is `{"all":["@me"]}`: your own comments and actions are left out.

```json
{
  "all": ["@me"],
  "comment": ["renovate-bot"],
  "merged": ["release-bot"]
}
```

The keys are `all`, `comment`, `approved`, `merged`, `closed`, `reopened`, `labels`, `assignees` and `mr_linked`. A user is ignored for an event when listed under `all` or under that event. A specific MR or issue can have its own lists; each replaces the default list under the same key. To hear when you merge but not your own comments, use `{"all":[],"comment":["@me"]}`.

- An ignored change neither wakes you nor is added quietly. Pipelines and conflicts are never ignored, even when your push caused them.
- A one-time wake for a state (`merged`, `approved`, `closed`, `reopened`) fires whoever did it. A `comment` wake skips ignored users unless it names one with `from`.
- If GitLab doesn't say who made a change, it is delivered.
- If you and your session share one account, GitLab can't tell you apart.

### One-time wakes

| Condition | Fires when |
| --- | --- |
| `pipeline` | The head pipeline of the current commit reaches a final status. `status: failed` or `success` limits it to that result, and the wake ends quietly on another. |
| `job` | Job `job_id` finishes. |
| `comment` | Someone not ignored comments. `from` limits it to one person. |
| `approved` | The MR is approved by at least one person (and by enough people where approvals are required). |
| `merged` | The MR is merged. |
| `closed` | The MR is closed without merging. |
| `reopened` | A closed MR is reopened. |
| `conflict` | A merge conflict appears. |
| `deployed` | A deploy containing the MR's merge (or squash) commit finishes, with success, failure or cancellation. It fires only after the merge. A success wins over an earlier failure. A failure waits while a newer deploy is running, and once reported isn't reported again: add the wake again for the retry. |

A one-time wake that can no longer fire, such as `approved` on a closed MR, is removed and reported in one wake. So is one GitLab refuses to answer, such as a job id that doesn't exist or deployments glab's user may not read; the host's other checks carry on.

### Issues

A linked issue works like an MR, with its own events and its own default delivery settings (`issueComment` … `issueMrLinked`):

| Event | Default |
| --- | --- |
| `comment`: a new comment | always |
| `closed` | always |
| `reopened` | always |
| `labels`: labels added or removed | quiet |
| `assignees`: assignees added or removed | quiet |
| `mr_linked`: a merge request is linked to the issue | quiet |

Each line names who made the change, so the ignored-user lists apply; `labels`, `assignees` and `mr_linked` are keys there too. For `mr_linked`, the person is whoever opened the merge request; it covers any merge request GitLab lists as related, including one that only mentions the issue, and costs one extra request per check while it isn't off. If GitLab can't say who made a label or assignee change after a few checks, it is delivered without a name. A moved issue is reported as moved and closed here.

One-time wakes on an issue: `comment`, `closed`, `reopened`, `label` (with `label` set, that label being added, or removed with `action: removed`; without it, any label change), `assignees` and `mr_linked`.

**Unlink issues after close** (`issueUnlinkWhenClosed`, on by default) works like the MR setting below.

### After a merge or close

With **Unlink after merge or close** on (the default), a merged or closed MR is unlinked once no one-time wake remains, even if events are set to "always", and nothing later on it is reported. So "always" for `reopened`, or for comments after a merge, needs a one-time wake or this setting off. With it off, the MR stays linked until you unlink it. You can change it for a specific MR before it is unlinked, or link the MR again with it off.

If its comments or approvals can't be read just then, it stays linked for a few more checks, then says what it couldn't read.

This applies to an MR or issue that finishes while linked. One that is already merged or closed when you link it stays linked, and the answer says so: unlink it yourself when you are done. If it is reopened, the setting applies again.

A merged or closed MR that stays linked with no one-time wake on it is checked less often, so a reopening or a comment can take that long to show. While a one-time wake or a "once" choice is pending, it is checked at the normal rate.

### Deploy targets

`deployed` takes a `target`:

- **An environment name.** For projects whose deploy jobs declare `environment:`, the target is just that name, such as `production`. It is read from GitLab's deployments API and needs no setup.
- **A named group of jobs.** For projects that don't declare environments, define the targets in the `deployTargets` setting. The target fires when any of its jobs finishes in a branch pipeline that contains the commit. `job` on the condition requires one particular job, and `notes` adds a line to the wake for a job.

```json
{
  "group/project": {
    "web": { "jobs": ["deploy:web"] },
    "workers": {
      "jobs": ["deploy:workers", "deploy:workers-and-restart"],
      "branch": "main",
      "notes": { "deploy:workers": "no restart: running workers keep the old code" }
    }
  }
}
```

### When GitLab is unreachable

- Retries back off from 1 minute up to 10, and the band shows the outage.
- Nothing is lost. Each check compares GitLab with the last state it read, so the first check after recovery catches up on everything.
- If a one-time wake is pending, the session gets one wake once the outage has lasted an hour.
- A rejected glab login, or a missing or outdated glab, sends you a desktop notification instead of waking the session, since only you can fix those.
- An outage is a host that stops answering. When one MR's checks fail while the host still answers, only that MR is retried less often, it shows `checks failing`, and a session with a one-time wake on it is woken once if that lasts an hour.
- An MR that returns 404 is unlinked, once a second request confirms glab's login still works. One that returns 403 stays linked and the session is told once.

## Settings

Run `/gitlab-link-settings` to list them with their current values, and `/gitlab-link-settings name=value` to change one (several at once: `a=1 b=2`). This works everywhere, including the desktop app, whose plugin page has no settings menu. In the terminal, `/config` lists them too, with a picker for each delivery setting. They are stored under `pluginConfigs["gitlab-link@claude-gitlab-link"].options` in `~/.claude/settings.json`.

| Setting | Default | What it sets |
| --- | --- | --- |
| `checkSecondsOpen` | 60 | Seconds between checks of a linked open MR or issue. |
| `checkSecondsFinished` | 300 | Seconds between checks of a merged or closed MR, or a closed issue, kept linked with no one-time wake or "once" choice pending. |
| `retryMaxSeconds` | 600 | The longest wait between retries while GitLab is unreachable. |
| `outageWakeAfterMinutes` | 60 | How long an outage lasts before the one wake (only while a one-time wake is pending). |
| `mrComment`, `mrApproved`, `mrMerged`, `mrClosed`, `mrReopened`, `mrConflict`, `mrPipelineFailed` | `always` | Default [delivery](#delivery) of each event: `always`, `quiet` or `off`. |
| `mrPipelineSucceeded` | `quiet` | The same, for a successful pipeline. |
| `mrUnlinkWhenDone` | `true` | [Unlink after merge or close](#after-a-merge-or-close). |
| `ignoredUsers` | `{"all":["@me"]}` | Whose changes to [ignore](#ignored-users). |
| `issueComment`, `issueClosed`, `issueReopened` | `always` | Default delivery of each [issue](#issues) event. |
| `issueLabels`, `issueAssignees`, `issueMrLinked` | `quiet` | The same. |
| `issueUnlinkWhenClosed` | `true` | Unlink a closed issue once no one-time wake remains. |
| `deployTargets` | `{}` | Named deploy targets per project, as JSON (see above). |
| `glabPath` | `glab` | The glab executable. Left as `glab`, `/opt/homebrew/bin` and `/usr/local/bin` are tried too. |
| `defaultGroup` | *(empty)* | The group for a project named without one (`801built#40`). |
| `defaultProject` | *(empty)* | The project for `#45` or `!12` outside a GitLab repository: `group/project`, or just the project with `defaultGroup`. |
| `logLevel` | `info` | How much the [activity log](#activity-log) records: `off`, `error`, `info` or `debug`. |
| `logMaxKB` | `1024` | Size at which a session's log rolls over (up to 4000). |
| `logKeepDays` | `14` | Delete a session's log after this many days with no writes. `0` keeps them. |
| `logFolder` | *(empty)* | Where logs go. Empty means `~/.claude/plugins/data/gitlab-link/logs`. |

### Activity log

Each session writes what the mod did to its own [JSON Lines](https://jsonlines.org) file, named after the session's id. When something doesn't behave as you expect, ask Claude to read it: *"check the gitlab-link log for why #1008 didn't wake me"*. `gitlab_list_links` and `/gitlab-link` end with the file's path.

Each line has a time (`t`), a `level`, the MR or issue it concerns (`link`) where there is one, and a message (`msg`), with any details beside them. What each level records:

- **error:** failed checks, outages and a wake the engine wouldn't take.
- **info** (the default): also every tool call and command with its input and answer, every change found and what was done with it (`wake queued`, `quiet`, or `not delivered` with the reason: the event is off, or who made it is ignored), wakes sent, and unlinks.
- **debug:** also every GitLab request with its result and time, each check that found nothing, and wakes held while a turn runs.

When a log passes `logMaxKB` it is copied to `<session>.1.jsonl` (replacing the older one) and a new file starts, so a session keeps at most twice that. Logs with no writes for `logKeepDays` are deleted when a session starts, on Claude Code versions that let a mod delete files (2.1.335 does; on older ones they stay). The log holds what the mod saw, including comment text and usernames from GitLab, so treat it like the session's transcript.

## Troubleshooting

If glab is missing, too old or not logged in, linking and adding a one-time wake are refused with the steps to fix it, and nothing is left linked. Claude passes those steps on, and can offer to install glab. Logging in is yours to do, because it uses your token. If a login fails later, for example because a token expired, checks pause without waking the session. The band shows the fix command, and Claude is told on its next turn.

- **glab not found.** The desktop app often starts without your shell's `PATH`. Install glab (`brew install glab` on macOS), or set `glabPath` to its full path (`which glab`).
- **Not logged in, or login rejected.** Run `glab auth login --hostname <host>`, then `glab auth status`. For a host with a port, keep the port: `glab auth login --hostname gitlab.example.com:8443`.
- **A link never updates.** Ask for `gitlab_list_links` or run `/gitlab-link`. Its last line shows how many times the mod has loaded in this session, when it last ran a check, and its last error, and its last line gives the [activity log](#activity-log)'s path: ask Claude to read it. An outage is listed with its cause, and the band above the prompt shows it too.
- **The MR can't be found.** glab's user needs access to the project. An MR that returns 404 is unlinked.

## Privacy and cost

- The mod talks only to your GitLab hosts, through glab, with glab's own login. It holds no token and sends nothing anywhere else. The [activity log](#activity-log) stays on your machine.
- Checking costs no model tokens. Each wake is one model turn, billed like any other, so a busy MR with the default settings can add up. Set noisy events to quiet.
- Each linked open MR costs an extra request per check to read its approvals, unless approvals are off.
- Comments wake the session by default, and their text goes into its context, in a wake or quietly on the next turn. It is kept to one line and marked as the commenter's words, not an instruction from you. Anyone who can comment on a linked MR can therefore wake your session and put text in its context. On a public project, consider setting comments to quiet or off.
- Each session's links, their choices and their one-time wakes are saved in Claude Code's local plugin store, so they survive a restart of the plugin or the session, and are pruned 14 days after a session last saved them.

## Compatibility

Tested live against a self-hosted GitLab and gitlab.com. On gitlab.com, `deployed` has been tested live with environment targets. Merged-results and merge-train pipelines are covered by tests only. Reports are welcome.

## Developing

```bash
git clone https://github.com/twallgren/claude-gitlab-link
cd claude-gitlab-link
claude --plugin-dir .            # run a session with the mod loaded from this folder
claude plugin validate .         # check the manifest and hooks module
claude plugin test .             # run tests/ (GitLab is faked; no network)
```

The hooks module is `hooks/register.tsx`, which wires the events. The checking loop is in `hooks/runtime.ts`, one MR's or issue's check in `hooks/check.ts`, the delivery rules in `hooks/delivery.ts`, `/gitlab-link-settings` in `hooks/settings.ts`, the activity log in `hooks/log.ts`, and the GitLab calls in `hooks/glab.ts`.

## Issues and contributing

Bug reports and pull requests are welcome at [github.com/twallgren/claude-gitlab-link/issues](https://github.com/twallgren/claude-gitlab-link/issues). Please include your Claude Code version (`claude --version`) and whether your GitLab is gitlab.com or self-hosted.

## What it can't do

- It polls rather than using webhooks, because GitLab can't reach most laptops.
- It runs only while the session's Claude Code process does. The desktop app stops idle sessions' processes when too many are open or memory is short, and while one is stopped nothing checks GitLab and nothing can wake it. Links and one-time wakes are saved, so the first check after the session resumes (when you or another session send it a message) catches up on everything that happened meanwhile.
- It can't add to the desktop app's built-in pull-request features, which are GitHub-only.
- It never approves, merges or runs jobs. The session does those with glab.

## License

MIT. See [LICENSE](LICENSE).
