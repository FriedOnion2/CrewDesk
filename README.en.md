[简体中文](README.md) | English

<p align="center"><img src="build/icons/128.png" width="96" alt=""></p>
<h1 align="center">CrewDesk <sub>群匠</sub></h1>

<p align="center">
  Pull a few AIs into one group chat and be the editor-in-chief.<br>
  <b>Claude Code</b>, <b>Codex</b> and <b>Antigravity</b> on your machine, plus <b>any vendor's API model</b> you import (DeepSeek, Kimi, Qwen, GLM, OpenRouter, your own gateway…),<br>
  divide the work, discuss and deliver in the same group. You see every member's process and output, and can steer, approve, merge or hit emergency stop at any time.
</p>

<p align="center">
  <a href="https://github.com/FriedOnion2/CrewDesk/releases/latest"><b>Download for Windows</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#importing-api-models">Importing API models</a> ·
  <a href="#running-from-source">Running from source</a>
</p>

> The interface is available in Chinese and English. Switch it with **中 / EN** in the sidebar footer, next to Appearance.

![Main view: members work on their own, and every step shows up in the group](docs/screenshots/01-主线-暗色.png)

## What problem it solves

When you code with several AIs at once, you usually end up copy-pasting between terminals: have A write something, paste A's output to B for review, then paste B's comments back to A. CrewDesk turns that into a group chat:

- **Everyone talks in one group.** Members can @ each other; you just watch, steer and make the call.
- **Changes never slip into your project quietly.** In git mode, each coding member works on its own branch and hands in a diff card at the end of every turn. **Nothing reaches the main branch until you click Merge.**
- **No member loses any capability.** CLI members bring the plugins, MCP servers, skills and subagents you installed in that CLI; anything that needs your approval becomes an approval card in the group.
- **Any provider can join, and each can send several members.** Every member has its own model, reasoning effort, role and permissions.

## Features

