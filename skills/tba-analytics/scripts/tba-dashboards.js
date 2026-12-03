/* ------------------------------------------------------------------ *
 * tba-dashboards.js —— 在 TB Analytics 浏览器页面中运行，为 `tba.py` CLI
 * 导出看板和卡片的 ID ↔ 名称映射。
 *
 * 必须在浏览器运行：看板列表 REST 接口会拒绝来自应用外部的回放请求
 *（-1006 无权限），但在应用自己的页面中可以正常调用。因此在这里枚举数据，
 * 再以文件形式交给 CLI。
 *
 * 使用方法
 *   1. 登录 TB Analytics Web 控制台，并切换到需要导出的项目（仅导出当前项目）。
 *   2. 打开开发者工具（F12）并进入 Console。
 *   3. 粘贴整个文件并按回车，等待绿色完成提示。
 *   4. 脚本会下载 `tba-dashboards-<projectId>.json`，将其移动到：
 *        mv ~/Downloads/tba-dashboards-*.json ~/.tba/
 *   5. 使用 CLI 检查：python3 .agents/skills/tba-analytics/scripts/tba.py dashboards
 *
 * 每个需要关注的项目都要单独执行一次：先在页面切换项目，再重新运行脚本。
 * 每个项目生成独立文件，CLI 会合并所有 ~/.tba/dashboards*.json。
 * 文件只在浏览器本地生成，不会发送到其他地方。
 * ------------------------------------------------------------------ */
(async function () {
  var FETCH_DEFS = true; // 同时保存每张卡片的查询定义，使 `tba.py card` 无需手动抓取 qp 即可回放。
                         // 设为 false 可加快导出，但只保留 ID 和名称。
  try {
    var host = location.host;

    // 1）会话 token（uuid）。
    var accTok = localStorage.getItem("ACCESS_TOKEN") || "";
    var m = accTok.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (!m) { console.error("[tba] No session token found. Are you logged in?"); return; }
    var token = m[0];

    // 2）当前项目及其 REST 请求头（appid / bundleId）。
    var curPid = null;
    try {
      curPid = JSON.parse(sessionStorage.getItem("CUR_PROJECT_ID") || "null");
      if (curPid && typeof curPid === "object") curPid = curPid.value;
    } catch (e) {}
    if (!curPid) {
      var mm = (location.hash || "").match(/dashboard\/(\d+)_/);
      if (mm) curPid = Number(mm[1]);
    }
    var projects = [];
    try {
      var info = JSON.parse(localStorage.getItem("TBA_PROJECT_INFO") || "{}");
      projects = info.projectInfoList || [];
    } catch (e) {}
    var proj = projects.find(function (p) { return String(p.projectId) === String(curPid); }) || projects[0];
    if (!proj) { console.error("[tba] No project info in localStorage.TBA_PROJECT_INFO."); return; }
    var pid = proj.projectId;
    console.log("[tba] exporting dashboards of project " + pid + " (" + proj.projectName + ") …");

    var headers = {
      "Accept": "application/json",
      "Content-Type": "application/json",
      "Authorization": "bearer " + token,
      "X-App-Id": proj.appid,
      "X-Bundle-Id": proj.bundleId,
    };
    async function getJson(url) {
      var r = await fetch(url, { headers: headers, credentials: "include" });
      var j = await r.json();
      if (j && j.return_code !== undefined && j.return_code !== 0) {
        throw new Error(url.split("?")[0] + " -> " + j.return_code + " " + (j.return_message || ""));
      }
      return j;
    }

    // 3）遍历整个看板树，查找 {dashbordId, uiConfig}，并携带最近的 folderName。
    // 响应结构可能变化，递归遍历更稳健。
    var tree = await getJson("/v1/ta/dashboard/dashboard-tree");
    var found = []; // 元素结构为 {folder, d}。
    (function walk(node, folder) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(function (n) { walk(n, folder); }); return; }
      if (node.dashbordId !== undefined && node.uiConfig !== undefined) {
        found.push({ folder: folder, d: node }); return;
      }
      var f = node.folderName || folder;
      Object.keys(node).forEach(function (k) { walk(node[k], f); });
    })(tree.data || tree, "");
    if (!found.length) {
      console.warn("[tba] dashboard-tree returned no dashboards — response was:", tree);
    }

    // 4）每个看板的 reportId 都位于 uiConfig JSON 字符串中。
    function reportIdsOf(d) {
      var ids = [], re = /reportId[\\"]*\s*:\s*[\\"]*(\d+)/g, s = String(d.uiConfig || ""), x;
      while ((x = re.exec(s))) if (ids.indexOf(x[1]) < 0) ids.push(x[1]);
      return ids;
    }

    // 5）按需解析每个报表的名称和查询定义。
    var nameFails = 0, defCount = 0;
    async function reportInfo(rid) {
      if (!FETCH_DEFS || nameFails >= 3) return { reportId: rid, name: null, def: null };
      try {
        var j = await getJson("/v1/ta/dashbord/dashbordReportSearch?projectId=" + pid +
                              "&reportId=" + rid + "&searchSource=dashbord");
        var de = j.data || {};
        defCount++;
        return { reportId: rid, name: de.reportName || null,
                 def: (de.events || de.eventView) ? { events: de.events, eventView: de.eventView,
                                                      reportModel: de.reportModel } : null };
      } catch (e) {
        nameFails++; // 连续失败 3 次后停止尝试，通常是接口或权限问题。
        if (nameFails === 3) console.warn("[tba] report-name lookups keep failing — exporting ids only.", e);
        return { reportId: rid, name: null, def: null };
      }
    }

    var folders = {}; // folderName 到 dashboards[] 的映射。
    for (var i = 0; i < found.length; i++) {
      var f = found[i], d = f.d, rids = reportIdsOf(d), reports = [];
      for (var k = 0; k < rids.length; k++) {
        reports.push(await reportInfo(rids[k])); // 串行请求，避免给后端造成过大压力。
      }
      var fn = f.folder || "(root)";
      (folders[fn] = folders[fn] || []).push({
        dashbordId: d.dashbordId,
        name: d.dashbordName || d.name || "",
        reports: reports,
      });
      console.log("[tba]   " + (i + 1) + "/" + found.length + "  [" + d.dashbordId + "] " +
                  (d.dashbordName || "") + "  (" + rids.length + " cards)");
    }

    var out = {
      host: host,
      projectId: pid,
      projectName: proj.projectName,
      exportedAt: new Date().toISOString(),
      folders: Object.keys(folders).map(function (fn) {
        return { folderName: fn, dashboards: folders[fn] };
      }),
      _note: "produced by tba-dashboards.js; read with `tba.py dashboards`; re-run to refresh",
    };
    var text = JSON.stringify(out, null, 2);
    var blob = new Blob([text], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "tba-dashboards-" + pid + ".json";
    document.body.appendChild(a); a.click(); a.remove();

    var nDash = found.length;
    console.log("%c[tba] exported " + nDash + " dashboards, " + defCount + " card defs → tba-dashboards-" +
                pid + ".json", "color:#2e7d32;font-weight:bold");
    console.log("[tba] move it:  mv ~/Downloads/tba-dashboards-" + pid + ".json ~/.tba/");
  } catch (err) {
    console.error("[tba] dashboards export failed:", err);
    console.error("[tba] fallback: use the WS-hook snippet in references/protocol.md §4 to capture card ids/qp.");
  }
})();
