"""Aggregate LLM usage across every Hermes profile store (read-only).

Pure stdlib so it can be unit-tested outside the gateway.
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

PROVIDER_LABELS = {
    "anthropic": "Claude (Anthropic)",
    "gemini": "Gemini (Google)",
    "google": "Gemini (Google)",
    "openai-codex": "GPT (ChatGPT / Codex)",
    "openai": "GPT (OpenAI API)",
    "nvidia": "NVIDIA NIM",
    "openrouter": "OpenRouter",
    "nous": "Nous Portal",
    "deepseek": "DeepSeek",
    "xai": "Grok (xAI)",
}


def hermes_root() -> Path:
    """The install root (default profile home), even when called from a profile."""
    try:
        from hermes_constants import get_hermes_home  # type: ignore

        home = Path(get_hermes_home())
    except Exception:
        home = Path(os.environ.get("HERMES_HOME") or Path(os.environ.get("LOCALAPPDATA", Path.home())) / "hermes")
    if home.parent.name == "profiles":
        home = home.parent.parent
    return home


def _stores(root: Path) -> list[tuple[str, Path]]:
    out = []
    if (root / "state.db").exists():
        out.append(("default", root / "state.db"))
    prof = root / "profiles"
    if prof.is_dir():
        for p in sorted(prof.iterdir()):
            if (p / "state.db").exists():
                out.append((p.name, p / "state.db"))
    return out


def _credentials(root: Path) -> dict[str, list[dict[str, Any]]]:
    """Credential pool status per provider. Never returns tokens/keys."""
    try:
        pool = json.loads((root / "auth.json").read_text(encoding="utf-8")).get("credential_pool") or {}
    except Exception:
        return {}
    safe = ("label", "auth_type", "last_status", "request_count", "failure_reason", "cooldown_kind", "last_error_reset_at")
    return {prov: [{k: c.get(k) for k in safe} for c in (creds or []) if isinstance(c, dict)] for prov, creds in pool.items()}


def _rows(profile: str, db: Path) -> list[dict[str, Any]]:
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True, timeout=5)
    con.row_factory = sqlite3.Row
    try:
        tables = {r[0] for r in con.execute("select name from sqlite_master where type='table'")}
        rows: list[dict[str, Any]] = []
        covered: set[str] = set()
        if "session_model_usage" in tables:
            for r in con.execute(
                "select u.*, s.title as title, s.source as source from session_model_usage u "
                "left join sessions s on s.id = u.session_id"
            ):
                d = dict(r)
                covered.add(d["session_id"])
                d["ts"] = d.get("last_seen") or d.get("first_seen") or 0
                rows.append(d)
        # Older sessions without per-model rows: fall back to session totals.
        for r in con.execute(
            "select id as session_id, model, billing_provider, billing_mode, api_call_count, input_tokens, output_tokens, "
            "cache_read_tokens, cache_write_tokens, reasoning_tokens, estimated_cost_usd, actual_cost_usd, "
            "coalesce(last_activity_at, started_at) as ts, title, source from sessions"
        ):
            d = dict(r)
            if d["session_id"] in covered or not ((d.get("input_tokens") or 0) + (d.get("output_tokens") or 0)):
                continue
            d["task"] = ""
            rows.append(d)
        for d in rows:
            d["profile"] = profile
        return rows
    finally:
        con.close()


def _blank() -> dict[str, Any]:
    return {"calls": 0, "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "reasoning": 0, "total": 0, "cost": 0.0}


def _add(acc: dict[str, Any], r: dict[str, Any]) -> None:
    i, o = r.get("input_tokens") or 0, r.get("output_tokens") or 0
    cr, cw = r.get("cache_read_tokens") or 0, r.get("cache_write_tokens") or 0
    acc["calls"] += r.get("api_call_count") or 0
    acc["input"] += i
    acc["output"] += o
    acc["cache_read"] += cr
    acc["cache_write"] += cw
    acc["reasoning"] += r.get("reasoning_tokens") or 0
    acc["total"] += i + o + cr + cw
    acc["cost"] += (r.get("actual_cost_usd") or 0) or (r.get("estimated_cost_usd") or 0)


def summarize(days: int = 30, root: Path | None = None) -> dict[str, Any]:
    root = root or hermes_root()
    now = time.time()
    cutoff = now - days * 86400 if days and days > 0 else 0
    creds = _credentials(root)
    errors: list[str] = []
    rows: list[dict[str, Any]] = []
    stores = _stores(root)
    for profile, db in stores:
        try:
            rows.extend(_rows(profile, db))
        except Exception as e:  # locked / migrating store
            errors.append(f"{profile}: {e}")
    rows = [r for r in rows if (r.get("ts") or 0) >= cutoff]

    totals = _blank()
    by_provider: dict[str, dict[str, Any]] = defaultdict(_blank)
    by_model: dict[tuple[str, str], dict[str, Any]] = defaultdict(_blank)
    by_profile: dict[str, dict[str, Any]] = defaultdict(_blank)
    by_day: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    sessions: dict[str, set[str]] = defaultdict(set)
    sub_mode: dict[str, bool] = {}

    for r in rows:
        prov = r.get("billing_provider") or "unknown"
        _add(totals, r)
        _add(by_provider[prov], r)
        _add(by_model[(prov, r.get("model") or "?")], r)
        _add(by_profile[r["profile"]], r)
        day = time.strftime("%Y-%m-%d", time.localtime(r.get("ts") or 0))
        by_day[day][prov] += (r.get("input_tokens") or 0) + (r.get("output_tokens") or 0) + (r.get("cache_read_tokens") or 0) + (r.get("cache_write_tokens") or 0)
        sessions[prov].add(f'{r["profile"]}:{r["session_id"]}')
        if r.get("billing_mode") == "subscription_included":
            sub_mode[prov] = True

    def billing(prov: str) -> str:
        if sub_mode.get(prov) or any(c.get("auth_type") == "oauth" for c in creds.get(prov, [])):
            return "subscription"
        if creds.get(prov):
            return "api_key"
        return "unknown"

    providers = []
    for prov in sorted(set(by_provider) | set(creds)):
        a = by_provider.get(prov) or _blank()
        providers.append({
            "id": prov,
            "label": PROVIDER_LABELS.get(prov, prov),
            "billing": billing(prov),
            "sessions": len(sessions.get(prov, ())),
            **a,
            "credentials": creds.get(prov, []),
        })
    providers.sort(key=lambda p: -p["total"])

    models = [{"provider": p, "provider_label": PROVIDER_LABELS.get(p, p), "model": m, **a} for (p, m), a in by_model.items()]
    models.sort(key=lambda m: -m["total"])

    # Continuous day axis for the chart.
    span = days if days and days > 0 else max(1, min(365, int((now - min((r.get("ts") or now) for r in rows)) // 86400) + 1 if rows else 1))
    daily = []
    for k in range(span - 1, -1, -1):
        d = time.strftime("%Y-%m-%d", time.localtime(now - k * 86400))
        daily.append({"day": d, "by_provider": dict(by_day.get(d, {}))})

    return {
        "generated_at": now,
        "days": days,
        "root": str(root),
        "stores": [p for p, _ in stores],
        "totals": {**totals, "sessions": sum(len(v) for v in sessions.values())},
        "providers": providers,
        "models": models,
        "profiles": [{"profile": k, **v} for k, v in sorted(by_profile.items(), key=lambda kv: -kv[1]["total"])],
        "daily": daily,
        "errors": errors,
    }


LIMIT_WINDOWS = (("1h", 3600), ("5h", 5 * 3600), ("24h", 86400), ("7d", 7 * 86400))
_CRED_FIELDS = ("label", "auth_type", "source", "last_status", "last_status_at", "last_error_code", "last_error_reason",
                "last_error_message", "last_error_reset_at", "request_count", "failure_reason", "cooldown_kind",
                "model_cooldowns", "model_cooldown_kinds", "transient_strikes", "transient_at", "expires_at_ms", "last_refresh")


def limits(root: Path | None = None) -> dict[str, Any]:
    """Live limit / rate-limit state per provider credential + rolling usage windows."""
    root = root or hermes_root()
    now = time.time()
    try:
        auth = json.loads((root / "auth.json").read_text(encoding="utf-8"))
    except Exception:
        auth = {}
    pool = auth.get("credential_pool") or {}

    rows: list[dict[str, Any]] = []
    errors: list[str] = []
    for profile, db in _stores(root):
        try:
            rows.extend(_rows(profile, db))
        except Exception as e:
            errors.append(f"{profile}: {e}")

    win: dict[str, dict[str, dict[str, Any]]] = defaultdict(lambda: {k: {"calls": 0, "tokens": 0} for k, _ in LIMIT_WINDOWS})
    last_used: dict[str, float] = {}
    for r in rows:
        prov = r.get("billing_provider") or "unknown"
        ts = r.get("ts") or 0
        last_used[prov] = max(last_used.get(prov, 0), ts)
        tok = sum((r.get(k) or 0) for k in ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"))
        for key, sec in LIMIT_WINDOWS:
            if ts >= now - sec:
                win[prov][key]["calls"] += r.get("api_call_count") or 0
                win[prov][key]["tokens"] += tok

    providers = []
    for prov in sorted(set(pool) | set(win)):
        creds = []
        for c in pool.get(prov) or []:
            if not isinstance(c, dict):
                continue
            cc = {k: c.get(k) for k in _CRED_FIELDS}
            reset = cc.get("last_error_reset_at")
            blocked = cc.get("last_status") == "exhausted" and (not reset or reset > now)
            mc = {m: t for m, t in (cc.get("model_cooldowns") or {}).items() if t and t > now}
            if cc.get("last_status") == "exhausted" and reset and reset <= now:
                state = "recovered"
            elif blocked:
                state = "blocked"
            elif mc:
                state = "partial"
            elif cc.get("last_status") in (None, "ok"):
                state = "ok"
            else:
                state = cc.get("last_status") or "unknown"
            msg = cc.get("last_error_message") or ""
            cc["last_error_message"] = msg.split("\n")[0][:300]
            cc["active_model_cooldowns"] = mc
            cc["state"] = state
            creds.append(cc)
        states = [c["state"] for c in creds]
        overall = "blocked" if states and all(s == "blocked" for s in states) else (
            "partial" if any(s in ("blocked", "partial") for s in states) else ("ok" if states else "no_credentials"))
        providers.append({
            "id": prov,
            "label": PROVIDER_LABELS.get(prov, prov),
            "state": overall,
            "billing": "subscription" if any(c.get("auth_type") == "oauth" for c in creds) else ("api_key" if creds else "unknown"),
            "credentials": creds,
            "windows": win.get(prov) or {k: {"calls": 0, "tokens": 0} for k, _ in LIMIT_WINDOWS},
            "last_used": last_used.get(prov),
        })
    order = {"blocked": 0, "partial": 1, "ok": 2, "no_credentials": 3}
    providers.sort(key=lambda p: (order.get(p["state"], 9), -(p["windows"]["24h"]["tokens"])))
    return {
        "generated_at": now,
        "active_provider": auth.get("active_provider"),
        "providers": providers,
        "windows": [k for k, _ in LIMIT_WINDOWS],
        "errors": errors,
    }


if __name__ == "__main__":
    import sys

    print(json.dumps(summarize(int(sys.argv[1]) if len(sys.argv) > 1 else 30), ensure_ascii=False, indent=1)[:4000])
