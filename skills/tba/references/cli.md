# 扩展 CLI

从仓库根目录执行 `node .codex/skills/tba/scripts/tba.mjs help` 查看全部命令。下面以 `$tba = '.codex/skills/tba/scripts/tba.mjs'` 为 PowerShell 变量。输出路径换成本次任务产物目录；凭证仍从用户家目录读取。

## 埋点和原始数据

```powershell
node $tba tracking --project 12590 --start '2026-11-01 00:00' --end '2026-11-01 23:59' --out counts.json
node $tba tracking-errors --project 12590 --event comics_read --start '2026-11-01 00:00' --end '2026-11-01 23:59' --out errors.json
node $tba realtime --project 12590 --kind correct --event comics_read --limit 10 --out sample.json
node $tba realtime --project 12590 --kind error --limit 10 --out recent-errors.json
```

`tracking` 的 `--event` 只筛事件行，`total` 仍是整个项目（`totalScope: project`）。`tracking-errors --event '#user'` 查看用户属性错误。时间字符串原样传递原生入库统计接口，口径是入库时间；不能默认与 SQL 事件时间或北京时间一致。

`realtime` 是最近最多 1000 条的快照，默认仅输出 20 条，支持 `--offset` 和 `--search` 本地筛选。结果分别标识服务端数量、获取数量、筛选数量、分页；分页之间可能有新样本，不能据此拼成完整历史。错误页按原因聚合，约每 10 分钟刷新；不能用 `--event` 把聚合错误数量归给单一事件。使用 `tracking-errors` 排查指定事件，或 `--search` 搜索抽样原文。不要在普通汇报中粘贴用户标识、IP 等原文。

## 历史、书签和分群

```powershell
node $tba history --project 12590 --out history.json
node $tba query-result --query-id QUERY_ID --out result.json --csv result.csv
node $tba bookmarks --out bookmarks.json
node $tba groups --project 12590 --page 1 --page-size 100 --out groups.json
```

history 的源接口是账号范围最近查询；CLI 排除已无项目权限的记录。query-result 仅接受这份最近历史中仍有权限的 queryId，并用下载接口拿完整 CSV，不触发重新查询。较旧记录不在最近历史时会明确失败。

bookmarks 读取当前账号已有 SQL 书签，不创建/删除。groups 读取已有分群元信息与数量，保留服务端 pagerResult；按 totalNum 决定是否继续翻页，不自动刷新分群或批量导出成员。列表为空不等于接口不可用。

## 留存、漏斗、路径与其他原生模型

最常用的三个模型可以直接传事件及日期：

```powershell
node $tba analyze --project 12590 --model retention --events app_start,app_start --start '2026-11-01 00:00:00' --end '2026-11-01 23:59:59' --out retention.json
node $tba analyze --project 12590 --model funnel --events app_start,comic_click --start '2026-11-01 00:00:00' --end '2026-11-01 23:59:59' --out funnel.json
node $tba analyze --project 12590 --model path --events app_start,comic_click --start '2026-11-01 00:00:00' --end '2026-11-01 23:59:59' --out path.json
```

先通过 events 核对所选项目的真实事件；模板也会验证事件名。基础留存为两个事件、按天、1 天观察窗口；漏斗为有序事件步骤、1 天转化窗口；路径为 2..20 个真实事件、以第一个事件为起点、30 分钟会话。模板的这些默认口径必须在业务结论中说明。

要修改留存窗口、过滤、分组、漏斗窗口等，先生成配置，再编辑并计算：

```powershell
node $tba analysis-template --project 12590 --model funnel --events app_start,comic_click --start '2026-11-01 00:00:00' --end '2026-11-01 23:59:59' --out config.json
node $tba analyze --project 12590 --qp-file config.json --out funnel.json
node $tba analysis-config --project 12590 --report-id REPORT_ID --out existing-config.json
node $tba analyze --project 12590 --report-id REPORT_ID --start '2026-11-01 00:00:00' --end '2026-11-01 23:59:59' --out existing-result.json
```

配置结构为 `{projectId, model, events, eventView}`；也支持原生 `{events,eventView}`，同时传 `--model`。events/eventView 可以是读取报表返回的 JSON 字符串。拒绝显式跨项目配置、指定模型与配置不一致、把 SQL 报表当原生模型运行。`--start/--end` 必须同时传，覆盖原生日期并清空对应 recentDay；否则保留配置原值，不擅自改成“最近七天”。结果带本次完整配置和原生 result，不伪装成 SQL 行表。