| | |
|---|---|
| **Groups and members** | New-group wizard: pick a folder → add members → write the goal → choose how work is assigned. Members are named "Vendor-Model" by default (e.g. `Anthropic-Opus`, `OpenAI-Astra`, `DeepSeek-Chat`) and can be renamed. On a member card you can change the model, effort, roles and permissions, interrupt or remove the member, or save it as a member card to add again next time |
| **[Publication figures](docs/figures.md)** | Preview static Diagram Design figures, [assemble panels, verify sources and reproduce plots](docs/quality.md), and export SVG, PDF or 300/600 dpi PNG at print width. |
| **[Team research](docs/research.md)** | Collaboration → Skills → agent-reach → Team research. Search PubMed, Europe PMC, public sites and GitHub. Cross-check citation metadata. Share excerpts within a topic. New network requests by members require desktop approval. |
| **[Shared project graph](docs/graph.md)** | Collaboration → Graph. Use local Graphify to index code and Markdown, inspect symbols, incoming and outgoing relationships, and directed paths. Assign Graphify to members with group tools to share matching snapshots. |
| **[Skill center](docs/skills.md)** | Open Collaboration → Skills to scan local user skills, check availability and assign by group, role or individual member. Members with group tools can request one page at a time. Changes to SKILL.md require confirmation before further reads. This does not restrict native CLI access. |
| **Multiple roles per member** | Ten built-in roles (host, architect, implementer, reviewer, tester, researcher, UI QA, writer, devil's advocate, advisor) plus custom roles. One member can hold several at once, e.g. "architect + reviewer". Permissions follow the highest recommendation among its roles, and raising them requires your confirmation |
| **@ to assign** | `@name`, `@provider` (e.g. `@Codex`), `@everyone`; with no @, the message goes to the host. When a member only needs to inform someone or acknowledge receipt, it uses the cc field of post_message: the recipient sees it but isn't woken, which saves a turn. If every member the host @-mentioned stays silent (replies only `[不发言]`), the host isn't woken again for nothing. AI-to-AI @ chains have a hop limit (3 by default for new groups); an @ over the limit isn't dropped but retried once after the chain has been quiet for 90 seconds (once per person per chain). "Wake now" next to the notice wakes them right away, including ones that were already given up on. An @ inside a code block or quote doesn't count. Several queued @s on the same chain are merged into one turn, and messages already seen aren't run again |
| **Custom ACP agents** | Enter a launch command in Models & providers to bring any local tool that speaks the Agent Client Protocol (Gemini CLI, Qwen Code, OpenCode, Goose…) into the group. "Test launch" only does the handshake and reads capabilities and models: no prompt is sent and no quota is spent. Tools without HTTP MCP support are flagged as unable to use the group chat tools. Members with workspace write access use the tool's "auto-accept edits" mode; a mode that skips approvals is never chosen |
| **Phone approvals** | Turn on Phone approvals in the sidebar, then scan the QR code with a phone on the same Wi-Fi to approve / deny member requests, confirm / withdraw assignment proposals, or emergency-stop a group. Every action leaves a "(Phone) …" entry in the group. Off by default; only LAN devices are accepted, the link carries a random token, and too many wrong guesses lock it for 10 minutes. It turns itself off after 1–24 hours, and you can regenerate the link at any time to invalidate the old one. Merging code and adopting conclusions still has to be done on the computer. This is plain HTTP on your LAN, so only turn it on in networks you trust |
| **Hand off** | "Hand off to…" in the member card menu passes the member's task to another member. You can ask it to write handoff notes first (how far it got, what's left, which files it changed), or write one line yourself and hand off immediately. When both are coding members, the new owner merges the previous member's branch into its own before starting. Members can also hand off on their own with the hand_off tool |
| **Delivery receipts** | Under every @ you see how far each mentioned member has got: queued, working, replied, handled, didn't finish, not woken, cancelled |
| **Search the group** | Magnifier in the top bar or Ctrl+F: search messages, process logs, cards and system notices across all topics by keywords (space-separated, all must match) or `#number`, optionally limited to one member. Click a result to jump to it with a brief highlight |
| **Usage** | Member cards show today's and total tokens and turns separately; the top of the member column shows the group's total for today, and hovering it lists every member by usage, highest first |
| **Staying quiet** | A member that was woken along the way and really has nothing to add ends with just `[不发言]` ("pass"), and the app doesn't post anything on its behalf |
| **Live writing** | While a member writes a group message, the text appears in the bubble as it's typed (Claude and API members; the Codex and Antigravity protocols don't expose half-written group messages). While it's thinking, you see what it's thinking (all four). Process chatter that won't be posted to the group is shown separately in gray |
| **Local config changed** | For members that carry your local config (Codex's ~/.codex/AGENTS.md and config.toml, Claude's ~/.claude/CLAUDE.md and settings.json): if those files change after the session starts, the member card flags it, the group gets one reminder when the member next runs, and clicking "New session" picks up the change |
| **Needs you** | One button in the top bar gathers everything waiting on your decision: approvals, assignment proposals, diff cards to merge, discussion conclusions to adopt. You can approve, assign, merge and adopt right there |
| **Results** | "Results" in the right panel lists, by day, what this group has actually landed: finished tasks, changes merged into the main branch, files changed directly in no-repo mode, adopted discussion conclusions, with totals at the top. Click an entry to jump back to it in the group |
| **Files** | "Files" in the right panel: artifacts shared by members, attachments you uploaded, and the project tree. Text, Markdown and images preview in the app; you can copy the path, show it in Explorer or quote it into the input box |
| **Three ways to assign** | I assign by hand / host proposes, I confirm / host assigns directly. The host breaks work into tasks, creates task cards and assigns them to suitable members |
| **Diff cards and merging** | At the end of each turn, changes are auto-committed to the member's branch and a card is posted. Before merging, a trial merge flags conflicts and files outside the member's scope; you can also choose not to merge |
| **Review changes** | Click "Review changes" on a diff card: changed files are listed by folder on the left (conflicts and out-of-scope files are marked), with the changes hunk by hunk on the right. Leave a comment on any hunk with a problem, then @ them all back to the member in one click; each comment automatically includes the file, line numbers and an excerpt of that hunk. If the diff on the card was truncated, the full diff is fetched from the branch |
| **No-repo mode** | For folders where you don't want git, members edit files directly |
| **Three permission levels** | Read-only / Write workspace / Write + command approval. Switching roles never raises permissions quietly |
| **Discussion mode** | `/discuss <question>` (or `/讨论`) starts a multi-round discussion (members take turns or speak at the same time). It ends early once there's consensus, and the host writes a conclusion (consensus, disagreements, reasoning, proposed decision); you click "Adopt into SPEC" |
| **Steer** | `/steer @name <message>` (or `/插话`): slip a message into a member's current turn while it's working, without interrupting and restarting; the host can steer members the same way with its `steer_member` tool |
| **DMs and topics** | Click "DM" on a member card to open a topic with just you and that member; it replies without an @. Members are told who can see the topic they were woken in. Their post_message goes to the current topic by default, and to 主线 (Main) when everyone should see it (or when you tell them to); the DM gets a line saying where it went. An @ to a member who isn't in the topic doesn't wake it, and both the member and you get a notice |
| **Task board** | Task cards with owner, acceptance criteria and status. New groups with a host wake the host by default when a member finishes or gets stuck. A task's scope only applies while the task is in progress; members with no declared scope (the whole repo) are left out of overlap warnings, which only fire when two explicitly declared scopes overlap |
| **Work time zone** | Set per group in "Collaboration → Working style" (e.g. Beijing time). ⏰ times members schedule to come back and the return times on member cards are shown in it; every wake prompt includes "now" in this time zone and in local time, so members don't have to convert. If unset, the local time zone is used |
| **Team presets** | In step 2 of New group, "Use a team preset…" adds a whole team with models, roles and permissions already set; you can still edit each member. Two bioinformatics studios are built in: standard with 8 members (Opus lead and pipeline, Sonnet figures and delivery, Astra algorithms and independent audit, Neon visuals and research) and lite with 4 (lead, pipeline, figures, visuals). Hand-offs go through outputs/manifest/, and the audit runs in two phases and never writes. The role library has five matching roles |
| **SPEC.md** | The group goal and adopted decisions are written to SPEC.md in the project and included every time a member is woken |
| **Guardrails** | Emergency stop (interrupts everyone, clears queues, denies pending approvals, turns off auto-approve, freezes the group); per-turn timeout (measured by inactivity: a member is interrupted only after this long with no output and no tool calls, and long-running commands don't count; one that keeps working can run up to 3× the limit; time spent waiting for your approval doesn't count, up to two extra hours); a cap on concurrently running members per provider (1–3). You can pause a member and cancel its queued wakes one by one. When a CLI reports the vendor as busy, overloaded, rate-limited or disconnected, the turn is retried automatically up to twice, but only if it hadn't started acting yet or had only read things up to the error (no messages posted, no files changed, only read-only commands run); a turn that already ran a command that changes things is never silently rerun |
| **Auto-approve all approvals** | A dangerous switch in group settings, off by default: commands, network access, external tools and request_approval from coding members are approved by the app directly, each one logged (secrets in commands are masked). Requests from read-only members still wait for you |
| **Attachments** | Drag files or images into the group and members can read them. The input box can capture this window in one click and send it to members, so a read-only UI QA member can see the interface (API members only get the path, not the image) |
| **One-click updates** | Click the version at the top left to check GitHub, or use the launch notification. Choose **Update now** and keep working. CrewDesk restarts once all groups are idle and keeps your data and settings. Older Claude Code installations get a separate `claude update` reminder. |
| **Light / dark** | Follow the system or switch manually |
| **中文 / English** | The interface supports Chinese and English; switch with **中 / EN** in the sidebar footer, next to Appearance |

