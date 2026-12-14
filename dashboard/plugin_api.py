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


# ── subscription quota windows (Claude 5h / weekly, ChatGPT session / weekly) ──
# Uses Hermes' published agent.account_usage API (the same data as Settings → Usage);
# tokens never leave Hermes' own fetcher. Cached to avoid hammering the usage endpoints.
_ACCOUNT_PROVIDERS = ("anthropic", "openai-codex")
_ACCOUNT_TTL = 60.0
_account_cache: dict = {"at": 0.0, "data": None}


def _fetch_accounts() -> dict:
    import time

    from agent.account_usage import fetch_account_usage

    out = {}
    for prov in _ACCOUNT_PROVIDERS:
        errs: list = []
        try:
            snap = fetch_account_usage(prov, read_only=True, on_error=errs.append)
        except Exception as e:  # never break the page
            snap, errs = None, [e]
        if snap is None:
            out[prov] = {"available": False, "error": (type(errs[0]).__name__ if errs else "no credential")}
            continue
        out[prov] = {
            "available": snap.available,
            "plan": snap.plan,
            "reason": snap.unavailable_reason,
            "windows": [
                {
                    "label": w.label,
                    "used_percent": w.used_percent,
                    "reset_at": w.reset_at.timestamp() if w.reset_at else None,
                    "scope": w.scope,
                }
                for w in snap.windows
            ],
            "details": list(snap.details),
        }
    return {"fetched_at": time.time(), "providers": out}


@router.get("/account")
async def account(force: int = 0):
    import time

    if force or not _account_cache["data"] or time.time() - _account_cache["at"] > _ACCOUNT_TTL:
        _account_cache["data"] = await asyncio.to_thread(_fetch_accounts)
        _account_cache["at"] = time.time()
    return _account_cache["data"]
