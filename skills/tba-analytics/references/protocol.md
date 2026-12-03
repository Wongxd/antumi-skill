# TB Analytics — 逆向协议参考

部署 host 由浏览器中的 `location.host` 获取（自托管的数数/ThinkingData “TE”
控制台，品牌名为 “TB Analytics”）。所有路径都位于 `/v1/ta/...` 和
`/v1/ta-websocket/...` 下。本文供维护者扩展 Skill 或调试使用。

## 1. 鉴权模型

| 凭证 | 存储位置 | 用途 | 范围 |
|---|---|---|---|
| **token (uuid)** | `localStorage.ACCESS_TOKEN`（其中嵌有一个 36 字符 uuid） | WebSocket URL 路径；也用于 REST `Authorization` 值 | **每用户**，所有项目相同，随登录过期 |
| **projectId** | URL `#/dashboard/{projectId}_{dashbordId}`，或 `sessionStorage.CUR_PROJECT_ID` | 查询 payload、REST 查询参数 | 每项目（1234、5678 等） |
| **appid** (X-App-Id, 32 hex) | `TBA_PROJECT_INFO.projectInfoList[].appid` | REST header | 每项目 |
| **bundleId** (X-Bundle-Id) | `TBA_PROJECT_INFO.projectInfoList[].bundleId` | REST header | 每项目 |

- WebSocket **只需要路径中的 token**——已经通过打开新 socket（无 cookie、无 header）
  并获得真实结果来验证。随机 uuid 会得到
  `{"errorMsg":"未登录","status":"failed"}`，证实该 uuid 就是鉴权凭证。
- 切换项目**不会**改变 token（已在多个项目间验证为相同 uuid）。只有 projectId /
  appid / bundleId 会改变。
- REST `Authorization` header 值 = 字面字符串 `bearer <uuid>`
  （小写 `bearer`，保持稳定，不会轮换）。

`TBA_PROJECT_INFO.projectInfoList[]` 项字段：
`{appid, bundleId, companyId, deptName, projectId, projectName, roleName}`。

## 2. WebSocket 数据通道（CLI 使用的部分）

```
wss://<host>/v1/ta-websocket/query/<TOKEN>
```
文本帧，原始 JSON 数组（**不是** socket.io——没有数字前缀）。

**心跳**（客户端定期发送）：`["heartbeat", ""]`

### 2a. SQL 查询
发送：
```json
["data", {
  "eventModel": 10,
  "projectId": 1234,
  "qp": "{\"events\":{\"sql\":\"SELECT 1\",\"sqlVoParams\":[]},\"eventView\":{\"_sqlViewParams\":[]}}",
  "querySource": "sqlIde",
  "requestId": "WS_SQLIDE@@<anything-unique>",
  "searchSource": "model_search"
}, {"channel": "ta"}]
```
`qp` 是 JSON **字符串**（双重编码）。SQL 位于 `qp.events.sql`。

接收（最终帧；此前可能有 progress<100 的帧）：
```json
["data", {"progress":100, "requestId":"…", "status":"success",
  "result": {"data": {
     "headers": ["_col0"],
     "rows": [["1"]],
     "metas": [{"fieldName":"_col0","fieldOriginalType":"integer", …}],
     "queryId":"<query-id>",
     "lineNumber":1, "elapsedTimeMillis":381, "rawDataSize":"10B",
     "isSuccess":true
  }, "return_code":0, "return_message":"success"}
}]
```
失败帧：`["data", {"errorMsg":"未登录","progress":0,"status":"failed"}]`。

`result.data.rows` 只供前端预览，最多返回 1000 行。查询完成后应取
`result.data.queryId`，调用 §3 的 SQL 结果下载接口获取完整 CSV（最多 100 万行）。

### 2b. 看板卡片查询
发送：
```json
["data", {
  "projectId": 1234,
  "dashbordId": 5678,           // 注意：API 在所有地方都把 "dashboard" 拼成 "dashbord"
  "reportId": "9012",
  "qp": "{…卡片保存的可视化查询配置…}",
  "requestId": "1234_5678_9012-total@@<unique>"
}, {"channel": "ta"}]
```
接收：外层结构相同，但 `result.data` 是**时间序列**：
```json
{"x": ["2026-07-08"],
 "y": [{"示例指标": [
        {"group_cols": ["总体"], "values": ["1000"],
         "tongHuanBi": {"sum":"1000","last":{"time":"2026-07-08","value":"1000"}}}]}],
 "union_groups": [["总体"]], "group_num": 1}
```
卡片的 `qp` 很复杂（映射报表的 `eventView`/`events`）。最简单的方式是从浏览器
逐字抓取（见 §4），而不是手工构造。

## 3. REST 接口（用于发现 / 元数据）

