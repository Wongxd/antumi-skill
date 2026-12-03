---
name: tba-analytics
description: >-
  从命令行查询 TB Analytics（数数/数数科技/ThinkingData/TE）Web 控制台，并为每个
  项目建立认知库，让 agent 最终像用户一样了解其数据。当用户提到 TB Analytics、
  TBA、数数、数数科技、ThinkingData、TE、行为分析 SQL 查询、平台上的看板或报表，
  想用脚本查询或导出 DAU、留存、转化、收入等指标，想配置或接入本工具，提供埋点
  文档，或询问其 App 的任何数据问题时使用。触发词：TB Analytics、TBA、数数、
  ThinkingData、SQL 查询看板、拉看板数据、导出指标、埋点文档、事件字典、配置数数、
  token 过期。
---

# TB Analytics 查询 + 项目认知库 (tba-analytics)

本 Skill 位于当前项目的 `.agents/skills/tba-analytics/`，仅对当前项目生效。以下命令均从项目根目录执行；如当前工作目录不是项目根目录，请先切回项目根目录。

两件事：
① 在终端直接查 TB Analytics（SQL / 看板卡片，走 WebSocket 协议）；
② 通过一套**引导式 onboarding** 为用户的项目建立**认知库**（knowledge base），
最终状态 = 用户随口问任何业务数据问题，你不需要再问 schema 细节就能给出正确的
SQL 和数字。CLI 入口是 `scripts/tba.py`，直接使用 `python3` 执行。

## ⚠️ 使用者画像：新手 — 行为守则（先读这个）

默认使用者**不懂命令行、不懂 SQL、可能也说不清自己的埋点结构**。所以：

1. **一次只做一步。** 永远不要把整个流程一次性甩给用户。给出一步 → 等确认/
   结果 → 验证成功 → 下一步。浏览器里的操作（登录、F12、粘贴脚本）只能用户
   自己做，把话术说到"照着点就行"的程度（按什么键、会看到什么、下载了什么）。
2. **每步都验证再前进**（文件存在？doctor 通过？查询有数？），失败就地排查，
   不要带病进入下一步。
3. **进度要落盘。** onboarding 跨会话很常见 —— 把进度写进
   `~/.tba/knowledge/<projectId>/onboarding.md`，新会话先读它，从断点继续。
4. **多问业务，少问技术。** 用户答不出"事件表结构"，但答得出"我们的 App 是
   干什么的、你们最关心什么数"。技术事实自己用 CLI 探（`events`/`sample`）。
5. **学到即存档。** 任何新确认的 schema 事实、口径、坑，当场写进认知库文件
   （像维护笔记一样），而不是留在对话里。

## 会话开始协议（每次有数据相关请求时）

1. `ls ~/.tba/knowledge/*/ 2>/dev/null` —— 有认知库？**先读完该项目的全部
   `.md` 再动手**，那是你对这个项目的"记忆"。
2. 没有 `~/.tba/config.json` → 全新用户，进入 onboarding 阶段 0。
3. 有 config 但认知库缺/残 → 读 `onboarding.md`，从未完成的阶段继续。
4. 查询报 `未登录` / token expired → token 随浏览器登录会话过期了，带用户
   重做阶段 1 的提取步骤（`tba.py token-help` 有完整步骤），修好后回到原任务。

## Onboarding 六阶段（详细剧本：`references/onboarding.md`，一定要读）

| 阶段 | 目标 | 产出（存档） |
|---|---|---|
| 0 环境 | `python3`、`pip3` 和 `websockets` 可用 | — |
| 1 身份 | 浏览器提取 token → `~/.tba/config.json` → `doctor` 全绿 | config.json |
| 2 项目对应 | `projects` 列表 + 问用户 → 确认是哪个项目，`use` 设默认；问清业务形态 | `profile.md` 初稿 |
| 3 看板检索存档 | 浏览器跑 `tba-dashboards.js` 导出看板/卡片映射 → 和用户过一遍哪些看板重要 | `dashboards-<pid>.json` + profile.md 补充 |
| 4 埋点文档 | **请用户提供埋点文档**（Excel/飞书/截图/任何格式）→ 整理成事件字典；没有文档就用 `events`/`sample` 实探 | `events.md` |
| 5 实测校验 | 用 `events`/`sample`/SQL 把文档和线上数据对账：事件真的在报吗、字段真的有值吗、类型对吗 | events.md 修订 + `schema-notes.md` |
| 6 认知就绪 | 把用户最关心的 3–5 个问题写成**验证过的** SQL 配方（跑通、数字和用户认知对得上） | `cookbook.md`；onboarding.md 标记完成 |

完成标准：用户提任意常规数据问题，你能只靠认知库 + `references/querying.md`
直接写出正确 SQL。此后每次会话按"会话开始协议"读库、用后更新。

## 认知库结构（`~/.tba/knowledge/<projectId>/`）

- `onboarding.md` — 阶段进度清单（模板见 onboarding.md 剧本）
- `profile.md` — 业务是什么、平台、核心指标、内部术语 ↔ 事件名对照
- `events.md` — 事件字典：事件名、含义、关键属性、类型/取值（含来源：文档 or 实测）
- `schema-notes.md` — 实测发现的坑：空字段、字符串数字、口径陷阱、填充率
- `cookbook.md` — 验证过的常用查询（SQL + 口径说明 + 已知注意点）

## CLI 原理（一句话）与命令

