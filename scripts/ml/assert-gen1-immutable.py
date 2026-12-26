#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Assert Gen-1 artifacts are unchanged vs sealed checksums.

检查目标：Node 推理侧 frozen artifacts（cloudfunctions/runGen1ShadowEod/），
这是仓库里实际入库、线上真实加载的 Gen-1 产物。
（训练侧 ml/models/<id>/model.joblib 未入库，不在此检查范围内。）

  python3 scripts/ml/assert-gen1-immutable.py
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODEL_ID = "HVT-A-ET-20260830"
MODEL_DIR = ROOT / "cloudfunctions" / "runGen1ShadowEod"
LOCK = ROOT / "ml" / "manifests" / "GEN1_IMMUTABLE_LOCK.json"


def sha256(path: Path) -> str:
    """冻结内容 sha256（P0-A 修正 2026-09-09）：先做 \r\n→\n 归一化，
    使 lock 基准与平台行尾无关（Windows worktree=CRLF / Linux CI=LF）。"""
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    return hashlib.sha256(raw).hexdigest()


def main() -> int:
    artifacts = {
        "model_sha256": MODEL_DIR / "frozen-model.json",
        "freeze_manifest_sha256": MODEL_DIR / "frozen-manifest.json",
        "inference_sha256": MODEL_DIR / "frozen-node-inference.js",
    }
    present = [name for name, p in artifacts.items() if p.exists()]
    missing = [name for name, p in artifacts.items() if not p.exists()]

    # PR-B retired state: all 3 EOD artifacts, MODEL_DIR, and LOCK are cleanly removed.
    if not present and not MODEL_DIR.exists() and not LOCK.exists():
        print("PASS: Gen-1 retired (PR-B: runGen1ShadowEod & GEN1_IMMUTABLE_LOCK removed; zero Gen-1 drift)")
        return 0

    if missing:
        print(f"FAIL: partial Gen-1 artifacts present (present={present}, missing={missing})", file=sys.stderr)
        return 2

    if not LOCK.exists():
        print("FAIL: Gen-1 artifacts present without GEN1_IMMUTABLE_LOCK.json (refusing to re-seed retired lock)", file=sys.stderr)
        return 2

    current = {"model_id": MODEL_ID}
    for name, p in artifacts.items():
        current[name] = sha256(p)

    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    if not all(k in lock for k in artifacts):
        print("FAIL: GEN1_IMMUTABLE_LOCK.json missing required artifact keys", file=sys.stderr)
        return 2

    ok = True
    for key in artifacts:
        if lock.get(key) != current.get(key):
            print(f"FAIL: {key} drift\n  lock={lock.get(key)}\n  now ={current.get(key)}", file=sys.stderr)
            ok = False
    if ok:
        print("PASS: Gen-1 immutable (", MODEL_ID, ")")
        return 0
    print("Gen-2 / edits must NOT touch Gen-1. Create a new model_id instead.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