<table>
  <tr>
    <td><img src="docs/screenshots/02-diff与审批-亮色.png" alt="Diff card and approval card"></td>
    <td><img src="docs/screenshots/04-讨论话题-亮色.png" alt="Discussion topic"></td>
  </tr>
  <tr>
    <td align="center">Diff cards and approval cards: nothing reaches the main branch until you click Merge</td>
    <td align="center">Discussion: multiple rounds, the host writes the conclusion, adopt it into SPEC</td>
  </tr>
</table>

## Who can be a member

| Member source | How it connects | What you need |
|---|---|---|
| **Claude Code** | Claude Agent SDK, calling the `claude` installed on your machine | [Claude Code](https://claude.com/claude-code) installed (2.1.326 or later recommended; older versions still connect, and you'll be prompted to run `claude update`) and signed in |
| **Codex** | `codex app-server` | [Codex CLI](https://github.com/openai/codex) installed and signed in |
| **Antigravity** | `agy acp` (Agent Client Protocol) | Antigravity CLI installed and signed in |
| **Imported API models** | The app calls the vendor API directly and runs its own tool loop | A Base URL and API key for an OpenAI-compatible or Anthropic-compatible endpoint |

**Everything works with API models alone, even with no CLI installed.** API members can act as host, break down and assign tasks, join discussions, read and write project files, and run commands once you approve. CLIs that aren't installed are grayed out when adding members; hover to see why.

## Download and install

Download from [Releases](https://github.com/FriedOnion2/CrewDesk/releases/latest) (Windows x64 only for now):

- `CrewDesk-Setup-x.y.z.exe`: installer
- `CrewDesk-x.y.z-portable.exe`: portable, just double-click to run
- `CrewDesk-x.y.z-win-x64.zip`: extract the entire archive to its own folder and run `群匠.exe`

The installer isn't code-signed, so on first launch Windows SmartScreen may warn about an "Unknown publisher". Click "More info → Run anyway".

Git mode requires [Git](https://git-scm.com/) on your machine.

### One-click updates

**First upgrade** — If you use v0.1.49 or earlier, wait for work to finish, quit and manually install v0.1.50 or later once.

1. Click the version next to CrewDesk or use the startup notice. Choose **Update now** when a stable release is available.
2. CrewDesk downloads the matching package from GitHub and checks its size and SHA-256 digest. Keep working or cancel before restart.
3. CrewDesk waits for running and queued work, approvals, discussions and imminent scheduled wakes across all groups. After 10 continuous idle seconds it quits, updates and restarts. New work resets the countdown. If the wait persists, check paused queues and pending approvals.

CrewDesk keeps your settings and data directory (default `~/.ai-workgroup`). After shutdown it backs up the database and UI preferences under `update-backups/` there. The portable EXE keeps its name. ZIP updates preserve extra files such as local runtimes. Future scheduled wakes resume after restart.

Retry after a network or verification failure. If the matching asset is unavailable or the folder is read-only, download the corresponding package from [Releases](https://github.com/FriedOnion2/CrewDesk/releases/latest).

## Quick start

1. **Set up member sources**: sign in to any of Claude Code / Codex / Antigravity, or import API models under Models & providers at the bottom left.
2. **Create a group**: pick a project folder. You can make it a git repo (recommended; changes go through diff cards) or skip git.
3. **Add members**: each provider can send several. Pick a model, roles (several can be checked) and permissions for each.
4. **Write the goal, choose how work is assigned**, and create the group.
5. Talk in the group: `@Astra build the login page`, or leave out the @ and let the host arrange it. Watch members work, approve approval cards, and merge the diff cards you're happy with.

Press `Ctrl` `K` anytime to jump to any group or topic.

## Delivering tasks in order

In the right panel, go to "Tasks → New task", pick an owner, and optionally choose prerequisite tasks and an independent reviewer. With both left empty, work is assigned the same way as before.

For example, create T-1 "Define the API", then T-2 "Implement the API" with T-1 as its prerequisite and another member who can use the group tools as reviewer. Finally create T-3 "Integration testing" with T-2 as its prerequisite.

- **Assigning**　When the host uses `create_task`, it can also pass `dependsOn: ["T-1"]` and `reviewer: "member name"`. Only existing tasks can be referenced. In confirm mode each card still needs your confirmation, and a task is only dispatched once all its prerequisites are done. If an upstream task is cancelled, downstream tasks keep waiting; you can remove the dependency or cancel them. Nothing is dispatched during an emergency stop; once it's lifted, waiting tasks are checked again.
- **Important rules**　Open the lock button in the group header to edit or import [RULES.md](docs/RULES.example.md). Only desktop confirmation applies changes. Auto-approval cannot do this. The approved copy precedes project files on each wake and does not grant additional permissions. Exported copies are independent.
- **Waiting for local work**　In a shared folder, members can use `schedule_wake(minutes=60, untilFile="runs/42/done.flag")` with a new marker created only when the job finishes. CrewDesk checks for the file without reading it. Members still wake at the deadline if no marker appears. For separate worktrees or remote jobs, use scheduled wakes.
- **Restart recovery**　CrewDesk saves task assignments, rework and independent reviews locally. Pending work resumes in order after restart. Paused members stay paused. If a task had already started, the group gets a reminder to check logs and outputs before retrying. Cancelling a queued assignment keeps its task card. Upgrades preserve pending reviews and newly unblocked dependencies without replaying historical to-do cards. Chat messages, discussions and branch handoffs are outside this queue.
- **Review**　The owner submits `review` with `update_task`, putting the artifact location, verification steps and results in `note`. When a reviewer is assigned, an owner submitting `done` is also turned into pending review. The reviewer checks the work and either passes it with `done` or sends it back with `blocked`, giving reasons. The first two rejections automatically notify the owner to rework; the third pauses the task and asks you to step in. You can also review manually on the task card. In git groups the branch still needs to be merged separately.
- **Shared folder**　Groups without git can turn on "Coordinate shared-folder writes" in group settings. Writing members whose scopes may overlap are queued turn by turn; a member with no declared scope is treated as covering the whole folder. Read-only members can still run in parallel. Scopes are estimated from what's declared, so this can't stop out-of-scope writes or changes from other programs. Best turned on while members are idle.
- **Hand off**　The new owner receives the task scope, acceptance criteria, and recent artifacts and progress from the same topic. Tasks waiting on prerequisites or independent review can't be handed off for now. A reviewer can't take over a task it's supposed to check.
- **History and replies**　After a long time offline, the summary shows the most recent meaningful records first, plus some earlier user requests. Anything not shown in full can be read with `read_history` as prompted. The text of a wake triggered directly by the user is kept in full; member-triggered messages are capped at 4,000 characters and ordinary summary messages at 800. `read_history` returns at most 20,000 characters per chunk; pass `since`, `limit=1` and `offset` as the response tells you to keep reading to the end. When one turn has several triggering messages, `post_message` can use `replyTo` to point at one of their numbers.

## Team collaboration and usage

Open "Collaboration" at the top of the group. Settings are per group. Smart resume is on by default; the other three switches are off by default.

- **Choose the collaboration style per question**　While you type, the recipients are previewed. In an all-member topic with a host, unaddressed Q&A, research and review can be handled by the matching read-only member; requests that look like they need hands-on work (change, add, delete, run, help me…) aren't routed away but go to the host as usual, and a read-only member that finds hands-on work is needed will @ the host. Candidates with write access are only @-mentioned after you click the suggestion. Complex tasks still go to the host to coordinate, and the existing assignment mode stays in effect. Explicit @s, attachments, follow-ups, private chats and discussions are never auto-routed.
- **Condense auto-approval records**　Several auto-approved approvals within the same incremental window can be collapsed. The event that triggered the turn, pending approvals, denials and manual approvals are always kept. Collapsing only affects the prompt being built, not the history.
- **SPEC protection**　SPEC.md is re-read from the project root on every wake and sent in full by default. The interface checks for changes about every three seconds. With "Force full text" on, a wake is blocked if the file is missing, blank or unreadable. Above the limit (12,000 characters by default, adjustable per group), a "Compact SPEC.md" task is dispatched automatically, to the host first, targeting 8,000 characters by default; falling short of that isn't treated as failure. The member gets the version via `read_spec`, then submits the new draft and the moved-out original text in one go via `compact_spec`, without editing the file directly. Before writing, CrewDesk checks that every original line appears either in the new SPEC or in this archive (it may be rewritten, with the original sentence going to the archive); lines containing words such as 必须, 禁止, 不要, 验收, 约定, 规则 ("must", "forbidden", "don't", "acceptance", "agreed", "rule") and ★ headings must stay in SPEC, and if one really is obsolete, moving it out requires a reason and is flagged in the group. If the check fails, the draft is sent back with the missing lines listed. Once it passes, a snapshot of the original is saved, SPEC.md is written, the original is appended to `SPEC-归档.md` in the project root (committed once in git groups), and the task is marked done automatically. You can view the pre-compaction original and restore it in one click under "Collaboration → Context". Under "Collaboration → Working style" you can switch this to dispatching only a read-only assessment, or doing nothing. Only one such task at a time, and not more than once a day; in confirm mode it's proposed first, in manual mode it isn't dispatched; on timeout or failure, each run is retried at most once.
- **Long messages**　A message you send directly that wakes a member goes into the wake prompt whole if it's within 30,000 characters (default); beyond that the beginning and end are kept and the member reads the middle with `read_history`. The limit is adjustable per group; 0 means no limit. Other people's messages are still truncated by their original length rules.
- **History folding**　Check foldable sections under "Collaboration → Context". Only `## 已完成进度`, `## 已完成任务`, `## 历史进度`, `## 历史记录`, `## 归档`, `## 过时记录`, `## 更新日志` and `## Changelog` are recognized (completed progress, completed tasks, past progress, history, archive, outdated records, changelog). Documents containing code fences, sections that are too short, and sections that hit constraint keywords are kept verbatim. Keywords can't capture every meaning, so make sure no requirement that still applies is in there. Once you confirm, CrewDesk stores a verifiable compacted snapshot in the local database and folds only the wake prompts for that version; the project file is unchanged. You can go back to full text every turn at any time, and once the file changes, the new version is sent in full automatically. Members can read the current original in chunks with `read_spec`; across versions they must start over from the beginning. P0 team memory is always injected separately.
- **Local compute plans**　Members can request desktop approval for scripts. CrewDesk resolves dependencies from the target and verifies completed steps before resuming. [Usage and limits (Chinese)](docs/compute-plans.md)
- **Reusable workflows**　Compare document versions, trace task references and summarize tables in one request. Send “重跑上次流程” to rerun the last successful plan in this topic. [Examples and benchmarks (Chinese)](docs/workflows.md)
- **Local table summaries**　Try “汇总 data.csv，按 team 分组，统计 value，导出CSV”. CrewDesk reuses results across members until the file changes and attaches exports to the conversation. [Benchmarks and limits (Chinese)](docs/execution.md)
- **Local delivery checks**　Ask “检查项目文件完整性” for a local project scan or “复查 T-3 的交付文件” to verify declared files. Optional Qwen2.5 3B suggests a follow-up locally. Automatic dispatch checks pinned outputs before a queued review. Two anonymized delivery trials used 82.6% fewer total CLI tokens and 65.9% fewer after cache reads. [Method and limits (Chinese)](docs/inspection.md)
- **Automatic lookups and session reuse**　Chinese requests for an unambiguous SPEC value or task status can be answered locally. With local search and the model pack enabled, BGE-M3 helps find relevant fields. Adaptive routing prefers equivalent idle readers in the same topic. A 144-step lookup and comparison trial used 35.3% fewer tokens after cache reads. [Scope and results (Chinese)](docs/automatic.md)
- **Batch lookups and handoffs**　Send `/spec date,place` to retrieve unique single-line fields locally. Dependent tasks get references to submitted outputs. Across 96 steps, ordinary prompts used 2.8% fewer tokens after cache reads. Moving 72 explicit lookups to the local command reduced total tokens by 82.1% and net tokens by 32.2%. [Three-way test and limits (Chinese)](docs/plan.md)
- **Execution and shared references**　Repeated connection failures before Codex starts work trigger bounded recovery. Repeated read results get a one-time advisory without blocking the read. Try `@Member check SPEC: date, location` or, in shared folders, `@Member lookup doc: docs/guide.md#Delivery`. Two-member, eight-turn lookup trials used 46.7% fewer total tokens and 27.1% fewer after subtracting cache reads. [Scope and benchmark](docs/loop.md)
- **Background jobs**　In Tasks → Background, enter an absolute executable path, one argument per line and a time limit. Review the native desktop confirmation. Local jobs continue after CrewDesk exits. Reopen to check exit codes and local log tails. Optional notifications are grouped by member and topic. Members can watch new markers in a shared folder using `schedule_wake.waitFor`. [Usage and benchmark](docs/background.md)
- **Project files and delivery checks**　Send `@Member assets: report.pdf, summary.csv` to check paths, duplicate names and versions recorded in this topic. Put `@output reports/report.pdf` and optionally `@input data/summary.csv` on separate lines in acceptance criteria. Missing or empty files, failed format checks and changes during review block delivery. Paths start at the group root. Merge branch files before review. Free-form tasks keep their existing review flow. [Scope and benchmark](docs/assets.md)
- **Look up several decisions at once**　Enable local task memory search and send `@Member recall: deadline, acceptance code` in an existing topic. CrewDesk retrieves original user excerpts for up to four queries. Exact matches skip inference. Local BGE-M3 ranks semantic candidates. Members can combine history, SPEC and guide lookups with `read_context`. Across three CLIs on one fixture, two prefetch runs averaged 74% fewer total tokens and 16% fewer after subtracting cache reads. Individual runs can cost more. [Measurements and limits](docs/batch-eval.md)
- **CLI overhead**　Collaboration → Usage shows average prompt characters, input, cache reads, output and end context for up to 50 successful metered turns per CLI. Missing context reports are excluded from that average.
- **Early checkpoint renewal (experimental, off by default)**　Enable per group in Collaboration → Working style. Once an active CLI session reaches 64,000 tokens and the owner finished the last turn with a complete checkpoint, send only `@Agent continue T-1` with the actual name and task code. A fresh session can lose unrecorded details and require rebuilding caches. Leave this off when full history matters. [Measurements and limitations (Chinese)](docs/cli-overhead.md)
- **Topic-aware tasks**　Each wake includes task cards from the current topic. Switching back restores that topic’s cards. Guidance distinguishes deferred delivery, independent review and rework. [Live evaluation (Chinese)](docs/topic-eval.md)
- **Member guidance**　Existing groups and resumed sessions receive short role-specific guidance on their next normal wake. First use and major upgrades trigger onboarding. Assignments, long tasks, blockers, delivery and review get targeted reminders. The [handbook](docs/member-guide.md) stays available on demand.
- **Group tools**　Open Collaboration → Usage → Group tools to see calls, exceptions, last use and tools inactive for 30 days. Tracking starts after upgrade. [Live CLI evaluation and limitations (Chinese)](docs/guidance-eval.md)
- **Long tasks**　Claude, Codex and agy task owners can submit a complete checkpoint with `update_task(status="doing", taskId="T-1", note="Full resumption details", checkpoint=true)` at a phase boundary. CrewDesk can reuse it at rollover. Use `read_history(query="acceptance criteria")` for past user instructions in this topic, even without a task ID. [Usage and live CLI evaluation (Chinese)](docs/cli-memory-eval.md)
- **One-click BGE-M3**　Open Collaboration → Working style, install the [separate model pack](https://github.com/FriedOnion2/CrewDesk/releases/tag/bge-m3-v1), then enable “Search task memory locally by meaning” per group. Windows x64 downloads about 1.25 GB, or 92 MB with matching Ollama weights. App updates do not trigger model downloads. Ollama remains supported.
- **Memory index**　Incomplete keyword matches can trigger local ranking of visible user instructions or task records in the current topic. The index survives restarts. Disabling semantic search clears the group’s vectors. Verify weak matches against the originals. Keyword search remains available on engine failure. [Tests and limitations (Chinese)](docs/memory-v51.md)
- **Task memory**　Mention a task such as T-7 in its topic to resume work. On session or task changes, CrewDesk retrieves recent user messages, progress notes and artifacts with source IDs. Members can request `read_history(task="T-7")` and record verified results, paths and next steps in the `note` field of `update_task`. History cannot override RULES.md or current instructions. [Evaluation and limitations (Chinese)](docs/context-eval.md)
- **API tool results**　When the same tool returns identical long results across batches, earlier copies can refer to the latest one. Budget trimming only affects the outgoing request. Saved history retains whole turns with a soft limit of 400 messages.
- **API history dedup**　The current turn keeps the SPEC content confirmed for that turn. In history prompts that carry CrewDesk's record markers, a SPEC is replaced with a reference only if it is identical to this turn's, character for character, and at least 128 characters long. Original session transcripts don't get this replacement. Different versions keep their original text, and history is still bounded by the existing context window. CLI history is managed by each integration.
- **Core rules**　P0 is injected in full on every turn within its scope, regardless of keywords. With manual approval checked, approval requests CrewDesk receives within that scope are no longer auto-approved. Actions that don't go through CrewDesk's approval aren't covered by this switch. Other memories are ranked P1, P2, P3 and share 1,800 characters. Older memories default to P2.
- **Context**　Per member, view the most recent wake prompt handed to the integration layer and its SPEC version. The preview cache lives in memory only; recalling a message, updating memory or resetting a session clears the relevant cache. It can't tell you whether the model actually follows the rules.
- **Task progress**　The task panel on the right filters the group's tasks by status; cancelled tasks aren't counted in the total. Tasks awaiting confirmation or waiting on prerequisites are counted separately, and the completion percentage is by number of tasks. Expand "Member progress" to see each member's status, queue length, in-progress tasks and tasks pending review.
- **Team memory**　Manually save conventions, decisions, pitfalls and progress; you can limit them to a topic, add matching keywords and source message numbers. Up to 40 per group, 400 characters each. A private-chat message can only serve as a source for its original topic. Recalling the source removes the linked memory. Updating or deleting only affects later prompts and can't erase what the model has already received. The topic filter controls where memory is injected, but the same member may still continue an existing session.
- **Usage analytics**　Members' cumulative usage keeps the existing data. Statistics by wake reason start from the upgrade. Since v0.1.29, every turn records one usage entry, and "By task" and "By day" are aggregated from it: a turn not woken for a task is attributed to the task whose status it changed; failing that, to the single task the member is working on or reviewing, marked as inferred. Multiple submissions for review may indicate rework. Since v0.1.30, queueing and approval wait times are counted by integration ID, and sites switched under the same integration are combined. Reports start from the earliest start time, daily usage is counted by end date, and retries and failures only include turns that were sent and recorded. How input and cache are counted varies by integration, so raw values are shown in separate columns. Prompt character counts are not billed tokens.

### Read-only replay

From the repo root, run `node --import tsx scripts/replay-team.ts "<path to hub.db>" "<group project root>"`. The script opens the database read-only, copies the given group into memory, replays historical message delivery, compares triggering messages and approval records before and after condensing, and prints only a summary. Routing is simulated with the current member configuration, so the historical delivery windows may differ from the queueing and merge timing of real sessions. The script doesn't start any model and doesn't write to the project folder.

## Switching providers with CC Switch

CrewDesk reads the Codex and Claude selections in `.cc-switch/settings.json` under your user folder and the provider fields in the CLI config, without changing CC Switch's settings. Both Codex modes are supported; for Claude it only applies when inheriting your local config. Member cards show the config fingerprint from the latest launch.

- Switch in CC Switch first, then wake members. Turns already sent aren't interrupted automatically. Queued work uses whatever config is current when it starts, and a steer sent after switching goes to the next turn. If a change is detected during preparation or a retry, sending stops.
- **Smart resume (default, including groups with no policy set after upgrading)**　Set per group under "Collaboration → Working style". When a member switches between providers of the same kind, it tries to keep the current session, **so the new site may receive the earlier conversation, code and tool results.** Only use this if you trust the target site. When the session is clearly incompatible and it's safe to retry, a new session is started, carrying over this topic's progress, the latest SPEC and tasks. Authentication failures and rate limits never trigger clearing history. Clean mode and inherit mode each keep separate history.
- **Auto new session above a context threshold**　Set per group under "Collaboration → Working style": 86% by default, 50–90% selectable, or off. Only applies to members that report context usage (Claude, Codex, API members). When a turn ends normally with context over the threshold, the member is first asked in the old session to write a handoff summary (what it's doing, decisions made, what it's waiting on, key paths and IDs; not posted to the group); the next wake starts a new session with the summary and recent topic messages in the prompt, and the summary is cleared after the new session completes a turn normally. If no summary gets written, the switch happens anyway and the group chat history fills the gap. Each turn reads less context, at the cost of one extra question at switch time.
- **Codex context cap**　Also set per group under "Working style": 272K by default, 128K–400K selectable, or no cap. Under OpenAI API pricing, a request whose input exceeds 272K tokens is billed entirely at the long-context rate (2x input). With a cap, Codex members start with `-c model_context_window` and `model_auto_compact_token_limit` so the window is held at the cap and Codex compacts at 90%; the auto new session above uses that window too. It only lowers: when your config or model catalog already gives a window within the cap, no override is added. Your `~/.codex/config.toml` isn't changed.
- **Separate sessions**　Resume separately per config; each member keeps up to 8 session pointers for other configs. **Always new**　Start a new session every time the site changes; under the same config, sessions still resume normally. Switching from smart to separate or always-new starts fresh on the next wake. "New session" on the member card also clears resume pointers for other sites. Each CLI's own history files are still managed by that CLI.
- All three modes share the workspace, SPEC, tasks, team memory and group messages. CrewDesk can't confirm the actual upstream behind a proxy, and can't detect transparent forwarding with unchanged config or every account change.
- Individually imported API providers follow the same session policy. Changing the base URL or tenant path requires re-entering the key for that site, and the URL or key can't be changed while a member is running or queued.

## Importing API models

Models & providers → "Import API model". Two call formats are supported:

- **OpenAI-compatible** (Chat Completions): DeepSeek, Kimi, Qwen, GLM, OpenRouter, new-api / one-api gateways, etc.
- **Anthropic-compatible** (Messages)

![Importing an API model](docs/screenshots/09-导入API模型-亮色.png)

- **Paste to fill**: paste a new-api channel connection JSON, a `.env` snippet, or any text containing a URL and key, and the Base URL, key and name are filled in automatically. You can also fill them in by hand.
- **Detect**: only queries the vendor's free model-list endpoint and decides from the response format whether it's OpenAI-compatible or Anthropic-compatible; if both work, both are listed. The Base URL works with or without a trailing `/v1`.
- **Vendor has no model-list endpoint**: pick the format and enter the model id manually.
- **Test connection**: sends one very short real request (it costs a tiny bit of quota, and is only sent when you click), and checks whether the model supports tool calling. Models without tool support become "chat-only" members that can only talk in the group.
- **Each import is its own provider**, with its own name and concurrency cap. It can be edited or deleted (you're warned first if members still use it).

Tools available to API members:

| Tool | Read-only | Write workspace | Write + command approval |
|---|:-:|:-:|:-:|
| Group chat tools (post, create tasks, read history, write discussion conclusions…) | ✓ | ✓ | ✓ |
| `read_file` `list_dir` `glob` `grep` (project folder + attachments) | ✓ | ✓ | ✓ |
| `write_file` `edit_file` (project folder only) |  | ✓ | ✓ |
| `run_command` (each call needs your approval on an approval card) |  |  | ✓ |

The tool loop supports streaming output, multi-step tool calls, interrupts, steering, usage tracking (including cache), automatic compaction when context gets too long, a maximum step count, and a limited number of retries (shown in the work log).

## Data and privacy

- All data lives locally in `~/.ai-workgroup/` (the folder name from before the rename is kept, so existing users' groups and settings keep working): the database, manually added models and members' worktrees. Set the `AIWG_HOME` environment variable to use another location.
- **API keys are encrypted with the system keychain** (Electron `safeStorage`) before being saved, and are never written in plain text to the database, logs or events; the interface only shows the last 4 characters. If no system keychain is available, saving is refused.
- The app doesn't connect to any server of its own. Its only network access is one check per launch with GitHub for the latest version number (it only reads public release info and sends none of your data; if the check fails, it's skipped). The interface has a Content Security Policy (CSP) and loads no external resources.
- The models and tools members use go online according to the rules of each CLI or the API you imported.

## Running from source

Requires Node.js 22 or later. Windows builds use the .NET Framework 4.x C# compiler for the separate updater.

```powershell
git clone https://github.com/FriedOnion2/CrewDesk.git
cd CrewDesk
npm install
npm run dev        # dev mode, reloads on code changes
npm test           # unit tests: fake CLIs and a fake API server, no quota spent
npm run typecheck
npm run dist       # build the Windows installer, portable EXE and ZIP in release/
```

## Project structure

```
src/
  main/        Electron main process: windows, IPC, safeStorage
  preload/     window.aiwg exposed to the interface
  renderer/    React interface (plus vite.mock.config.ts: view the UI with sample data, without starting the Hub)
  hub/         Hub: groups, members, routing, tasks, discussions, git workspaces, group chat MCP, API provider storage
  adapters/
    claude.ts  Claude Agent SDK
    codex/     codex app-server (JSON-RPC)
    agy/       Antigravity ACP
    api/       OpenAI / Anthropic-compatible APIs: detection, connection test, tools, tool loop
  core/        Session interface shared by all adapters
  shared/      Types shared by the main process and the interface
test/          node:test unit tests
```

## Known limitations

- Only Windows x64 is packaged for now.
- The installer isn't code-signed.
- If Claude Code is installed but not signed in, its models are still listed; the error only shows up when the member starts running.
- "Chat-only" API models can't use tools, so as host they can't create task cards.