控制台查询走 WebSocket：`wss://<host>/v1/ta-websocket/query/<TOKEN>`，鉴权只是
URL 里的 per-user 会话 uuid（在 `localStorage.ACCESS_TOKEN` 里，全项目同一个，
随登录会话过期）；projectId 在查询 payload 里。SQL 完成后用返回的 `queryId`
调用结果下载接口，读取完整 CSV（最多 100 万行），不使用 WebSocket 响应中最多
1000 行的前端预览数据；卡片返回时间序列 `{x,y}`。协议细节见
`references/protocol.md`。host 由浏览器导出的配置或 `TBA_HOST` 提供，不使用固定默认值。

```bash
python3 .agents/skills/tba-analytics/scripts/tba.py doctor                        # 自检：依赖/配置/token 活性/认知库
python3 .agents/skills/tba-analytics/scripts/tba.py projects                      # 项目列表 (id + 名称)
python3 .agents/skills/tba-analytics/scripts/tba.py use <name|id>                 # 设默认项目
python3 .agents/skills/tba-analytics/scripts/tba.py sql "SELECT 1"                 # 跑 SQL（默认项目）
python3 .agents/skills/tba-analytics/scripts/tba.py sql -p <name|id> --format csv "SELECT ..." > out.csv
python3 .agents/skills/tba-analytics/scripts/tba.py sql -f query.sql               # SQL 从文件读
python3 .agents/skills/tba-analytics/scripts/tba.py events [--days 7]              # 事件清单：名称/行数/用户数（探 schema 用）
python3 .agents/skills/tba-analytics/scripts/tba.py sample <event> [-n 3]           # 采样看某事件的真实字段（隐藏空值）
python3 .agents/skills/tba-analytics/scripts/tba.py dashboards [filter]             # 看板/卡片 id↔名称 映射（需先导出）
python3 .agents/skills/tba-analytics/scripts/tba.py card -d <dashbordId> -r <reportId>   # 回放看板卡片
python3 .agents/skills/tba-analytics/scripts/tba.py token-help                    # token 提取/刷新步骤
```

- `-p` 接受项目名（精确或唯一子串）或数字 id；`--format`: table/csv/json。
- `sql`/`card`/`events`/`sample` 自动重试瞬态后端错误（OSS `403 Signature`、
  `Iceberg split`、超时），`--tries N` 可调（默认 3）。`未登录` 不重试 ——
  那是 token 过期（见会话开始协议第 4 条）。
- 查询**严格串行** —— 同一 token 并行开 WS 会出错。长批量：单个后台脚本内循环。

## id 对应关系（项目 / 看板 / 卡片）

- **projectId** — `tba.py projects`；也出现在每个看板 URL：
  `#/dashboard/{projectId}_{dashbordId}`。
- **dashbordId**（API 真的把 dashboard 拼错了）— 看板 URL 直接读；完整映射用
  浏览器导出（阶段 3）→ `tba.py dashboards [filter]`。
- **reportId**（看板上的一张卡片）— 同一份导出；或 `references/protocol.md`
  §4 的 WS 钩子抓取。

导出必须在浏览器里做：列表类 REST 接口在浏览器外回放报 `-1006 无权限`，
浏览器内正常。

## 拉"看板上那个数"

看板能显示的一切都能用 SQL 对同一事件表算出来 —— **SQL 是首选路径**（稳、只需
token）。要逐字回放某张已保存卡片时：

```bash
python3 .agents/skills/tba-analytics/scripts/tba.py card -d <dashbordId> -r <reportId>              # qp 来自导出（实验性）
python3 .agents/skills/tba-analytics/scripts/tba.py card -d <dashbordId> -r <reportId> --qp-file card.json   # §4 抓的精确 qp
```

第一种从导出的报表定义拼 qp；数字不对就用 §4 钩子抓精确 qp 走 `--qp-file`。

## 写 SQL 之前

读 `references/querying.md`（通用避坑）+ 认知库的 `events.md`/`schema-notes.md`
（本项目事实）。最容易翻车的五件事：表是 `v_event_<projectId>` /
`v_user_<projectId>`（SHOW TABLES 被禁）；事件查询**必须过滤 `"$part_date"`**；
`#`/`$` 开头的列要双引号；CLI `sql` 会从下载接口获取完整结果（最多 100 万行；
大结果优先用 `--format csv` 重定向到文件）；数值型属性多为字符串 → `try_cast`。

## 限制 / 安全

- 看板列表只能浏览器内导出（上文 -1006）；CLI 可靠路径 = WS（SQL + 卡片回放）。
- `~/.tba/config.json` 里的 token 是**登录凭证** —— 不进 git、不发群、不外借。
- 全部只读。

## 文件
- `scripts/tba.py` — CLI（SQL/卡片/doctor/events/sample/映射）
- `scripts/tba-extract.js` — 浏览器脚本 → `tba-config.json`（token+项目表，阶段 1）
- `scripts/tba-dashboards.js` — 浏览器脚本 → `tba-dashboards-<pid>.json`（阶段 3）
- `references/onboarding.md` — **六阶段引导剧本 + 认知库文件模板**（做 onboarding 时必读）
- `references/schema-discovery.md` — 埋点文档整理法 + 无文档时的实探法 + 对账清单（阶段 4–5）
- `references/querying.md` — ThinkingData SQL 通用避坑指南
- `references/protocol.md` — 协议逆向笔记（排障/扩展用）
