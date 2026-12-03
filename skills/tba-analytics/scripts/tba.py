#!/usr/bin/env python3
"""
tba.py —— 从命令行查询 TB Analytics（数数/ThinkingData）。

位于 https://<host>/#/action-analysis/sql/... 的 Web 控制台及其看板通过
WebSocket（并非 REST 接口）执行所有查询。鉴权仅依赖放在 WebSocket URL 路径中的
用户会话 token（uuid）。本工具直接实现该协议，方便从终端或脚本执行 SQL 并拉取
看板卡片数据。

  connect  wss://<host>/v1/ta-websocket/query/<TOKEN>
  send     ["data", {payload...}, {"channel":"ta"}]
  recv     ["data", {"progress":100, "result":{"data":{...}}, "return_code":0}]

鉴权只使用 URL 路径中的 <TOKEN>，WebSocket 不需要 cookie 或额外请求头。token
属于用户级别（所有项目共用），并随登录会话过期；使用浏览器脚本刷新（参见
`tba.py token-help`）。

配置文件 ~/.tba/config.json（由 scripts/tba-extract.js 生成）：
  {
    "host": "analytics.example.com",
    "token": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    "defaultProjectId": 1234,
    "projects": [ {"projectId": 1234, "name": "my_project"}, ... ]
  }
环境变量覆盖项：TBA_TOKEN、TBA_HOST、TBA_PROJECT_ID、TBA_CONFIG。

在项目根目录执行：
  python3 .agents/skills/tba-analytics/scripts/tba.py <command>

用法
  tba.py doctor                                     # 检查依赖、配置和 token 活性
  tba.py token-help                                 # 查看 token 提取或刷新步骤
  tba.py projects                                   # 列出配置中的项目（id 和名称）
  tba.py use <name|id>                              # 设置默认项目（写入配置）
  tba.py sql "SELECT 1"                             # 在默认项目中执行 SQL
  tba.py sql -p <name|id> "SELECT count(*) FROM ..."    # 按名称或 id 选择项目
  tba.py sql --format csv "SELECT ..." > out.csv
  tba.py sql -f query.sql                           # 从文件读取 SQL
  echo "SELECT 1" | tba.py sql                      # 从标准输入读取 SQL
  tba.py events [--days 7]                          # 事件清单：名称、行数和用户数
  tba.py sample <event> [--date D] [-n 3]           # 采样事件并只显示非空字段
  tba.py dashboards [filter]                        # 列出已导出的看板和卡片映射
  tba.py card -d <dashbordId> -r <reportId>         # 回放看板卡片查询

依赖：Python 3 和 websockets（安装命令：pip3 install websockets）。
"""
import asyncio
import inspect
import json
import os
import sys
import time
import argparse
import codecs
import csv
import tempfile
import urllib.error
import urllib.parse
import urllib.request

try:
    import websockets
except ImportError:
    sys.exit("缺少 websockets 依赖。请先运行：pip3 install websockets")

DEFAULT_CONFIG_PATH = os.path.expanduser(os.environ.get("TBA_CONFIG", "~/.tba/config.json"))
CLI_RUN = "python3 .agents/skills/tba-analytics/scripts/tba.py"


# --------------------------------------------------------------------------- #
# 配置
# --------------------------------------------------------------------------- #
def load_config():
    cfg = {"host": "", "token": "", "defaultProjectId": None, "projects": []}
    path = DEFAULT_CONFIG_PATH
    if os.path.exists(path):
        try:
            with open(path) as f:
                cfg.update(json.load(f))
        except Exception as e:
            sys.exit("Bad config %s: %s" % (path, e))
    # 使用环境变量覆盖配置文件。
    cfg["host"] = os.environ.get("TBA_HOST", cfg.get("host") or "").strip()
    if os.environ.get("TBA_TOKEN"):
        cfg["token"] = os.environ["TBA_TOKEN"].strip()
    if os.environ.get("TBA_PROJECT_ID"):
        cfg["defaultProjectId"] = os.environ["TBA_PROJECT_ID"].strip()
    return cfg


