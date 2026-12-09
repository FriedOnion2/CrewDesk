# M0 报告：三家 CLI 适配器验证

日期：2026-12-09　结论：**通过**。三家都能用结构化协议稳定驱动，6 个成员可以同时在一个群里协作。原来要你定的三个问题已按推荐落地（见「已定的三件事」），M1（Electron 界面）可以开工。

成员数量不设上限：每家可以开任意多个成员，模型除了 CLI 自动报出来的，还可以手动加。总验证里每家两个只是测试用。

## 总验证（`npm run m0`）

6 个成员同时在线，全部只读权限、low 强度，在一个真实的 git 目录里。下表是落地干净模式后的复跑，括号里是第一次跑的数：

| 成员 | 接入 | 模型 | 第 1 轮报到 | 发群 | 本次输入 tokens（含缓存） | 输出 |
|---|---|---|---|---|---|---|
| Opus | Claude Code | claude-opus-5-5 | 4 秒 | 2 | 128k，几乎全是缓存（128k） | 423 |
| Sonnet | Claude Code | claude-sonnet-5-5 | 5 秒 | 2 | 128k，几乎全是缓存（128k） | 448 |
| Astra | Codex | gpt-6.2-astra | 7 秒（25 秒） | 3 | **79k，3 轮（514k）** | 313 |
| Sol | Codex | gpt-6.2-sol | 7 秒（22 秒） | 2 | **45k（307k）** | 202 |
| Neon | agy | gemini-4-neon | 13 秒 | 2 | 69k（69k） | 714 |
| Carbon | agy | gemini-4-carbon | 16 秒 | 2 | 68k（68k） | 263 |

- 第 1 轮：6 人同时用 `post_message` 报到，群记录里每条都带对了身份。
- 第 2 轮：Hub 把别人的报到作为增量注入，6 人都挑了一位**别家**成员 @ 并给出具体回应。
- 第 3 轮：Astra 在真实项目目录里跑 `git log`，结果原样发群。子代理在 %TEMP% 下遇到的「命令被拒」在真实目录里不复现。
- 运行记录：`.m0-runs/<时间>/summary.json` 与 `events.jsonl`。

## 每家的验证结果

| 能力 | Claude Code | Codex | agy |
|---|---|---|---|
| 协议 | Agent SDK（streaming input） | `codex app-server`（JSON-RPC） | `agy acp`（ACP） |
| 同家两个模型并发 | ✔ Sonnet + Haiku | ✔ astra + sol，各一个进程 | ✔ neon + carbon，**共用一个进程** |
| 主动发群（群聊 MCP） | ✔ | ✔ | ✔ |
| 多轮记忆 | ✔ | ✔ | ✔ |
| 打断 | ✔ 1.5 秒内结束 | ✔ 立即结束 | ✔ 约 20 毫秒 |
| 续接旧会话 | ✔ | ✔ | ✔ |
| 中途插话（steer） | 已实现，未单测 | ✔ 实测生效 | 未实现 |
| 审批卡 | 已实现（canUseTool） | ✔ 实测拒绝 | ✔ 实测拒绝 |
| 只读权限真正生效 | ✔ | ✔（沙箱） | **✘ 见问题 2** |
| 用量统计 | ✔ | ✔（已处理重复上报） | ✔ |
| 模型列表（实时） | ✔ SDK `supportedModels()`，含 `opus` 等跟随新版的别名 | ✔ `model/list` | ✔ `agy models` |
| 手动加模型 | ✔ | ✔ | ✔ |

## 踩到的坑（已处理）

- Claude：`allowedTools` 放行群聊工具会绕过权限回调，已改为统一由回调判断；子进程要去掉 `CLAUDECODE` 等环境变量，否则被当成嵌套会话。
- Codex：PATH 上的 `codex` 是 PowerShell 脚本，改为直接启动 npm 包里的 `codex.exe`；你配置里的 `notify` 钩子会在每轮结束拉起桌面程序，成员进程里已关掉；打断和续接时用量会重复上报，已改成按累计值做差。
- agy：`agy acp` 不接受 `--model`、`--settings` 等参数，模型和强度改用 ACP 的 `session/set_config_option`；标准的 `systemPrompt` 字段会被静默忽略，角色卡要走 `_meta.antigravity.systemPrompt.append`。

