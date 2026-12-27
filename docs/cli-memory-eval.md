# CLI 换会话与本地检索实测

## 适用范围

这次改动针对 Claude、Codex、agy 在换会话时重复总结的开销，沿用原有窗口阈值和用户设置。没有实现全工作负载 100 倍节省。CLI 在一轮内部怎样重放历史、读取工具结果和缓存前缀，仍由各家控制。

负责人可以在阶段结束时调用一次 `update_task`，同时交进度和可独立续做的检查点。

```json
{
  "taskId": "T-1",
  "status": "doing",
  "note": "已复核分片 1–48，下一片编号 49。代号 BLUE84，清单 out/r.tsv。保持只读，下一步复核三项。",
  "checkpoint": true
}
```

应记录决策、约束、已验证范围、路径、待办、仍在运行的进程等。只有原会话已无额外必需信息时才声明检查点。备注最多 3,000 字。程序可校验身份、关联、状态和时序，无法证明成员写全了事实。

达到原换会话阈值时，单一在做任务的负责人如果成功交完检查点且没有后续工具调用等变化，Hub 保留事件引用，省去向旧会话额外问一次摘要。换会话后校验当前群、话题、成员、任务版本及事件，再读取原文。没有可用检查点时仍保留原有生成摘要流程。该额外调用现在也写入轮次明细，原因是 `handoff`。过去未记录的明细不会倒填。

## 真实 CLI 对照

三家实际 CLI 通过群匠 Hub 和 MCP 跑合成任务。独立临时项目、只读成员、低推理档，关闭个人设置继承。输入包含 260 行合成日志。三轮依次提交进度并回复 OK、换会话后复述三项、按更正后的代号再次复述。首轮结束时测试程序把窗口占用模拟为 90%，使两组在同一边界换会话。模型实际报告的输入、输出和缓存计数不变。基线用原有交接流程，实验组明确要求传 checkpoint。每家每组一次，基线先跑。以下合计所有 turn_end，包括交接和工具循环中的用量。一次 CLI 轮次可能有多次模型请求。

|CLI|常规交接总 token|检查点总 token|降幅|缓存命中（前 → 后）|三轮严格匹配（前 → 后）|
|---|---:|---:|---:|---:|---:|
|Claude|158,038|128,958|18.4%|122,029 → 108,237|3/3 → 3/3|
|Codex|175,635|144,514|17.7%|140,876 → 120,429|3/3 → 3/3|
|agy|100,529|77,126|23.3%|18,057 → 18,054|3/3 → 3/3|
|合计|434,202|350,598|19.3%|280,962 → 246,720|9/9 → 9/9|

三家均启动两个会话，CLI 轮次由四轮变三轮。工具选择和缓存状态有波动，不能把总差值全归因于摘要。测试仅覆盖受控续跑、更正和格式，未证明自由任务中的自动采用率、真实超长窗口上的质量或节省倍数。后续加入的检索参数未用于这次对照。脚本会调用当前账号，产生实际用量。

```powershell
foreach ($mode in @("baseline","checkpoint")) {
  node --import tsx scripts/cli-memory-eval.ts claude claude-sonnet-5-6 $mode
  node --import tsx scripts/cli-memory-eval.ts codex gpt-6.3-astra $mode
  node --import tsx scripts/cli-memory-eval.ts agy gemini-helium $mode
}
```

## 本地检索

借鉴 [OpenClaw 的关键词和向量检索](https://docs.openclaw.ai/concepts/memory) 及 [Graphiti 的历史事实管理](https://github.com/getzep/graphiti)。群匠直接复用 SQLite 事件，无需额外图数据库。历史命中只作证据，仍需按来源序号检查更正。程序不会自动判断任意自然语言矛盾或修改 RULES.md。

- `read_history(query="谁来复核")` 查本话题以前的用户要求，排除本轮触发消息。
- `read_history(task="T-1",query="交付位置")` 限定到用户明确提及该任务的要求、进度、关联产物。
- 完整词匹配优先，最多返回四条带编号的片段。未完整匹配时优先保留部分关键词命中，最多取 32 条候选供本机模型排序。未命中关键词的同类进度若仅数字或空格变化，保留最近两版参与排序。明确的数字查询会检查数字边界，较早的原记录仍可用编号读取。撤回、已替代、其他话题和对当前成员仍在排队的消息不参与该检索。
- 群设置中打开「本地语义检索任务记忆」。默认关闭。普通版本需运行已安装 bge-m3 的 Ollama，默认端口 11434，可用 AIWG_BGE_PORT 指定端口。仅访问 127.0.0.1，不跟随重定向。无自动下载。查询和候选片段发给本机服务，命中片段会作为工具结果返回给发起查询的 CLI。向量只在应用内存缓存，最多 256 项。服务不可用或超过 8 秒仍保留关键词结果。

旧版 Ollama 路径实测 6 个同义改写问题、6 条目标记录和 16 条干扰记录。整句关键词命中 0/6，BGE-M3 首位 5/6、前四 6/6。六次查询共计 419 个本地嵌入输入 token，单独计量。冷启动有过超时。模型预热后的复测，首次建缓存 248 毫秒，后续 20–25 毫秒。样本小，未衡量无答案问题的误报率。

```powershell
$env:AIWG_BGE_PORT = "11434"
node --import tsx scripts/bge-memory-eval.ts
```

### 可选的 Windows 本地引擎

装有独立运行时的包在启用语义检索的群里按需读取本机已有的 BGE-M3 GGUF 文件。模型路径来自 OLLAMA_MODELS 或用户目录下的 .ollama/models。模型需已存在于 library/bge-m3:latest 清单，不会自动下载。本地子进程只接收父进程发来的片段，没有监听端口，CPU 推理，空闲两分钟后退出。加载失败或单批超过 20 秒回退关键词。向量只缓存在内存中，应用退出时清除。

复现测试可在 Windows x64 本地构建未打包目录后准备以下运行时。测试使用 Node 26.15.1。安装只用于本机，不将 node.exe、第三方依赖、模型或群记录提交到仓库。

```powershell
$resources = (Resolve-Path release/win-unpacked/resources).Path
$runtime = Join-Path $resources bge-runtime
New-Item -ItemType Directory $runtime -Force
Copy-Item scripts/bge-worker.mjs $runtime
Copy-Item (Get-Command node.exe).Source (Join-Path $runtime node.exe)
npm.cmd install --prefix $runtime --omit=optional --ignore-scripts --no-audit --save-exact node-llama-cpp@3.22.5 @node-llama-cpp/win-x64@3.22.5
node --import tsx scripts/bge-memory-eval.ts $resources 320
```

长历史测试把干扰项增加到 320 条同模板的编号进度，目标是 6 条较早的记录。相同本地模型和问题下，旧候选策略前四命中 0/6，新策略 6/6，其中首位 5/6。嵌入输入从 583 降到 197 个 token。该结果针对重复进度密集的合成历史。对于内容各异的长记录，候选上限仍可能导致遗漏。上述 token 不计为 Claude、Codex 或 agy 的用量节省。