def resolve_project(cfg, wanted):
    """将空值、数字 id 或项目名解析为字符串形式的 projectId。"""
    if wanted is None:
        pid = cfg.get("defaultProjectId")
        if not pid:
            projs = cfg.get("projects") or []
            if len(projs) == 1:
                return str(projs[0]["projectId"])
            sys.exit("No project given and no defaultProjectId in config. Use -p <name|id>, "
                     "or run `%s projects`." % CLI_RUN)
        return str(pid)
    wanted = str(wanted)
    if wanted.isdigit():
        return wanted
    for p in cfg.get("projects") or []:
        if str(p.get("name", "")).lower() == wanted.lower():
            return str(p["projectId"])
    # 再尝试唯一的项目名子串匹配。
    hits = [p for p in cfg.get("projects") or [] if wanted.lower() in str(p.get("name", "")).lower()]
    if len(hits) == 1:
        return str(hits[0]["projectId"])
    if len(hits) > 1:
        sys.exit("Ambiguous project '%s': %s" % (wanted, ", ".join(p["name"] for p in hits)))
    sys.exit("Unknown project '%s'. Run `%s projects` to list them." % (wanted, CLI_RUN))


def require_token(cfg):
    if not cfg.get("token"):
        sys.exit(("No token. Fetch it with the browser snippet — run `%s token-help`.\n"
                  "Then save ~/.tba/config.json or set TBA_TOKEN=<uuid>.") % CLI_RUN)
    return cfg["token"]


def require_host(cfg):
    host = (cfg.get("host") or "").strip()
    if not host:
        sys.exit(("No host. Generate ~/.tba/config.json with the browser snippet, "
                  "or set TBA_HOST=<console host> together with TBA_TOKEN."))
    return host


# --------------------------------------------------------------------------- #
# WebSocket 传输
# --------------------------------------------------------------------------- #
async def ws_query(cfg, payload, timeout):
    """发送一个 ["data", payload, {channel:ta}] 帧并返回最终结果字典。"""
    host, token = require_host(cfg), cfg["token"]
    url = "wss://%s/v1/ta-websocket/query/%s" % (host, token)
    frame = ["data", payload, {"channel": "ta"}]

    connect_options = {"max_size": None, "open_timeout": 20}
    # websockets 15+ 会自动读取系统代理；关闭该行为可避免引入额外的 SOCKS 依赖。
    if "proxy" in inspect.signature(websockets.connect).parameters:
        connect_options["proxy"] = None

    async with websockets.connect(url, **connect_options) as ws:
        await ws.send(json.dumps(frame, ensure_ascii=False))

        async def heartbeat():
            try:
                while True:
                    await asyncio.sleep(10)
                    await ws.send(json.dumps(["heartbeat", ""]))
            except Exception:
                pass
        hb = asyncio.create_task(heartbeat())
        try:
            while True:
                raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                if not isinstance(msg, list) or not msg or msg[0] != "data":
                    continue
                body = msg[1] if len(msg) > 1 else {}
                if body.get("status") == "failed" or body.get("errorMsg"):
                    err = body.get("errorMsg") or body.get("return_message") or "query failed"
                    if "未登录" in err or "登录" in err:
                        err += "  → token expired; refresh it (tba.py token-help)"
                    return {"error": err}
                if body.get("progress") == 100 and body.get("result") is not None:
                    return {"result": body["result"]}
                # 其余情况是中间进度帧，继续读取。
        finally:
            hb.cancel()


def sql_payload(sql, project_id):
    qp = {"events": {"sql": sql, "sqlVoParams": []}, "eventView": {"_sqlViewParams": []}}
    return {
        "eventModel": 10,
        "projectId": int(project_id),
        "qp": json.dumps(qp, ensure_ascii=False),
        "querySource": "sqlIde",
        "requestId": "WS_SQLIDE@@cli%d" % int(time.time() * 1000),
        "searchSource": "model_search",
    }


def card_payload(project_id, dashboard_id, report_id, qp, captured=None):
    # qp 可以是字典，也可以是已经序列化的字符串。
    qp_str = qp if isinstance(qp, str) else json.dumps(qp, ensure_ascii=False)
    if captured:
        payload = dict(captured)
        captured_report_id = captured.get("reportId", report_id)
        request_prefix = str(captured.get("requestId") or
                             "%s_%s_%s-cli" % (project_id, dashboard_id, report_id)).split("@@", 1)[0]
        payload.update({
            "projectId": int(project_id),
            "dashbordId": int(dashboard_id),
            "reportId": captured_report_id,
            "qp": qp_str,
            "requestId": "%s@@cli%d" % (request_prefix, int(time.time() * 1000)),
        })
        return payload
    return {
        "projectId": int(project_id),
        "dashbordId": int(dashboard_id),   # API 中固定拼写为 dashbord。
        "reportId": str(report_id),
        "qp": qp_str,
        "requestId": "%s_%s_%s-cli@@%d" % (project_id, dashboard_id, report_id, int(time.time() * 1000)),
    }