## 已定的三件事（按推荐落地）

1. **成员默认「干净模式」，每个成员一个开关可以改成继承个人设置。**
   - Codex：干净模式下成员用一个专用的 `CODEX_HOME`（`~/.ai-workgroup/codex-home`）。里面只有从你配置里搬过来的 provider、模型表和 `[features]`，没有 AGENTS.md、插件、其他 MCP 服务器和通知钩子。你的 `~/.codex` 一个字没改。
   - Codex 的密钥：provider 的 `experimental_bearer_token` 换成 `env_key`，启动成员时才从你的配置里读出来，放进子进程的环境变量，**不写进任何新文件**。
   - Codex 的 Windows 沙箱：你的 `elevated` 模式要在每个 home 里做一次需要管理员权限的初始化，新 home 没做过，所有命令都会失败。所以专用 home 用 `unelevated`。实测命令能跑，只读成员写文件仍被挡住。
   - Codex 实测：同一个小问题，输入从 18.3k 降到 10.8k，并且不再按 AGENTS.md 的要求每轮跑 `tb.cmd pack`。总验证里 Codex 成员的输入降了约 85%。
   - Codex 退路：如果哪天你改用 OpenAI 账号登录（没有内联 provider），就退回用 `-c` 关插件和 MCP，这时 AGENTS.md 仍会加载，成员动态里会提示。
   - Codex 注意：两种模式的会话存在不同的 home 里，切换开关后要开新会话。
   - Claude：干净模式用 `settingSources: []` 和 `strictMcpConfig`，不读 `~/.claude` 设置、CLAUDE.md 和其他 MCP 服务器。
2. **所有只读成员（不论哪家）都在一个用完即弃的 git worktree 里工作**（`src/hub/workspace.ts`）。
   - 位置在 `~/.ai-workgroup/worktrees/<项目>-<哈希>/ro-<成员>`，指向项目当前提交（detached）。
   - 每次唤醒前刷新：对齐到最新提交，清掉成员误写的文件，并返回清掉了哪些，界面可以提示「Neon 刚才试图改 a.txt」。
   - 代价：主目录里还没提交的改动，只读成员看不到。
3. **Claude 每轮约 6 万 tokens 的固定开销第一版不动**，几乎全部命中缓存。

## 模型列表：自动发现 + 手动添加 + 实时更新（`src/hub/models.ts`）

- 每家的列表都是实时问 CLI 的，Claude 也不再用静态表；只在离线或出错时用兜底表。
- 每家都可以手动加模型（只填 id 就行，档位照抄同家），存在 `~/.ai-workgroup/models.json`。手动 id 原样交给 CLI，写错了开会话时 CLI 会报错。同 id 时手动填的字段覆盖自动发现的（比如改显示名）。
- `ModelWatcher` 每 10 分钟重新问一遍；手动加或删模型时立即刷新；界面打开成员卡或窗口获得焦点时也会刷新。只在有新增、下架或档位变化时通知界面。
- 某家这次没问到（CLI 没开、离线），保留上次的列表，不会把模型「刷没」。
- 成员用的模型下架了，`membersOnMissingModels` 会把这些成员挑出来，界面上标红让你换。

## 代码

- `src/core/`：统一的成员、事件和会话接口。
- `src/hub/group-mcp.ts`：群聊 MCP 服务（5 个工具，按令牌识别成员）。
- `src/hub/workspace.ts`：只读成员的一次性 worktree。
- `src/hub/models.ts`：模型列表的合并、手动表、实时刷新。
- `src/adapters/`：claude.ts、codex.ts（+ codex/，其中 isolation.ts 是干净模式）、agy.ts（+ agy/）。
- `scripts/probe-*.ts`：单项探针。probe-models 列出三家实时模型，probe-codex-clean 对比干净模式的开销，probe-codex-shell 检查沙箱。`src/m0/run.ts`：总验证。
- 单元测试 13 个，全部通过（`npm test`）。

## 没验证到的

- 写工作区（workspace）权限档，三家都没跑过真实写文件的任务。
- 审批「批准」路径（只测了拒绝）。
- 子进程在一轮中途崩溃后的恢复。
- agy 的中途插话、Claude 的中途插话。
