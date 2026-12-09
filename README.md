<h1 align="center">AI 工作群</h1>

<p align="center">
  把几位 AI 拉进一个群，你来当主编。<br>
  本机的 <b>Claude Code</b>、<b>Codex</b>、<b>Antigravity</b>，和你导入的 <b>任意厂商 API 模型</b>（DeepSeek、Kimi、通义、GLM、OpenRouter、自建网关…），<br>
  在同一个群里分工、讨论、交付。你看得到每一位的过程和产出，随时插话、批准、合并或急停。
</p>

<p align="center">
  <a href="https://github.com/FriedOnion2/ai-workgroup/releases/latest"><b>下载 Windows 版</b></a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#导入-api-模型">导入 API 模型</a> ·
  <a href="#从源码运行">从源码运行</a>
</p>

![主线：成员各自干活，群里能看到每一步](docs/screenshots/01-主线-暗色.png)

## 它解决什么问题

同时用好几家 AI 写代码时，你往往要在几个终端之间来回复制粘贴：让 A 写，把 A 的产出贴给 B 审，再把 B 的意见贴回给 A。AI 工作群把这件事变成一个群聊：

- **大家在一个群里说话**。成员之间可以互相 @，你只需要看着、插话、拍板。
- **改动不会悄悄进你的项目**。git 模式下，写代码的成员在各自的分支上干活，每轮结束交一张 diff 卡，**你点合并才进主分支**。
- **每位成员能力不打折**。CLI 成员带着你在 CLI 里装的插件、MCP、技能、子代理；需要你批准的操作变成群里的审批卡。
- **哪家都能来，每家能来好几位**。每位成员各用各的模型、推理强度、角色和权限。

## 功能

| | |
|---|---|
| **群和成员** | 建群向导：选目录 → 拉人 → 写目标 → 选派活方式。成员默认叫「公司名-模型」（如 `Anthropic-Opus`、`OpenAI-Astra`、`DeepSeek-Chat`），可以改。成员卡上能改模型、强度、角色、权限，能打断、移出、存为名片下次直接拉 |
| **角色可复选** | 十个内置角色（主持人、架构师、实现者、评审员、测试员、调研员、UI 验收、文档员、唱反调、顾问）加自定义角色，一位成员可以同时勾几个，比如「架构师 + 评审员」。权限按几个角色里建议最高的给，提权要你确认 |
| **@ 派活** | `@名字`、`@家名`（如 `@Codex`）、`@所有人`；不 @ 人就交给主持人。AI 之间互相 @ 有跳数上限，防止无限对话 |
| **三种派活方式** | 我亲手派 / 主持人提议、我确认 / 主持人直接派。主持人会拆任务、建任务卡、派给合适的成员 |
| **diff 卡与合并** | 每轮结束自动提交到成员分支并发卡。合并前先试合并，标出冲突和越出负责范围的文件；也可以不合并 |
| **无仓库模式** | 不想用 git 的目录，成员直接改文件 |
| **权限三档** | 只读 / 写工作区 / 写 + 命令审批。切换角色时不会悄悄提权 |
| **讨论模式** | `/讨论 问题` 发起多轮讨论（轮流或同时发言）。有共识就提前收场，主持人写结论（共识、分歧、理由、建议决议），你点「采纳进 SPEC」 |
| **插话** | `/插话 @名字 内容`：成员正在干活时直接塞进它这一轮，不用打断重来 |
| **任务面板** | 任务卡、负责人、验收标准、状态；成员完成或卡住时可以叫醒主持人 |
| **SPEC.md** | 群目标和采纳的决议写进项目里的 SPEC.md，每次唤醒成员都会带上 |
| **护栏** | 急停（打断所有人、清空排队、拒绝待批、冻结群）、单轮超时、每家同时跑的成员数上限（1–3） |
| **附件** | 往群里拖文件或图片，成员能读到 |
| **亮色 / 暗色** | 跟随系统或手动切换 |

<table>
  <tr>
    <td><img src="docs/screenshots/02-diff与审批-亮色.png" alt="diff 卡和审批卡"></td>
    <td><img src="docs/screenshots/04-讨论话题-亮色.png" alt="讨论话题"></td>
  </tr>
  <tr>
    <td align="center">diff 卡和审批卡：你点合并才进主分支</td>
    <td align="center">讨论：多轮发言，主持人写结论，采纳进 SPEC</td>
  </tr>
</table>

## 成员可以是谁