# 这些后端错误通常是瞬态抖动（OSS 403 签名、Iceberg split、内部超时），值得自动重试。
# 故意不包含“未登录”：过期 token 不会自行恢复。
TRANSIENT_ERRORS = ("403", "Signature", "Iceberg split", "internal error",
                    "timeout", "Forbidden", "Connection reset")

SQL_DOWNLOAD_PATH = "/v1/ta/taIde/auth/downloadUserQueryHistoryResult"


def run_with_retry(cfg, payload_fn, timeout, tries):
    """通过 WebSocket 执行 payload_fn()，遇到瞬态后端错误时退避重试。

    错误可能出现在失败状态帧的 res['error']，也可能藏在进度为 100 的
    result.data.errorMsg 中，因此两处都要检查。
    """
    tries = max(1, tries)
    last = None
    for i in range(tries):
        if i:
            sys.stderr.write("# retry %d/%d after transient error: %s\n" % (i, tries - 1, last))
            time.sleep(3 + 2 * i)
        try:
            res = asyncio.run(ws_query(cfg, payload_fn(), timeout))
        except Exception as e:
            last = "%s: %s" % (type(e).__name__, e)
            continue
        err = res.get("error") or ((res.get("result") or {}).get("data") or {}).get("errorMsg")
        if err:
            err = str(err)
            if any(k in err for k in TRANSIENT_ERRORS) and "未登录" not in err:
                last = err
                continue
            return {"error": err}
        return res
    return {"error": "retries exhausted (%d tries); last error: %s" % (tries, last)}


def _download_sql_csv(cfg, query_id, timeout):
    """用 SQL 查询完成后的 queryId 下载完整 CSV，并返回可重复读取的临时文件。"""
    if not query_id:
        sys.exit("Query completed without queryId; cannot download the full result.")

    host = require_host(cfg)
    token = require_token(cfg)
    query = urllib.parse.urlencode({"queryId": query_id, "access_token": token})
    url = "https://%s%s?%s" % (host, SQL_DOWNLOAD_PATH, query)
    request = urllib.request.Request(url, headers={"Accept": "text/csv,*/*;q=0.8"})
    spool = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024, mode="w+b")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                spool.write(chunk)
    except urllib.error.HTTPError as e:
        spool.close()
        sys.exit("Full-result download failed: HTTP %s %s" % (e.code, e.reason))
    except urllib.error.URLError:
        spool.close()
        sys.exit("Full-result download failed: network error")
    except Exception as e:
        spool.close()
        sys.exit("Full-result download failed: %s" % type(e).__name__)

    size = spool.tell()
    spool.seek(0)
    prefix = spool.read(4096).decode("utf-8-sig", errors="replace").lstrip()
    spool.seek(0)
    if prefix.startswith("{") or prefix.startswith("["):
        raw = spool.read().decode("utf-8-sig", errors="replace")
        spool.close()
        try:
            body = json.loads(raw)
        except Exception:
            sys.exit("Full-result download returned JSON-like data instead of CSV.")
        if isinstance(body, dict):
            err = (body.get("return_message") or body.get("errorMsg") or
                   body.get("message") or body.get("msg"))
            if err:
                if "未登录" in str(err) or "登录" in str(err):
                    err = "%s  → token expired; refresh it (tba.py token-help)" % err
                sys.exit("Full-result download failed: %s" % err)
        sys.exit("Full-result download returned JSON instead of CSV.")
    if size == 0:
        spool.close()
        sys.exit("Full-result download returned an empty response.")
    return spool, size


def _open_download_csv(spool):
    spool.seek(0)
    text = codecs.getreader("utf-8-sig")(spool)
    return text, csv.reader(text)