`analysis-models` 列出：event、retention、funnel、property、path、distribution、interval。其中留存、漏斗和路径已真实计算验证；其余模型通过原生配置运行相同协议，尚未逐模型实测。高级筛选结构和虚拟事件须从当前页面或已有报表核实，不自行猜字段。路径当前服务端要求 `col_limit:10,row_limit:7`；缩小它们会报参数错误。

所有原生分析只计算，不保存或覆盖报表；失败和超时不自动重试。

## 原生动态 SQL 参数

`query`、`report-plan` 支持 `--params-file`，内容是参数值对象数组。示例 SQL：

```sql
SELECT '${probe}' AS probe,
       3 ${Number:n} AS number_match,
       'en' ${Text:lang} AS text_match,
       TIMESTAMP '2026-11-02 00:00:00' ${Time:time} AS time_match
```

配套 params.json：

```json
[
  {"paramName":"probe","paramType":"Variable","paramExpress":"cli_check"},
  {"paramName":"n","paramType":"Number","quota":"C00","paramExpress":[3]},
  {"paramName":"lang","paramType":"Text","quota":"C00","paramExpress":["en"]},
  {"paramName":"time","paramType":"Time","quota":"C06","startTime":"2026-11-01 00:00:00","endTime":"2026-11-03 00:00:00"}
]
```

`PartDate` 的占位符 `${PartDate:dates}` 是完整分区日期谓词，例如 `WHERE ${PartDate:dates}`；参数对象为：

```json
{"paramName":"dates","paramType":"PartDate","startTime":"2026-11-01 00:00:00","endTime":"2026-11-03 23:59:59","recentDay":"","startToNow":-1}
```

Variable 是单值/标识符 token，可放在引用字符串或表名中；仅支持字母数字、下划线以及单个分隔符连接的点/冒号/短横线，不接受任意 SQL 片段。Number/Text 是原生比较谓词；常用 quota：C00 等于集合、C01 不等于集合、C02 小于、C020 小于等于、C03 大于、C030 大于等于、C04 有值、C05 无值、C06 区间。Time 支持 C020（startTime）、C030（endTime）、C06（两端）、C04/C05。参数名、类型与所有占位符必须准确匹配，缺失、多余或重复都会失败。PartDate 使用明确日期，不静默重算相对日期。

```powershell
node $tba query --project 12590 --sql-file query.sql --params-file params.json --out result.json
node $tba report-plan --project 12590 --sql-file query.sql --params-file params.json --name '参数报表' --description '用途说明' --out plan.json
node $tba report-save --plan plan.json --apply --out receipt.json
```

事件表报表仍须提供全部真实 `--events` 权限列表。参数元信息写入 events.sqlVoParams；查询值写入 eventView._sqlViewParams，保存值写入 eventView.sqlViewParams。保存会重新查询获取耗时并回读核对 SQL 与参数。只有用户要求保存对应报表时才执行最后一步；本次开发的保存验证使用本地模拟，没有新建远端报表。

## 看板定义与新建

```powershell
node $tba dashboard-tree --project 13407 --out tree.json
node $tba dashboard --project 13407 --dashboard-id 175805 --out dashboard.json
node $tba dashboard-inspect --project 13407 --dashboard-id 175805 --out inspection.json
node $tba dashboard-plan --project 13407 --report-ids 641592 --name '阅读去重对比' --description '原始与去重指标并排' --zone-offset 0 --out dashboard-plan.json
node $tba dashboard-save --plan dashboard-plan.json --apply --out dashboard-receipt.json
```

前三个命令及计划阶段均只读，inspect 保留看板与逐张报表的原定义、解析配置，标识 SQL/原生模型，不执行模型或自动推导 SQL。口径还原、固定日期原生/SQL 对账、相对日期与默认筛选解释见 [dashboards.md](dashboards.md)。

save 仅新建私人看板，引用已存在报表；新 SQL 报表先走 report-plan/report-save。默认私人默认文件夹，可指定 --folder-id；--zone-offset 必填，整数 -12..14 或88。计划保存报表定义快照，保存前发现报表变化会停止。计划布局可编辑；save 使用最新 reportsVersion，核对关联、布局、时区、近似计算和私人分享状态。必须提供新的 --out 回执文件，失败保留阶段与已知 dashboardId，不能盲目重发。尚未封装更新现有看板、分享/项目空间管理、新建滚动日期 SQL 报表。

回归检查：`node --test .codex/skills/tba/tests/*.test.mjs`。
