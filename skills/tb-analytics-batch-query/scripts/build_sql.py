#!/usr/bin/env python3
"""Build TB Analytics batch SQL from a CSV or XLSX ID table."""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from pathlib import Path
from typing import Iterable


DEFAULT_ID_COLUMNS = ["distinct_id", "#distinct_id", "访客ID", "visitor_id", "用户ID"]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build batch SQL for TB Analytics.")
    parser.add_argument("input", help="CSV or XLSX file containing visitor/distinct IDs.")
    parser.add_argument("--table", default="ta.v_event_12687", help="SQL table name.")
    parser.add_argument("--date", required=True, help="Partition date, for example 2026-07-30.")
    parser.add_argument("--out", required=True, help="Output SQL file path, or directory with --batch-size.")
    parser.add_argument("--id-column", help="Spreadsheet column containing IDs.")
    parser.add_argument("--id-sql-column", default="#distinct_id", help="SQL ID column.")
    parser.add_argument("--date-column", default="$part_date", help="SQL partition date column.")
    parser.add_argument("--batch-size", type=int, help="Split into batches of this many IDs.")
    return parser.parse_args()


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def read_xlsx(path: Path) -> list[dict[str, str]]:
    try:
        from openpyxl import load_workbook
    except ImportError as exc:
        raise SystemExit("XLSX input requires openpyxl. Install it or convert the sheet to CSV.") from exc

    wb = load_workbook(path, read_only=True, data_only=True)
    ws = wb.active
    rows = ws.iter_rows(values_only=True)
    headers = [str(cell).strip() if cell is not None else "" for cell in next(rows)]
    records: list[dict[str, str]] = []
    for row in rows:
        records.append({
            headers[i]: "" if value is None else str(value).strip()
            for i, value in enumerate(row)
            if i < len(headers) and headers[i]
        })
    return records


def read_records(path: Path) -> list[dict[str, str]]:
    suffix = path.suffix.lower()
    if suffix == ".csv":
        return read_csv(path)
    if suffix in {".xlsx", ".xlsm"}:
        return read_xlsx(path)
    raise SystemExit(f"Unsupported input format: {suffix}. Use CSV or XLSX.")


def choose_column(records: list[dict[str, str]], requested: str | None) -> str:
    if not records:
        raise SystemExit("Input file has no data rows.")
    headers = list(records[0].keys())
    if requested:
        if requested not in headers:
            raise SystemExit(f"Column not found: {requested}. Available columns: {headers}")
        return requested
    for candidate in DEFAULT_ID_COLUMNS:
        if candidate in headers:
            return candidate
    raise SystemExit(f"No ID column found. Tried {DEFAULT_ID_COLUMNS}; available columns: {headers}")


def unique_ids(records: list[dict[str, str]], column: str) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for record in records:
        value = str(record.get(column, "")).strip().strip('"').strip("'")
        if not value or value == "-":
            continue
        if value not in seen:
            seen.add(value)
            result.append(value)
    if not result:
        raise SystemExit(f"No IDs found in column: {column}")
    return result


def quote_ident(identifier: str) -> str:
    if not identifier:
        raise SystemExit("SQL identifier cannot be empty.")
    return '"' + identifier.replace('"', '""') + '"'


def quote_value(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def build_sql(ids: Iterable[str], table: str, id_sql_column: str, date_column: str, date: str) -> str:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise SystemExit("--date must use YYYY-MM-DD format.")
    id_list = ", ".join(quote_value(item) for item in ids)
    return (
        "SELECT *\n"
        f"FROM {table}\n"
        f"WHERE ({quote_ident(id_sql_column)} IN ({id_list}))\n"
        f"  AND ({quote_ident(date_column)} = {quote_value(date)})\n"
    )


def chunks(items: list[str], size: int) -> Iterable[list[str]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


def main() -> int:
    args = parse_args()
    input_path = Path(args.input).expanduser().resolve()
    records = read_records(input_path)
    id_column = choose_column(records, args.id_column)
    ids = unique_ids(records, id_column)
    out_path = Path(args.out).expanduser().resolve()

    if args.batch_size:
        if args.batch_size < 1:
            raise SystemExit("--batch-size must be greater than 0.")
        out_path.mkdir(parents=True, exist_ok=True)
        files = []
        for index, batch in enumerate(chunks(ids, args.batch_size), start=1):
            batch_path = out_path / f"batch_{index:03d}.sql"
            batch_path.write_text(
                build_sql(batch, args.table, args.id_sql_column, args.date_column, args.date),
                encoding="utf-8",
            )
            files.append(str(batch_path))
        metadata = {"input": str(input_path), "id_column": id_column, "unique_ids": len(ids), "files": files}
    else:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(build_sql(ids, args.table, args.id_sql_column, args.date_column, args.date), encoding="utf-8")
        metadata = {"input": str(input_path), "id_column": id_column, "unique_ids": len(ids), "sql_file": str(out_path)}

    print(json.dumps(metadata, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