def download_and_emit_sql(cfg, preview_data, fmt, timeout):
    """忽略 WS 的最多 1000 行预览，下载并输出完整 SQL 查询结果。"""
    query_id = preview_data.get("queryId")
    spool, size = _download_sql_csv(cfg, query_id, timeout)
    row_count = 0
    try:
        text, reader = _open_download_csv(spool)
        headers = next(reader, [])
        if not headers:
            sys.exit("Full-result download contained no CSV header.")

        if fmt == "csv":
            writer = csv.writer(sys.stdout)
            writer.writerow(headers)
            for row in reader:
                writer.writerow(row)
                row_count += 1
        elif fmt == "json":
            sys.stdout.write('{\n  "headers": ')
            json.dump(headers, sys.stdout, ensure_ascii=False)
            sys.stdout.write(',\n  "rows": [')
            first = True
            for row in reader:
                if not first:
                    sys.stdout.write(",")
                sys.stdout.write("\n    ")
                json.dump(row, sys.stdout, ensure_ascii=False)
                first = False
                row_count += 1
            meta = "queryId=%s rows=%s elapsed=%sms size=%sB source=download" % (
                query_id, row_count, preview_data.get("elapsedTimeMillis"), size)
            sys.stdout.write('\n  ],\n  "meta": ')
            json.dump(meta, sys.stdout, ensure_ascii=False)
            sys.stdout.write("\n}\n")
            return
        else:
            widths = [len(str(h)) for h in headers]
            for row in reader:
                for i in range(len(headers)):
                    widths[i] = max(widths[i], len(str(row[i])) if i < len(row) else 0)
                row_count += 1

            text, reader = _open_download_csv(spool)
            next(reader, None)
            print(" | ".join(str(h).ljust(widths[i]) for i, h in enumerate(headers)))
            print("-+-".join("-" * w for w in widths))
            for row in reader:
                print(" | ".join(
                    (str(row[i]) if i < len(row) else "").ljust(widths[i])
                    for i in range(len(headers))))

        meta = "queryId=%s rows=%s elapsed=%sms size=%sB source=download" % (
            query_id, row_count, preview_data.get("elapsedTimeMillis"), size)
        sys.stderr.write("# " + meta + "\n")
    finally:
        spool.close()


# --------------------------------------------------------------------------- #
# 看板导出（由浏览器中的 scripts/tba-dashboards.js 生成）
# --------------------------------------------------------------------------- #
def load_dashboard_exports():
    """读取所有 ~/.tba/dashboards*.json（每个项目一份导出文件）。"""
    import glob
    out = []
    for path in sorted(glob.glob(os.path.expanduser("~/.tba/dashboards*.json"))):
        try:
            with open(path) as f:
                data = json.load(f)
        except Exception as e:
            sys.stderr.write("# skipping unreadable %s: %s\n" % (path, e))
            continue
        out.extend(data if isinstance(data, list) else [data])
    return out


def qp_from_dashboards_export(pid, dashboard_id, report_id):
    """从导出的报表定义构造卡片 qp；未导出时返回 None。"""
    for ex in load_dashboard_exports():
        if str(ex.get("projectId")) != str(pid):
            continue
        for folder in ex.get("folders") or []:
            for d in folder.get("dashboards") or []:
                if str(d.get("dashbordId")) != str(dashboard_id):
                    continue
                for r in d.get("reports") or []:
                    if str(r.get("reportId")) == str(report_id) and r.get("def"):
                        de = r["def"]
                        qp = {k: de[k] for k in ("events", "eventView") if k in de}
                        return qp or None
    return None


# --------------------------------------------------------------------------- #
# 输出
# --------------------------------------------------------------------------- #
def emit_sql(res, fmt):
    if "error" in res:
        sys.exit("Query failed: %s" % res["error"])
    data = res["result"].get("data", {})
    headers = data.get("headers", [])
    rows = data.get("rows", [])
    meta = "queryId=%s rows=%s elapsed=%sms size=%s" % (
        data.get("queryId"), data.get("lineNumber"),
        data.get("elapsedTimeMillis"), data.get("rawDataSize"))
    if fmt == "json":
        print(json.dumps({"headers": headers, "rows": rows, "meta": meta}, ensure_ascii=False, indent=2))
        return
    if fmt == "csv":
        import csv
        w = csv.writer(sys.stdout)
        w.writerow(headers)
        w.writerows(rows)
        sys.stderr.write("# " + meta + "\n")
        return
    _print_table(headers, rows)
    sys.stderr.write("# " + meta + "\n")


