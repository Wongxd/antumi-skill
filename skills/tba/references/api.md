# TBA 接口与 SQL 参考

实例：`https://ntba.gte666.com`。以下协议在 2026-11-03 根据用户抓包、当前前端静态资源以及只读请求核实。不要把部署版本的前端文件名当成稳定接口。

## HTTP

所有接口使用 `Authorization: bearer <runtime token>`。项目请求附带实时权限目录中的 `X-App-Id: appid`、`X-Bundle-Id: bundleId`；不能在不同项目之间复用这两个头的值。成功要求 HTTP 成功且 `return_code === 0`，实际数据在 `data`。非 JSON、401/403 或业务失败均要报告。

| 能力 | 方法与路径 | 参数 / data |
| --- | --- | --- |
| 当前权限和项目 | POST `/v1/oauth/check` | JSON `{"unused":0}`，读取 `data.projectInfoList` |
| 项目事件 | POST `/v1/ta/meta/searchMetaEvent?projectId=P` | JSON `{"id":P,"data":{"commonHeader":{"projectId":P}}}`，读取 `data.events` |
| 事件属性 | POST `/v1/ta/meta/listMetaEventProp?projectId=P` | JSON `{"id":P,"data":{"commonHeader":{"projectId":P},"eventId":E,"eventName":"name","eventType":"event"}}` |
| SQL 可访问项目 | GET `/v1/ta/taIde/auth/listProject` | 可携带 projectId |
| 项目表 | GET `/v1/ta/taIde/auth/listProjectTable` | projectId |
| SQL 表字段 | GET `/v1/ta/taIde/auth/tableColumns` | projectId, catalog, schema, table，使用表列表中返回的值 |
| SQL 事件清单 | GET `/v1/ta/taIde/auth/eventList` | projectId |
| 当前用户查询历史 | GET `/v1/ta/taIde/auth/listUserQueryHistory` | 账号范围最近查询；CLI history 过滤当前有权限项目，可进一步按项目过滤 |
| 历史查询结果 | GET `/v1/ta/taIde/auth/getUserQueryHistoryResult` | queryId, reportId（空字符串）；CLI query-result 先核对权限和最近历史 |
| 语句书签 | GET `/v1/ta/taIde/auth/bookmarkList` | 当前用户；CLI bookmarks；已实测空列表，不代表有写权限 |
| 埋点入库统计 | GET `/v1/ta/bury/manage/info/count` | projectId, startTime, endTime；返回 list 和项目 total |
| 埋点错误详情 | GET `/v1/ta/bury/manage/info/getErrorDetail` | projectId, dataName, startTime, endTime |
| 最近正确数据 | GET `/v1/ta/bury/manage/live/getRecentCorrectData` | projectId；data.data 为样本行，data.num 为服务端数量 |
| 最近错误统计 | GET `/v1/ta/bury/manage/live/getLiveErrorData` | projectId；错误原因聚合含抽样原文，不能按单个事件直接解释总错误量 |
| 用户分群列表 | POST `/v1/ta/user/clusters/query?projectId=P` | JSON data.commonHeader.projectId, data.clusterTypes, data.pagerHeader.pageNum/pageSize |
| 完整查询结果 CSV | GET `/v1/ta/taIde/auth/downloadUserQueryHistoryResult` | queryId；已验证 Authorization 头足够，不必把 token 放入 URL |
| 事件权限分组 | GET `/v1/ta/auth/manage/data/getDefaultEventGroups` | projectId；分组中 `events[].eventName` 是 requiredEvents 的值 |
| 报表列表 | GET `/v1/ta/event/reportlist` | projectId；返回 reportId, reportName, reportModel 等 |
| 报表定义 | GET `/v1/ta/event/reportsearch` | projectId, reportId, searchSource=model_search；events 和 eventView 是 JSON 字符串 |
| 创建报表 | POST `/v1/ta/event/reportsave` | multipart，见下文 |
| 更新报表 | POST `/v1/ta/event/reportedit` | 前端另带 reportId，必要时 dashboardId。CLI 未实现更新 |
| 看板树 | GET `/v1/ta/dashboard/dashboard-tree` | projectId；privateFolders、spaces |
| 看板定义 | GET `/v1/ta/dashbord/dashbordsearch` | projectId、dashbordId、useCache=false；注意原接口拼写 |
| 新建看板 | POST `/v1/ta/dashboard/create-dashboard` | URL 参数 projectId、folderId、dashboardName、dashboardDesc、type=0；响应 dashbord_id/dashbord_name |
| 关联报表和布局 | POST `/v1/ta/dashboard/update-dashboard` | URL 参数 projectId；JSON dashboardId、reports、reportsVersion、uiConfig |
| 保存看板设置 | POST `/v1/ta/dashbord/saveDashboard` | multipart projectId、dashbordId、reportsVersion、zoneOffset、approximateOn、refreshType、refreshSchedule |

事件属性字段包括 columnName, columnDesc, columnType, selectType, propType, isValid。包含 `vprop_sql` 等虚拟属性，实际 SQL 可用列仍以 tableColumns 为准。禁止把不同项目的 eventId/propId 当作全局 ID。

