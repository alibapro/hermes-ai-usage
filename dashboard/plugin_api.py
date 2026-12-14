"""AI Usage backend, mounted at /api/plugins/ai-usage/."""
from __future__ import annotations

import asyncio
import importlib.util
import sys
from pathlib import Path

from fastapi import APIRouter


def _load_core():
    name = f"{__name__}_usage_core"
    path = Path(__file__).resolve().with_name("usage_core.py")
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


core = _load_core()
router = APIRouter()


def _days(v) -> int:
    try:
        return max(0, min(3650, int(v)))
    except Exception:
        return 30


@router.get("/summary")
async def summary(days: int = 30):
    return await asyncio.to_thread(core.summarize, _days(days))


@router.post("/summary")
async def summary_post(body: dict | None = None):
    return await asyncio.to_thread(core.summarize, _days((body or {}).get("days", 30)))


@router.get("/limits")
async def limits():
    return await asyncio.to_thread(core.limits)