def emit_card(res, fmt):
    if "error" in res:
        sys.exit("Query failed: %s" % res["error"])
    data = res["result"].get("data", {})
    if fmt == "json" or "x" not in data:
        print(json.dumps(data, ensure_ascii=False, indent=2))
        return
    # 看板时间序列结构：{x:[...], y:[{metricName:[{group_cols, values}]}]}
    x = data.get("x", [])
    print("x: " + ", ".join(map(str, x)))
    for series in data.get("y", []):
        for metric, groups in series.items():
            for g in groups:
                cols = "/".join(map(str, g.get("group_cols", []))) or "总体"
                print("%s [%s]: %s" % (metric, cols, ", ".join(map(str, g.get("values", [])))))


def _print_table(headers, rows):
    cols = len(headers)
    widths = [len(str(h)) for h in headers]
    for r in rows:
        for i in range(cols):
            widths[i] = max(widths[i], len(str(r[i])) if i < len(r) else 0)
    def line(cells):
        return " | ".join(str(c).ljust(widths[i]) for i, c in enumerate(cells))
    print(line(headers))
    print("-+-".join("-" * w for w in widths))
    for r in rows:
        print(line(r))


# --------------------------------------------------------------------------- #
# 子命令
# --------------------------------------------------------------------------- #
def cmd_projects(args, cfg):
    projs = cfg.get("projects") or []
    if not projs:
        print("No projects in config. Run `%s token-help` to (re)generate ~/.tba/config.json." % CLI_RUN)
        return
    dflt = str(cfg.get("defaultProjectId") or "")
    for p in projs:
        star = " *" if str(p["projectId"]) == dflt else ""
        print("%-8s  %s%s" % (p["projectId"], p.get("name", ""), star))


def cmd_sql(args, cfg):
    require_token(cfg)
    pid = resolve_project(cfg, args.project)
    if args.file:
        with open(args.file) as f:
            sql = f.read()
    else:
        sql = args.sql if args.sql else sys.stdin.read()
    sql = sql.strip().rstrip(";")
    if not sql:
        sys.exit("No SQL provided.")
    res = run_with_retry(cfg, lambda: sql_payload(sql, pid), args.timeout, args.tries)
    if "error" in res:
        sys.exit("Query failed: %s" % res["error"])
    data = res["result"].get("data", {})
    err = data.get("errorMsg")
    if err:
        sys.exit("Query failed: %s" % err)
    download_and_emit_sql(cfg, data, args.format, args.timeout)


def cmd_card(args, cfg):
    require_token(cfg)
    pid = resolve_project(cfg, args.project)
    captured_payload = None
    if args.qp_file:
        with open(args.qp_file) as f:
            raw = f.read()
        try:
            qp = json.loads(raw)
        except Exception:
            qp = raw  # 允许直接传入预序列化的 qp 字符串。
        # 完整的浏览器捕获载荷需要保留外层查询字段，再取出 qp。
        if isinstance(qp, dict) and "qp" in qp and ("reportId" in qp or "dashbordId" in qp):
            captured_payload = qp
            qp = qp["qp"]
    else:
        qp = qp_from_dashboards_export(pid, args.dashboard, args.report)
        if qp is None:
            sys.exit("No --qp-file given and report %s not found (with a def) in ~/.tba/dashboards*.json.\n"
                     "Either export dashboards with .agents/skills/tba-analytics/scripts/tba-dashboards.js, or capture the card's qp\n"
                     "with the WS-hook snippet (.agents/skills/tba-analytics/references/protocol.md §4) and pass --qp-file." % args.report)
        sys.stderr.write("# qp built from exported report def (experimental) — if results look wrong,\n"
                         "# capture the real qp via .agents/skills/tba-analytics/references/protocol.md §4 and use --qp-file.\n")
    res = run_with_retry(cfg, lambda: card_payload(pid, args.dashboard, args.report, qp, captured_payload),
                         args.timeout, args.tries)
    emit_card(res, args.format)


