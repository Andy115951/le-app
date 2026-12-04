"""Normalize SAFE public USD/CNY parity workbook and current-year table to stdout."""

import csv
from datetime import date, datetime
from decimal import Decimal
from html.parser import HTMLParser
from pathlib import Path
import sys

from openpyxl import load_workbook


class SafeTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.inside = False
        self.row = None
        self.cell = None
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag == "table" and dict(attrs).get("id") == "InfoTable":
            self.inside = True
        if self.inside and tag == "tr":
            self.row = []
        if self.row is not None and tag in ("th", "td"):
            self.cell = []

    def handle_endtag(self, tag):
        if tag in ("th", "td") and self.cell is not None:
            self.row.append("".join(self.cell).strip())
            self.cell = None
        if tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None
        if self.inside and tag == "table":
            self.inside = False

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)


def add_rows(rows, output):
    if tuple(next(rows)[:2]) != ("\u65e5\u671f", "\u7f8e\u5143"):
        raise ValueError("Expected date and US dollar as the two leading SAFE columns")
    for raw_date, raw_rate in (row[:2] for row in rows if row and row[0]):
        text = raw_date.date().isoformat() if isinstance(raw_date, datetime) else str(raw_date)
        if date.fromisoformat(text).isoformat() != text:
            raise ValueError("Expected an ISO trading date")
        rate = Decimal(str(raw_rate)) / 100
        if not rate.is_finite() or not 3 < rate < 15 or (text in output and output[text] != rate):
            raise ValueError("Unexpected or conflicting RMB per US dollar rate")
        output[text] = rate


def main(workbook, html):
    table = SafeTable()
    table.feed(Path(html).read_text(encoding="utf-8"))
    rows = {}
    excel = load_workbook(workbook, read_only=True, data_only=True)
    try:
        add_rows(iter(excel.worksheets[0].iter_rows(max_col=2, values_only=True)), rows)
    finally:
        excel.close()
    add_rows(iter(table.rows), rows)
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow(["date", "usd_cny"])
    out.writerows(sorted(rows.items()))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: prepare-cfets-parity.py <SAFE-history.xlsx> <SAFE-current-range.html>")
    main(*sys.argv[1:])
