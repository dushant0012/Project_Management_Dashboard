"""Compare the working tree with a git baseline using simulated upstream calls.

Run from backend: python benchmark_workfolio_reliability.py --baseline HEAD
No live Workfolio requests or application database writes are performed.
"""
import argparse
import ast
import json
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from services import workfolio_api as api
from services import custom_page_workfolio_source as source
from test_workfolio_reliability import DAY, EMAIL, record


def original_functions(revision, filename, names, namespace):
    code = subprocess.check_output(["git", "show", f"{revision}:backend/services/{filename}"], text=True, encoding="utf-8")
    nodes = [node for node in ast.parse(code).body if isinstance(node, ast.FunctionDef) and node.name in names]
    if len(nodes) != len(names):
        raise RuntimeError("Baseline does not contain the expected functions")
    exec(compile(ast.Module(body=nodes, type_ignores=[]), filename, "exec"), namespace)
    return namespace


def refresh_burst(cached):
    barrier = threading.Barrier(12)
    guard = threading.Lock()
    calls = 0
    def loader():
        nonlocal calls
        with guard:
            calls += 1
        time.sleep(0.08)
        return {"records": [1, 2, 3]}
    def run(_):
        barrier.wait(timeout=5)
        return cached("custom_benchmark", 60, True, loader)
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(run, range(12)))
    assert all(value == {"records": [1, 2, 3]} for value in results)
    return {"requests": 12, "upstream_loads": calls, "identical_results": True}


def directory_chunks(snapshot):
    counts = {"employees": 0, "timesheets": 0}
    def employees():
        counts["employees"] += 1
        time.sleep(0.04)
        return []
    def get(path, params):
        counts["timesheets"] += 1
        time.sleep(0.005)
        return []
    api._cache.clear()
    started = time.perf_counter()
    with patch.object(api, "_load_employees", side_effect=employees), patch.object(api, "_get", side_effect=get):
        for offset in range(3):
            snapshot(DAY + timedelta(days=offset), DAY + timedelta(days=offset))
    return {**counts, "elapsed_ms": round((time.perf_counter() - started) * 1000, 2)}


def histories(original):
    def get(path, params):
        time.sleep(0.005)
        offset = params["offset"]
        return {"appUsageHistory": [record(offset)], "nextOffset": offset + 1 if offset < 6 else None}
    with patch.object(api, "_get", side_effect=get):
        started = time.perf_counter()
        before = original(DAY, DAY, EMAIL, include_records=True)
        before_ms = (time.perf_counter() - started) * 1000
        durations = []
        result = None
        api._cache.clear()
        while result is None or result.get("continuation"):
            started = time.perf_counter()
            result = source.fetch_workfolio_apps(DAY, DAY, EMAIL, include_records=True, resumable=True,
                                                  continuation=result.get("continuation") if result else None)
            durations.append((time.perf_counter() - started) * 1000)
    assert before["appDays"] == result["appDays"]
    assert before["weeklyApps"] == result["weeklyApps"]
    return {"before_single_request_ms": round(before_ms, 2), "after_longest_batch_ms": round(max(durations), 2),
            "after_batches": len(durations), "records_before": len(before["appDays"][str(DAY)]["records"]),
            "records_after": len(result["appDays"][str(DAY)]["records"]), "identical_totals": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", default="HEAD")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    baseline = subprocess.check_output(["git", "rev-parse", args.baseline], text=True).strip()
    old_cache = original_functions(baseline, "workfolio_api.py", {"_cached", "_release_inflight"}, {
        "_cache": {}, "_inflight": {}, "_lock": threading.Lock(), "threading": threading, "time": time,
    })
    old_source = original_functions(baseline, "custom_page_workfolio_source.py", {"_snapshot", "_apps"}, dict(vars(source)))
    with patch.object(api, "get_redis", return_value=None), patch.object(api.settings, "WORKFOLIO_API_TOKEN", "benchmark-only"):
        api._cache.clear()
        result = {"mode": "simulated upstream; not production latency", "baseline_commit": baseline,
                  "concurrent_forced_refresh": {"before": refresh_burst(old_cache["_cached"]), "after": refresh_burst(api._cached)},
                  "three_reporting_chunks": {"before": directory_chunks(old_source["_snapshot"]), "after": directory_chunks(source._snapshot)},
                  "seven_page_history": histories(old_source["_apps"])}
    encoded = json.dumps(result, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded + "\n", encoding="utf-8")
    print(encoded)


if __name__ == "__main__":
    main()