def cmd_events(args, cfg):
    """统计最近 N 个完整日期的事件清单，作为 schema 探索入口。"""
    import datetime
    require_token(cfg)
    pid = resolve_project(cfg, args.project)
    end = datetime.date.today() - datetime.timedelta(days=1)   # 今天入库较晚，因此截止到昨天。
    start = end - datetime.timedelta(days=max(1, args.days) - 1)
    sql = ('SELECT "$part_event" AS event, count(*) AS n_rows, '
           'count(distinct "#user_id") AS n_users '
           'FROM v_event_%s WHERE "$part_date" BETWEEN \'%s\' AND \'%s\' '
           'GROUP BY 1 ORDER BY 2 DESC' % (pid, start, end))
    sys.stderr.write("# window %s .. %s (yesterday-inclusive; today's partition ingests late)\n"
                     % (start, end))
    res = run_with_retry(cfg, lambda: sql_payload(sql, pid), args.timeout, args.tries)
    emit_sql(res, args.format)


def cmd_sample(args, cfg):
    """打印指定事件的少量样本，仅显示非空字段，以查看真实列结构。"""
    import datetime
    require_token(cfg)
    pid = resolve_project(cfg, args.project)
    day = args.date or str(datetime.date.today() - datetime.timedelta(days=1))
    sql = ('SELECT * FROM v_event_%s WHERE "$part_date"=\'%s\' AND "$part_event"=\'%s\' LIMIT %d'
           % (pid, day, args.event.replace("'", "''"), max(1, args.n)))
    res = run_with_retry(cfg, lambda: sql_payload(sql, pid), args.timeout, args.tries)
    if "error" in res:
        sys.exit("Query failed: %s" % res["error"])
    data = res["result"].get("data", {})
    headers, rows = data.get("headers", []), data.get("rows", [])
    if args.format == "json":
        print(json.dumps({"headers": headers, "rows": rows}, ensure_ascii=False, indent=2))
        return
    if not rows:
        sys.exit("No rows for event '%s' on %s — try another --date (that partition may be empty), "
                 "or check the name with `%s events`." % (args.event, day, CLI_RUN))
    for i, r in enumerate(rows):
        print("--- row %d ---" % (i + 1))
        for h, v in zip(headers, r):
            if v is None or v == "" or v == "null":
                continue
            v = str(v)
            print("  %s: %s" % (h, v if len(v) <= 200 else v[:200] + "…"))
    sys.stderr.write("# %d row(s), %d columns total (empty fields hidden; --format json for raw)\n"
                     % (len(rows), len(headers)))


def cmd_use(args, cfg):
    pid = resolve_project(cfg, args.project)
    path = DEFAULT_CONFIG_PATH
    if not os.path.exists(path):
        sys.exit("No config at %s — do the setup first (%s token-help)." % (path, CLI_RUN))
    with open(path) as f:
        raw_cfg = json.load(f)
    raw_cfg["defaultProjectId"] = int(pid)
    with open(path, "w") as f:
        json.dump(raw_cfg, f, ensure_ascii=False, indent=2)
    name = next((p.get("name", "") for p in cfg.get("projects") or []
                 if str(p.get("projectId")) == pid), "")
    print("default project -> %s  %s  (saved to %s)" % (pid, name, path))


def cmd_dashboards(args, cfg):
    exports = load_dashboard_exports()
    if not exports:
        print("No dashboard export found (~/.tba/dashboards*.json). To create one:")
        print("  1. Open the TB Analytics console in your browser (logged in, on the project you want).")
        print("  2. DevTools (F12) -> Console -> paste .agents/skills/tba-analytics/scripts/tba-dashboards.js.")
        print("  3. mv ~/Downloads/tba-dashboards-*.json ~/.tba/")
        return
    q = (args.filter or "").lower()
    for ex in exports:
        shown = False
        for folder in ex.get("folders") or []:
            for d in folder.get("dashboards") or []:
                dash_hit = (not q) or q in str(d.get("name", "")).lower()
                reports = d.get("reports") or []
                hits = reports if dash_hit else [
                    r for r in reports if q in str(r.get("name", "")).lower()]
                if not hits and not dash_hit:
                    continue
                if not shown:
                    print("== project %s  %s" % (ex.get("projectId"), ex.get("projectName") or ""))
                    shown = True
                print("  [%s] %s  (folder: %s)" % (
                    d.get("dashbordId"), d.get("name", ""), folder.get("folderName", "")))
                for r in hits:
                    print("      report %-10s %s%s" % (
                        r.get("reportId"), r.get("name") or "(name unknown)",
                        "" if r.get("def") else "  [no def — card replay needs --qp-file]"))