| 成员来源 | 怎么接入 | 需要什么 |
|---|---|---|
| **Claude Code** | Claude Agent SDK（已随应用打包） | 在终端里运行一次 `claude` 登录你的账号 |
| **Codex** | `codex app-server` | 装好 [Codex CLI](https://github.com/openai/codex) 并登录 |
| **Antigravity** | `agy acp`（Agent Client Protocol） | 装好 Antigravity CLI 并登录 |
| **导入的 API 模型** | 应用直接调用厂商 API，自己跑工具循环 | 一个 OpenAI 兼容或 Anthropic 兼容接口的 Base URL 和 API Key |

**只有 API 模型、一个 CLI 都没装，也能完整使用。** API 成员能当主持人、拆任务派活、参加讨论、读写项目文件、在你批准后跑命令。没装的 CLI 在拉人时会变灰，悬停能看到原因。

## 下载安装

到 [Releases](https://github.com/FriedOnion2/ai-workgroup/releases/latest) 下载（目前只有 Windows x64）：

- `AI-Workgroup-Setup-x.y.z.exe`：安装版
- `AI-Workgroup-x.y.z-portable.exe`：便携版，双击即用

安装包没有代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」，点「更多信息 → 仍要运行」。

git 模式需要本机装有 [git](https://git-scm.com/)；没有 git 时只能用无仓库模式。

## 快速上手

1. **准备成员来源**：登录 Claude Code / Codex / Antigravity 中的任意几家，或者到左下角「模型与接入」里导入 API 模型。
2. **新建群**：选一个项目目录。可以建成 git 仓库（推荐，改动走 diff 卡），也可以不用 git。
3. **拉人**：每家可以拉好几位，给每位选模型、角色（可以同时勾几个）和权限。
4. **写目标、选派活方式**，建群开工。
5. 在群里说话：`@Astra 把登录页做了`，或者不 @ 人让主持人安排。看成员干活，批准审批卡，满意的 diff 卡点合并。

随时按 `Ctrl` `K` 跳到任意群或话题。

## 导入 API 模型

「模型与接入」→「导入 API 模型」。支持两种调用格式：

- **OpenAI 兼容**（Chat Completions）：DeepSeek、Kimi、通义、GLM、OpenRouter、new-api / one-api 网关等
- **Anthropic 兼容**（Messages）

![导入 API 模型](docs/screenshots/09-导入API模型-亮色.png)

- **粘贴即填**：把 new-api 渠道连接 JSON、`.env` 片段、或者一段带网址和 Key 的文字粘进来，自动填好 Base URL、Key 和名字。也可以手填。
- **识别**：只查厂商免费的模型列表接口，按返回的格式判断是 OpenAI 兼容还是 Anthropic 兼容，两种都支持就都列出来。Base URL 末尾有没有 `/v1` 都行。
- **厂商没有模型列表接口**：手选格式，手填模型 id。
- **测试连接**：发一条极短的真实请求（会花一点点额度，只在你点的时候发），顺便检查模型支不支持工具调用。不支持的模型作为「只聊天」成员，只能在群里说话。
- **每个导入是一个独立的接入方式**，有自己的名字和并发上限，可以编辑、删除（还有成员在用时会先提示）。

API 成员的工具：

| 工具 | 只读 | 写工作区 | 写 + 命令审批 |
|---|:-:|:-:|:-:|
| 群聊工具（发言、建任务、读历史、写讨论结论…） | ✓ | ✓ | ✓ |
| `read_file` `list_dir` `glob` `grep`（项目目录 + 附件） | ✓ | ✓ | ✓ |
| `write_file` `edit_file`（只能在项目目录内） |  | ✓ | ✓ |
| `run_command`（每次都要你在审批卡上批准） |  |  | ✓ |

工具循环支持流式输出、多轮工具调用、打断、插话、用量统计（含缓存）、上下文超长时自动压缩、最大步数，以及有限次重试（在工作日志里显示）。

## 数据和隐私

- 所有数据在本机 `~/.ai-workgroup/`：数据库、手动加的模型、成员的 worktree。设置环境变量 `AIWG_HOME` 可以换位置。
- **API Key 用系统钥匙串加密**（Electron `safeStorage`）后才保存，不以明文写进数据库、日志或事件；界面上只显示后 4 位。系统没有可用的钥匙串时拒绝保存。
- 应用不连任何自己的服务器。界面有内容安全策略（CSP），不加载外部资源。
- 成员调用的模型和工具，按各家 CLI 或你导入的 API 的规则联网。

## 从源码运行

需要 Node.js 22 以上。

```powershell
npm install
npm run dev        # 开发模式，改代码自动刷新
npm test           # 单测：假 CLI 和假 API 服务器，不花额度
npm run typecheck
npm run dist       # 打包 Windows 安装版和便携版到 release/
```

## 项目结构

```
src/
  main/        Electron 主进程：窗口、IPC、safeStorage
  preload/     暴露给界面的 window.aiwg
  renderer/    React 界面（另有 vite.mock.config.ts：不启动 Hub、用示例数据看界面）
  hub/         Hub：群、成员、路由、任务、讨论、git 工作区、群聊 MCP、API 接入存储
  adapters/
    claude.ts  Claude Agent SDK
    codex/     codex app-server（JSON-RPC）
    agy/       Antigravity ACP
    api/       OpenAI / Anthropic 兼容 API：识别、测试连接、工具、工具循环
  core/        各家适配器共用的会话接口
  shared/      主进程和界面共用的类型
test/          node:test 单测
```

## 已知限制

- 目前只打包了 Windows x64。
- 安装包没有代码签名。
- Claude Code 随应用打包，没登录时也会列出模型，要等成员开跑时才会报错。
- 「只聊天」的 API 模型不能用工具，当主持人时没法建任务卡。
