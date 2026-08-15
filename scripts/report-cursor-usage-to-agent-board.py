#!/usr/bin/env python3
"""Deprecated wrapper. Use ../../token_budget/scripts/report-cursor-usage-to-agent-board.py"""
from __future__ import annotations

import runpy
import sys
from pathlib import Path

target = (
    Path(__file__).resolve().parents[2]
    / "token_budget"
    / "scripts"
    / "report-cursor-usage-to-agent-board.py"
)
if not target.is_file():
    print(f"missing token_budget script: {target}", file=sys.stderr)
    sys.exit(2)
print(f"deprecated wrapper -> {target}", flush=True)
sys.argv[0] = str(target)
runpy.run_path(str(target), run_name="__main__")