def cmd_doctor(args, cfg):
    import re
    ok = True
    print("tba doctor")
    print("  [ok] python %s, websockets %s" % (
        sys.version.split()[0], getattr(websockets, "__version__", "?")))
    # 配置文件
    if os.path.exists(DEFAULT_CONFIG_PATH):
        print("  [ok] config: %s" % DEFAULT_CONFIG_PATH)
    elif os.environ.get("TBA_TOKEN"):
        print("  [ok] config: env (TBA_TOKEN%s)" %
              (", TBA_PROJECT_ID" if os.environ.get("TBA_PROJECT_ID") else ""))
    else:
        print("  [!!] no config found. Setup takes ~2 minutes:")
        print("       run `%s token-help` and follow the steps, then re-run `%s doctor`." % (CLI_RUN, CLI_RUN))
        sys.exit(1)
    # 控制台地址
    host = (cfg.get("host") or "").strip()
    if host:
        print("  [ok] host: %s" % host)
    else:
        print("  [!!] host missing — regenerate config or set TBA_HOST=<console host>")
        ok = False
    # 登录凭证
    tok = cfg.get("token") or ""
    if re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", tok, re.I):
        print("  [ok] token present (%s…%s)" % (tok[:4], tok[-4:]))
    else:
        print("  [!!] token missing or malformed — refresh it: %s token-help" % CLI_RUN)
        ok = False
    # 项目和默认项目
    projs = cfg.get("projects") or []
    dflt = cfg.get("defaultProjectId")
    print("  [%s] %d project(s) in config" % ("ok" if projs else "--", len(projs)))
    if dflt:
        name = next((p.get("name", "") for p in projs
                     if str(p.get("projectId")) == str(dflt)), "")
        print("  [ok] default project: %s  %s" % (dflt, name))
    else:
        print("  [--] no default project — pick one:  %s projects && %s use <name|id>" % (CLI_RUN, CLI_RUN))
    # 在线查询
    if ok and (dflt or projs):
        pid = str(dflt or projs[0]["projectId"])
        sys.stdout.write("  [..] live check: SELECT 1 on project %s … " % pid)
        sys.stdout.flush()
        try:
            res = asyncio.run(ws_query(cfg, sql_payload("SELECT 1", pid), 30))
        except Exception as e:
            res = {"error": "%s: %s" % (type(e).__name__, e)}
        err = res.get("error") or ((res.get("result") or {}).get("data") or {}).get("errorMsg")
        if err:
            print("FAILED")
            print("  [!!] %s" % err)
            if "未登录" in str(err) or "登录" in str(err):
                print("       token expired — refresh it: %s token-help" % CLI_RUN)
            ok = False
        else:
            print("ok")
    # 看板导出（可选）
    n = len(load_dashboard_exports())
    print("  [%s] dashboard export: %s  (optional — see .agents/skills/tba-analytics/scripts/tba-dashboards.js)" %
          ("ok" if n else "--", "%d project(s)" % n if n else "none"))
    # 认知库（在 onboarding 期间建立，参见 SKILL.md）
    kdir = os.path.expanduser("~/.tba/knowledge")
    kprojects = sorted(d for d in (os.listdir(kdir) if os.path.isdir(kdir) else [])
                       if os.path.isdir(os.path.join(kdir, d)))
    print("  [%s] knowledge base: %s" %
          ("ok" if kprojects else "--",
           "project(s) " + ", ".join(kprojects) if kprojects
           else "none yet — built step-by-step during onboarding (SKILL.md)"))
    print("setup OK — try:  %s sql \"SELECT 1\"" % CLI_RUN if ok else "fix the [!!] items above, then re-run doctor")
    sys.exit(0 if ok else 1)