每个 `/v1/ta/` 调用的通用 header：
`Accept: application/json`、`Content-Type: application/json`、
`Authorization: bearer <uuid>`、`X-App-Id: <appid>`、`X-Bundle-Id: <bundleId>`。

| Endpoint | Method | Params/body | Returns |
|---|---|---|---|
| `/v1/ta/dashboard/dashboard-tree` | GET | 项目通过 header 指定 | `data.privateFolders[]`，每项为 `{folderId, folderName, dashboards[]}` |
| `/v1/ta/dashbord/dashbordReportSearch` | GET | `?projectId&reportId&searchSource` | 一个报表定义：`{reportId, reportName, reportModel, eventView, events, …}` |
| `/v1/ta/dashbord/eventsInReports` | POST | — | 报表使用的事件 |
| `/v1/ta/event/model/meta/loadFiltProps` | POST | — | 过滤属性元数据 |
| `/v1/ta/taIde/auth/downloadUserQueryHistoryResult` | GET | `?queryId=<SQL queryId>&access_token=<uuid>` | 完整 SQL 结果 CSV（UTF-8 BOM，最多 100 万行） |

SQL 下载接口的鉴权形式与上面的元数据 REST 接口不同：浏览器实际请求把 token 放在
`access_token` 查询参数中。CLI 只在内存中构造该 URL，不输出 token；下载失败时也
不得把完整 URL 写入错误信息或日志。

`dashboard-tree` → `dashboards[]` 项字段：
`{dashbordId, dashbordName, dashboardDesc, projectId, uiConfig, refreshSchedule, createTime, updateTime, …}`。
**`uiConfig`** 字段（JSON 字符串）保存卡片布局，包括每张卡片的 `reportId`——
这就是枚举看板卡片的方式。

从头复现看板卡片的完整流程：
`dashboard-tree` → 选择一个看板 → 从 `uiConfig` 解析 reportId →
每张卡片调用 `dashbordReportSearch?reportId=…` → 构建 `qp` → 发送 WS 帧（§2b）。

### REST 鉴权注意事项（为什么 CLI 不调用 REST）
从应用外部回放这些 REST 调用（普通 fetch/curl，即使带上完全一致的已抓取 header
**和** cookie），会返回 HTTP 200 和
`{"return_code":-1006,"return_message":"您无权限操作"}`，而应用内部的相同调用
可以成功。`-1006` = 已鉴权但无权限（相对地，缺少 `Authorization` header 时
`-1001` = 未鉴权）。缺失的条件（服务端“当前项目”会话状态，或尚未发现的参数）
尚未完全破解。**依赖 REST 的工作应在浏览器中完成**，那里可以正常运行，然后将
结果导出给 CLI——这正是 `scripts/tba-dashboards.js` 自动完成的工作：遍历
`dashboard-tree`，提取每张卡片的 reportId（对 `uiConfig` 使用正则）+ 名称/定义
（`dashbordReportSearch`），并下载 `tba-dashboards-<pid>.json`，供
`tba.py dashboards` / `tba.py card` 使用。如果破解了浏览器外的 REST 鉴权，
就将它整合进 `tba.py`。

注意：不带 `--qp-file` 的 `tba.py card` 会从导出的定义构建 qp：
`{events, eventView}`——**实验性功能**；控制台可能会为某些报表类型添加更多 qp key。
数字不对时，使用 §4 的钩子抓取精确 qp。

## 4. 从浏览器获取卡片的 dashbordId / reportId / qp

在看板页面中打开 DevTools → Console。以下代码会钩住 WebSocket send 并记录下一次
卡片查询帧（然后刷新看板 / 某张卡片）：
```js
(() => {
  const o = WebSocket.prototype.send;
  window.__cards = [];
  WebSocket.prototype.send = function (d) {
    try {
      if (typeof d === "string" && d.indexOf('"reportId"') > -1) {
        const a = JSON.parse(d);
        window.__cards.push(a[1]); // 结构：{projectId, dashbordId, reportId, qp}
      }
    } catch (e) {}
    return o.call(this, d);
  };
  console.log("hooked — now click a card's refresh; then read window.__cards");
})();
```
然后将一张卡片的 payload 保存到文件，供 `tba.py card` 使用：
```js
copy(JSON.stringify(window.__cards[0]));   // 粘贴到 card.json；qp 是 "qp" 字段
```

## 5. 关注的前端存储 key
`localStorage`：`ACCESS_TOKEN`、`tokenInfo`、`oAuthLoginInfo`（都包含
uuid）、`TBA_PROJECT_INFO`（项目列表）、`TBA_MASTER_PROPS`、`SQL_QUERY`。
`sessionStorage`：`CUR_PROJECT_ID`、`TBA_PROJECT_INFO`、`commonStore`。