看板 reports 元素为 `{reportId,reportModel,reportName,reportWidth:0}`，uiConfig 为 JSON 字符串 `{layout:[{i:"报表ID",x:0,y:0,w:4,h:4}]}`。每次修改前读取最新 reportsVersion，不猜版本号。创建、关联、设置是多个请求，不具有原子性；失败时保留已创建ID，先读回排查而非重新创建。CLI 只对本次新建私人看板执行关联与设置。详细分析与保存流程见 [dashboards.md](dashboards.md)。

## WebSocket 查询

地址：`wss://ntba.gte666.com/v1/ta-websocket/query/<runtime token>`。token 是协议要求的路径凭据，不要在日志/报表中输出该 URL。

发送 JSON 数组：

```json
["data", {
  "eventModel": 10,
  "projectId": 11769,
  "qp": "{\"events\":{\"sql\":\"SELECT 1 AS connectivity_check\",\"sqlVoParams\":[]},\"eventView\":{\"_sqlViewParams\":[]}}",
  "querySource": "sqlIde",
  "requestId": "WS_SQLIDE@@<unique-id>",
  "searchSource": "model_search"
}, {"channel":"ta"}]
```

忽略非 data 帧及不同 requestId 的消息。running 可能包含 hintMsg 和 progress。最终 frame[1].result 的 return_code 为 0，且 result.data.isSuccess 为 true 才能使用结果。result.data 包含 headers、二维 rows（有的版本可能返回对象行）、metas、queryId、elapsedTimeMillis、finishedTime、lineNumber 和 rawDataSize。保留返回的字符串 ID 和数值精度。

查询失败可能以 status 或 result.data.errorMsg 表达。不能仅凭 progress=100 或 status=success 认定 SQL 成功。CLI 对断线、失败和超时返回非零退出码，不重试。

WebSocket 可能只返回 1,000 行预览；例如实际 lineNumber=2,895 时 rows.length=1,000。必须比较完整行数，使用完整 CSV 下载接口或显式分页拿齐结果。不能将前 1,000 行当成全部漫画。CLI query --csv 已支持自动下载全量 CSV，JSON 的 resultTruncated 标识预览是否截断。

## SQL

已确认 `SELECT current_timezone()` 返回 UTC；SQL 使用 Presto/Trino 风格。项目表以实时表目录为准，常见 `ta.v_event_P`、`ta.v_user_P`。

- 特殊列用双引号引用，如 `"#event_time"`、`"#user_id"`、`"$part_date"`。
- `"$part_event"` 和 `"$part_date"` 是事件与日期分区字段，字段说明明确建议用于加速查询。
- `"#event_time"` 的 tableColumns 类型是 timestamp；SDK 时间、项目展示时区和分区语义需要通过小范围聚合核实，不因引擎 UTC 直接认定所有字段都存储 UTC。
- 同一用户表可能同时有平台名、操作系统、归因字段；依据需求选择准确维度，不能互相替代。
- 先看属性，再查有限范围的聚合。没有具体需求时只用 SELECT 常量验证连接。

## 创建 SQL 报表

必须先成功查询。Node FormData 自动生成 Content-Type 和 boundary，不照抄浏览器临时 boundary。

| multipart 字段 | 来源 |
| --- | --- |
| projectId | 当前项目 ID |
| reportModel | SQL 模型固定 10 |
| reportName | 用户要求的名称，前端上限 80 字 |
| reportDesc | 用户要求的说明，前端上限 80 字 |
| cacheSeconds | 展示缓存秒数，当前 helper 固定 0 |
| queryDurationMs | 本次 SQL 结果的 elapsedTimeMillis |
| qp | 下列 JSON 的字符串 |

```json
{
  "events": {"sql":"<verified SQL>", "sqlVoParams":[]},
  "eventView": {
    "requireReferredProjectPrivilege": null,
    "requiredEvents": ["app_start"],
    "sqlViewParams": []
  }
}
```

注意查询 qp 中使用 `_sqlViewParams`，保存 qp 中使用 `sqlViewParams`。用户提供的用户表查询抓包中 requiredEvents 是空数组，这个用法有效。事件表报表应保留真实事件权限列表。这里的 requireReferredProjectPrivilege=null 只复现当前单项目前端行为，不能据此擅自保存跨项目报表；跨项目需求须先核实对应权限参数。

原生分析仍使用相同 WebSocket：eventModel 0/1/2/3/4/7/12 分别为事件/留存/漏斗/属性/路径/分布/间隔，querySource 为 `module`，requestId 前缀分别为 `WS_EVENT@@` / `WS_RETENTION@@` / `WS_FUNNEL@@` / `WS_PROPERTY@@` / `WS_TRACE@@` / `WS_SCATTER@@` / `WS_INTERVAL@@`。qp 保留各模型的 events/eventView。原生结果未必包含 SQL 特有的 isSuccess、headers、rows，必须先检查 return_code，保留模型原始结果结构，不能套用 SQL CSV 逻辑。各模型配置用法见 [cli.md](cli.md)。

用户提供的保存请求没有 queryId、headers、rows 或 metas；queryId 仅用于本地审计和定位原查询。保存数据并非整份查询结果。

创建接口与前端参数已交叉核实。当前能力搭建未向远端新建测试报表；最终创建与保存后核验留在用户提出具体报表需求时执行。读取已有报表不会证明写入权限。