def cmd_token_help(args, cfg):
    snippet = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tba-extract.js")
    print(
        "How to get / refresh your token (uuid):\n"
        "  1. Log in to the TB Analytics web console in your browser.\n"
        "  2. Open DevTools (F12) → Console.\n"
        "  3. Paste the contents of:\n       %s\n"
        "     (macOS tip:  cat '%s' | pbcopy  → then just ⌘V in the console)\n"
        "     It reads your session token + project list and downloads `tba-config.json`.\n"
        "     Nothing leaves the browser.\n"
        "  4. Move that file to  ~/.tba/config.json\n"
        "     (mkdir -p ~/.tba && mv ~/Downloads/tba-config.json ~/.tba/config.json)\n"
        "  5. Verify:            python3 .agents/skills/tba-analytics/scripts/tba.py doctor\n"
        "  6. Set your project:  python3 .agents/skills/tba-analytics/scripts/tba.py projects && python3 .agents/skills/tba-analytics/scripts/tba.py use <name|id>\n\n"
        "The token is per-user (same across all projects) and expires with your login\n"
        "session. When a query says '未登录 / token expired', just repeat these steps.\n\n"
        "Quick alternative (token only, no project list):\n"
        "  Console:  copy(localStorage.ACCESS_TOKEN.match(/[0-9a-f-]{36}/i)[0])\n"
        "  Shell:    export TBA_HOST='<console host>'  TBA_TOKEN='<paste>'  TBA_PROJECT_ID=<your project id>" % (snippet, snippet)
    )


def main():
    ap = argparse.ArgumentParser(prog="tba.py", description="Query TB Analytics over its WebSocket protocol.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("doctor", help="check setup: deps, config, token liveness, dashboards export")
    sp.set_defaults(func=cmd_doctor)

    sp = sub.add_parser("projects", help="list projects from config")
    sp.set_defaults(func=cmd_projects)

    sp = sub.add_parser("use", help="set the default project (writes ~/.tba/config.json)")
    sp.add_argument("project", help="project name or id")
    sp.set_defaults(func=cmd_use)

    sp = sub.add_parser("sql", help="run a SQL query")
    sp.add_argument("sql", nargs="?", help="SQL text (or pipe via stdin)")
    sp.add_argument("-p", "--project", help="project name or id (default: config.defaultProjectId)")
    sp.add_argument("-f", "--file", help="read SQL from a file instead")
    sp.add_argument("--format", choices=["table", "csv", "json"], default="table")
    sp.add_argument("--timeout", type=float, default=180)
    sp.add_argument("--tries", type=int, default=3,
                    help="retries for transient backend errors (OSS 403/Iceberg/timeout); default 3")
    sp.set_defaults(func=cmd_sql)

    sp = sub.add_parser("events", help="event inventory over recent days (schema discovery)")
    sp.add_argument("-p", "--project", help="project name or id")
    sp.add_argument("--days", type=int, default=7, help="window size in days, ending yesterday (default 7)")
    sp.add_argument("--format", choices=["table", "csv", "json"], default="table")
    sp.add_argument("--timeout", type=float, default=180)
    sp.add_argument("--tries", type=int, default=3)
    sp.set_defaults(func=cmd_events)

    sp = sub.add_parser("sample", help="sample rows of one event, non-empty fields only")
    sp.add_argument("event", help="event name (as listed by `tba.py events`)")
    sp.add_argument("-p", "--project", help="project name or id")
    sp.add_argument("--date", help="partition date YYYY-MM-DD (default: yesterday)")
    sp.add_argument("-n", type=int, default=3, help="number of rows (default 3)")
    sp.add_argument("--format", choices=["pretty", "json"], default="pretty")
    sp.add_argument("--timeout", type=float, default=180)
    sp.add_argument("--tries", type=int, default=3)
    sp.set_defaults(func=cmd_sample)

    sp = sub.add_parser("dashboards", help="list exported dashboards/cards (ids <-> names)")
    sp.add_argument("filter", nargs="?", help="substring filter on dashboard/report name")
    sp.set_defaults(func=cmd_dashboards)

    sp = sub.add_parser("card", help="replay a dashboard card query")
    sp.add_argument("-p", "--project", help="project name or id")
    sp.add_argument("-d", "--dashboard", required=True, help="dashbordId")
    sp.add_argument("-r", "--report", required=True, help="reportId")
    sp.add_argument("--qp-file", help="JSON file with the card's qp (or a whole captured WS payload); "
                                      "if omitted, the qp is built from ~/.tba/dashboards*.json")
    sp.add_argument("--format", choices=["table", "json"], default="table")
    sp.add_argument("--timeout", type=float, default=180)
    sp.add_argument("--tries", type=int, default=3)
    sp.set_defaults(func=cmd_card)

    sp = sub.add_parser("token-help", help="how to fetch/refresh the token")
    sp.set_defaults(func=cmd_token_help)

    args = ap.parse_args()
    cfg = load_config()
    args.func(args, cfg)


if __name__ == "__main__":
    main()
