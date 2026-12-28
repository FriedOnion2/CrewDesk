# 交付文件与项目记忆

在任务卡的验收条件中，每项单独占一行。AI 建卡用 create_task 的 acceptance 字段。群主和成员走相同的声明文件检查。

```text
核对合计数，并附上复核说明。
@input data/summary.csv
@output reports/report.pdf
@output figures/overview.png
```

- 路径相对于群的项目根目录，按实际大小写填写，不跟随链接。最多声明 32 项。可在一项后追加空格和 `sha256=` 加 64 位十六进制摘要，指定已知版本。没有预设摘要时以提交验收时的内容为基准。
- 兼容单独一行的“必须存在 report.pdf”等明确要求。不会从普通描述、旧任务或聊天中推断全部必交文件。已有成果要建立验收记录，可建复核卡并明确列出路径。
- 逐项检查普通文件、非空、SHA-256。PDF 检查头尾，PNG 检查签名、IHDR 和结尾，ZIP、DOCX、XLSX、PPTX 检查容器文件头，CSV、TSV 排除空白开头和明显的 HTML。其他扩展名只做基础检查。格式抽查不能证明文件可完整打开、表格内容正确或研究结论可靠。
- 独立验收复核已提交版本。失败时先退回，修复后重新提交。依赖卡放行时复查有记录的上游交付，已完成的历史卡保留历史结论。文件被编辑后，在下一次查询或检查时发现变化，不会自动重跑计算。
- 使用 Git 工作树的群要先把声明文件放到群目录或合入主分支。大文件计算完整摘要会产生磁盘读取。请勿将敏感资料放入不应共享的群项目目录。

## 查询

发送 `@成员 查成果：report.pdf、figures/overview.png` 或调用 `read_context({"assets":["report.pdf","figures/overview.png"]})`。一次最多六项。查询按需刷新本地 SQLite 文件索引，跳过点文件、部分凭据文件、链接和依赖目录。遍历超过 60,000 个条目会停止，仍可通过任务卡精确验收。只在当前话题查找任务来源、输入和近期版本。项目内的文件路径与元数据可供群成员查询，检索结果进入所选模型的上下文。

| 状态 | 解释 |
|---|---|
| found / missing | 找到唯一匹配或未找到 |
| candidate / ambiguous | 原路径未匹配但有同名候选，或同名不唯一。最多返回五项和总数 |
| unverified | 文件存在，当前话题没有对应的验收记录 |
| pending / verified | 等待复核，或已通过并与登记版本相符 |
| stale / superseded | 复查失败，或当前任务已不再关联原交付 |

## CLI 对照实验

从两份隔离项目各抽取 100 条目录与文件关系，用编号替换所有名称，内容替换成占位文本。两版使用同一份清单，各查一个唯一文件、一个重名文件和一个缺失文件。旧版 v0.1.55 每轮用三次 read_spec，新版直接带入查询结果，未调用群工具。每格为 CLI 上报的输入加输出 / 再减缓存读取，未换算价格。

| 样例 | CLI | 旧版 | 新版第一次 | 新版第二次 |
|---|---|---:|---:|---:|
| A | claude | 72025 / 25237 | 48042 / 10794 | 23501 / 9678 |
| A | codex | 45442 / 15663 | 14976 / 8576 | 15578 / 9178 |
| A | agy | 53008 / 22293 | 17360 / 17360 | 17395 / 17395 |
| B | claude | 73312 / 12122 | 23492 / 9669 | 23510 / 9687 |
| B | codex | 45498 / 9325 | 14978 / 8578 | 15575 / 9175 |
| B | agy | 34924 / 20227 | 17277 / 17277 | 17422 / 17422 |
| 合计 | 三家 | 324209 / 104867 | 136125 / 72254 | 112981 / 72535 |

旧版 6 次和新版 12 次均答对路径与数量。旧版 B 组 agy 有额外空格。新版合计取两轮平均，总量降低 61.6%，净量降低 31.0%。缓存没有人为固定。样例只测文件查询，不能据此推算整个长项目的节省。隔离副本另用真实 Hub、模拟成员测试了文件缺失、格式错误和依赖拦截，没有执行客户项目脚本。

可用 PowerShell 生成独立的同类样例并实测。以下命令会使用已登录 CLI 的额度。旧版对照需复制同一脚本到 v0.1.55 工作树，设置 AIWG_ASSET_TEST 为 control。

```powershell
$case = Join-Path $env:TEMP ("file-case-" + [guid]::NewGuid() + ".json")
@((1..99 | ForEach-Object { "d1/f$_.txt" })) + @("d2/f2.txt") | ConvertTo-Json | Set-Content $case -Encoding utf8NoBOM
$env:AIWG_ASSET_TEST = 'new'
node --import tsx scripts/cli-assets-eval.ts claude claude-sonnet-5-6 $case
node --import tsx scripts/cli-assets-eval.ts codex gpt-6.3-astra $case
node --import tsx scripts/cli-assets-eval.ts agy gemini-helium $case
```
