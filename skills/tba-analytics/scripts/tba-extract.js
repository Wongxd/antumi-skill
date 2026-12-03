/* ------------------------------------------------------------------ *
 * tba-extract.js —— 在 TB Analytics 浏览器页面中运行，导出 `tba.py` CLI
 * 所需的会话 token 和项目列表。
 *
 * 使用方法
 *   1. 登录 TB Analytics Web 控制台。
 *   2. 打开开发者工具（F12）并进入 Console。
 *   3. 粘贴整个文件并按回车。
 *   4. 脚本会下载 `tba-config.json`，将其移动到 ~/.tba/config.json：
 *        mkdir -p ~/.tba && mv ~/Downloads/tba-config.json ~/.tba/config.json
 *
 * token 属于用户级别（所有项目共用），并随登录会话过期。查询报告
 * “未登录 / expired”时重新运行本脚本。文件只在浏览器本地生成，不会发送到其他地方。
 * ------------------------------------------------------------------ */
(function () {
  try {
    var host = location.host;

    // 1）会话 token（uuid）存放在 localStorage.ACCESS_TOKEN 中。
    var accTok = localStorage.getItem("ACCESS_TOKEN") || "";
    var m = accTok.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (!m) {
      console.error("[tba] Could not find the session token. Are you logged in?");
      return;
    }
    var token = m[0];

    // 2）项目列表来自 TBA_PROJECT_INFO.projectInfoList。
    var projects = [];
    try {
      var info = JSON.parse(localStorage.getItem("TBA_PROJECT_INFO") || "{}");
      (info.projectInfoList || []).forEach(function (p) {
        projects.push({
          projectId: p.projectId,
          name: p.projectName,
          appid: p.appid,        // X-App-Id，仅 REST 和看板列表接口需要。
          bundleId: p.bundleId,  // REST 请求头 X-Bundle-Id。
        });
      });
    } catch (e) {}

    // 3）优先把当前项目设为默认项目。
    var curPid = null;
    try {
      curPid = JSON.parse(sessionStorage.getItem("CUR_PROJECT_ID") || "null");
      if (curPid && typeof curPid === "object") curPid = curPid.value;
    } catch (e) {}
    if (!curPid) {
      var mm = (location.hash || "").match(/dashboard\/(\d+)_/);
      if (mm) curPid = Number(mm[1]);
    }

    var cfg = {
      host: host,
      token: token,
      defaultProjectId: curPid || (projects[0] && projects[0].projectId) || null,
      projects: projects,
      _note: "token is per-user and expires with your login session; re-run tba-extract.js to refresh",
    };

    var text = JSON.stringify(cfg, null, 2);

    // 下载 tba-config.json。
    var blob = new Blob([text], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "tba-config.json";
    document.body.appendChild(a);
    a.click();
    a.remove();

    // 同时尝试写入剪贴板作为兜底。
    try { if (navigator.clipboard) navigator.clipboard.writeText(text); } catch (e) {}

    console.log(
      "%c[tba] exported tba-config.json  (" + projects.length + " projects, default=" + cfg.defaultProjectId + ")",
      "color:#2e7d32;font-weight:bold"
    );
    console.log("[tba] move it:  mkdir -p ~/.tba && mv ~/Downloads/tba-config.json ~/.tba/config.json");
    console.log("[tba] then verify from the terminal:  python3 .agents/skills/tba-analytics/scripts/tba.py doctor");
  } catch (err) {
    console.error("[tba] extract failed:", err);
  }
})();
