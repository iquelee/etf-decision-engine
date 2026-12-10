"""Collect an ETF daily-bar and adjustment-factor sample without modifying production."""

import argparse
from datetime import date, datetime, timedelta, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
import warnings


URL = "https://api.tushare.pro"
SYMBOLS = ("513310.SH", "159570.SZ")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class SampleError(Exception):
    pass


def fetch(token, endpoint, params, fields):
    payload = json.dumps({"api_name": endpoint, "token": token, "params": params, "fields": fields})
    request = Request(URL, data=payload.encode(), headers={"Content-Type": "application/json"})
    try:
        with build_opener(NoRedirect()).open(request, timeout=20) as response:
            result = json.load(response)
    except HTTPError as error:
        raise SampleError(f"{endpoint}: HTTP {error.code}") from None
    except (URLError, TimeoutError, OSError, ValueError) as error:
        raise SampleError(f"{endpoint}: {type(error).__name__}") from None
    if result.get("code") != 0:
        code = result.get("code")
        detail = result.get("msg") or ""
        if "权限" in detail or code in (40203, -2002, 2002):
            reason = "API permission denied"
        elif "token" in detail.lower():
            reason = "token rejected"
        else:
            reason = "request rejected"
        raise SampleError(f"{endpoint}: API code {code if isinstance(code, int) else 'unknown'} ({reason})")
    data = result["data"]
    columns = data["fields"]
    if not set(fields.split(",")).issubset(columns):
        raise SampleError(f"{endpoint}: response omitted required fields")
    return [dict(zip(columns, row, strict=True)) for row in data["items"]]


def official_window(end):
    verifier = Path(__file__).resolve().with_name("verify-core-tushare.js")
    try:
        result = subprocess.run(["node", str(verifier), end.isoformat(), "--calendar"],
                                capture_output=True, encoding="utf-8", check=True, timeout=10)
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) else type(error).__name__
        raise SampleError(f"Unable to read the local trading calendar ({detail})") from None


def collect(query, end, days):
    date_range = {"start_date": days[0].replace("-", ""), "end_date": end.strftime("%Y%m%d")}
    rows = {}
    errors = []
    for endpoint, fields in (
        ("fund_daily", "ts_code,trade_date,open,high,low,close,vol,amount"),
        ("fund_adj", "ts_code,trade_date,adj_factor"),
    ):
        rows[endpoint] = []
        try:
            for symbol in SYMBOLS:
                params = {**date_range, "ts_code": symbol}
                rows[endpoint].extend(query(endpoint, params, fields))
        except SampleError as error:
            errors.append(str(error))
    if errors:
        raise SampleError("\n".join(errors))
    return {
        "format": "core-tushare-sample-v1", "provider": "tushare",
        "end_date": end.isoformat(), "collected_at": datetime.now(timezone.utc).isoformat(),
        "calendar": days,
        "raw": rows["fund_daily"], "factors": rows["fund_adj"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, type=date.fromisoformat)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    now = datetime.now(timezone(timedelta(hours=8)))
    if args.date > now.date() or (args.date == now.date() and now.hour < 16):
        parser.error("the requested trading date has not reached 16:00 Beijing time")
    if args.out.exists():
        parser.error("--out already exists")
    try:
        days = official_window(args.date)
    except SampleError as error:
        parser.exit(1, f"{error}\n")

    token = os.environ.get("TUSHARE_TOKEN", "").strip()
    if not token:
        if not sys.stdin.isatty():
            parser.exit(1, "Run from a local interactive terminal to enter your Tushare token.\n")
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            token = getpass("Tushare token (hidden): ").strip()
        if not token:
            parser.exit(1, "No Tushare token entered.\n")
    try:
        result = collect(lambda *request: fetch(token, *request), args.date, days)
        encoded = json.dumps(result, allow_nan=False, separators=(",", ":"))
    except SampleError as error:
        parser.exit(1, f"{error}\n")
    except (KeyError, AttributeError, TypeError, ValueError):
        parser.exit(1, "Tushare returned an invalid sample format.\n")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8") as destination:
        destination.write(encoded + "\n")
    print(f"Saved a local Tushare sample to {args.out}")


if __name__ == "__main__":
    main()
