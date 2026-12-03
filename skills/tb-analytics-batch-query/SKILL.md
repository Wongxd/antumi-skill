---
name: tb-analytics-batch-query
description: Batch query TB Analytics SQL pages from a visitor/distinct_id spreadsheet and download the result. Use when the user provides a CSV/XLSX/table of visitor IDs, distinct IDs, or "访客ID" and asks Codex to query an internal TB Analytics SQL page, batch multiple users, avoid many browser tabs, export/download results, or reuse the VeraCut ta.v_event_12687 workflow.
---

# TB Analytics Batch Query

Use this skill to turn a spreadsheet of visitor IDs into a single batch SQL query, run it in the existing TB Analytics SQL page, and download the platform export.

## Workflow

1. Confirm the user has opened and signed in to the TB Analytics SQL page in a controllable browser session. Prefer the existing in-app browser tab if it is already on `https://ntba.gte666.com/#/action-analysis/sql/-1`.
2. Read the spreadsheet with `scripts/build_sql.py`.
3. Use the generated SQL in the SQL editor.
4. Click `计 算`, wait until the result text changes from progress status to a final `SQL_ID ... 结果 ... 行` summary.
5. Click `下载` and verify a new file appears in the user's downloads folder. If the browser download event is not observable, check the filesystem for the newest file after the click.
6. Report the output path, final SQL_ID, row count shown by the platform, and any platform cap such as `共 1000 条记录`.

## SQL Generation

Run:

```bash
python3 /Users/zengqiang/.codex/skills/tb-analytics-batch-query/scripts/build_sql.py \
  "/path/to/input.csv" \
  --table ta.v_event_12687 \
  --date 2026-07-30 \
  --out /tmp/tb_batch.sql
```

Defaults:

- ID column candidates: `distinct_id`, `#distinct_id`, `访客ID`, `visitor_id`, `用户ID`
- ID SQL column: `#distinct_id`
- Date SQL column: `$part_date`
- Table: `ta.v_event_12687`

Use `--id-column` when the spreadsheet has a non-standard column name. Use `--date-column` or `--id-sql-column` only when the SQL schema changes.

The script prints JSON metadata and writes the SQL file. Read the SQL file into the browser automation code rather than pasting IDs manually.

## Browser Execution Notes

- Use the Browser skill before browser work.
- Do not inspect browser cookies, local storage, profiles, passwords, or session stores.
- The TB Analytics SQL editor is a CodeMirror-style editor. A visible `textarea` may exist; fill the unique visible `textarea` when present, then screenshot or snapshot to verify the SQL appears.
- The platform may execute SQL via WebSocket, so do not depend on ordinary `fetch` interception.
- If a single `IN (...)` query succeeds, use the platform's `下载` button for the merged export.
- If the single query fails because of SQL length, queue limits, result limits, or timeout, split IDs into batches with `build_sql.py --batch-size N`, run each generated SQL file, download each result, then merge local CSV/XLSX files with a spreadsheet tool.
- The visible grid can cap display at `1000` records while the download may still contain the full export. Trust the downloaded file after verifying it exists and has nontrivial size.

## Known VeraCut Query

The previously validated query shape was:

```sql
SELECT *
FROM ta.v_event_12687
WHERE ("#distinct_id" IN ('id1', 'id2'))
  AND ("$part_date" = '2026-07-30')
```

In the July 31, 2026 run, 89 unique visitor IDs produced SQL_ID `20260731_102546_52499_gafxq`, displayed `20.81MB 22567行`, and the grid showed `共 1000 条记录`.
