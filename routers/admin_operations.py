"""Operational inventory. All file and SQLite reads run in the sync endpoint pool."""

import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request

from src.analytics.visits_report import _window_bounds, build_samples_report
from .deps import storage
from .deps.auth import get_admin_user
from .admin_analytics import _analytics_db_path

router = APIRouter(dependencies=[Depends(get_admin_user)])


def _readonly(path: Path):
    return closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.3))


@router.get("/diagnostics")
def diagnostics(request: Request):
    root = storage.DATA_DIR
    files, counts = {}, {}
    stores = {
        "users.db": ("users",),
        "bookmarks.db": ("bookmarks",),
        "conversations.db": ("conversations", "turns", "research_projects", "documents"),
        "souls.db": ("souls", "research_profiles"),
        "papers.db": ("papers",),
    }
    for name, tables in stores.items():
        path = root / name
        try:
            files[name] = {"exists": True, "size": path.stat().st_size}
            with _readonly(path) as db:
                for table in tables:
                    try:
                        counts[table] = db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                    except sqlite3.Error:
                        counts[table] = -2
        except FileNotFoundError:
            files[name] = {"exists": False, "size": 0}
            counts.update(dict.fromkeys(tables, -1))
        except (OSError, sqlite3.Error):
            files[name] = {"exists": path.is_file(), "size": 0, "unreadable": True}
            counts.update(dict.fromkeys(tables, -2))
    state = request.app.state
    return {
        "files": files, "counts": counts,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "revision": getattr(state, "deployment_revision", "unknown"),
        "account_ready": getattr(state, "account_authority_ready", None),
    }


def _entries(path: Path, key: str) -> list:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict) or not isinstance(value.get(key), list):
        raise ValueError("invalid inventory")
    return value[key]


def _inventory() -> tuple[list, dict]:
    from . import blog, curriculum, samples

    items = []
    issues = {"sample": 0, "blog": 0, "course": 0}

    def add(kind, slug, title, *, date=None, count=None, published=True):
        if not isinstance(slug, str) or not slug or not isinstance(title, str) or not title.strip():
            raise ValueError("missing title or slug")
        items.append(dict(kind=kind, slug=slug, title=title, date=date if isinstance(date, str) else None,
                          count=count if type(count) is int else None, published=published, views=None))

    if not samples.SAMPLES_DIR.is_dir():
        issues["sample"] += 1
    for path in sorted(samples.SAMPLES_DIR.glob("*.json")):
        try:
            sample = samples._load(path)
            if (not isinstance(sample, dict) or not isinstance(sample.get("turns"), list)
                    or not all(sample.get(k) for k in ("id", "asof", "question"))
                    or sample.get("slug") != path.stem):
                raise ValueError("invalid sample")
            add("sample", sample["slug"], sample["title"], date=sample["asof"], count=len(sample["turns"]))
        except (OSError, ValueError, KeyError, TypeError):
            issues["sample"] += 1

    try:
        with blog._posts_lock:
            posts = _entries(blog.POSTS_FILE, "posts")
    except (OSError, ValueError):
        posts = []
        issues["blog"] += 1
    for post in reversed(posts):
        try:
            if not isinstance(post, dict):
                raise ValueError("invalid post")
            kind = "review" if post.get("category") == "paper-review" else "blog"
            add(kind, post["slug"], post["title"], date=post.get("updated_at") or post.get("created_at"),
                published=bool(post.get("published")))
        except (KeyError, ValueError):
            issues["blog"] += 1

    try:
        courses = _entries(curriculum.CURRICULA_DIR / "index.json", "curricula")
    except (OSError, ValueError):
        courses = []
        issues["course"] += 1
    # A user's own list, share token, reading progress and paper text are out of scope.
    for course in courses:
        try:
            if not isinstance(course, dict):
                raise ValueError("invalid course")
            if course.get("owner") or not course.get("is_preset", course.get("id") in curriculum.PRESET_COURSE_IDS):
                continue
            key = curriculum._validate_course_id(course["id"])
            _entries(curriculum.CURRICULA_DIR / f"{key}.json", "modules")
            add("course", key, course["name"], count=course.get("total_papers"))
        except (OSError, KeyError, TypeError, ValueError, HTTPException):
            issues["course"] += 1
    return items, issues


@router.get("/content")
def content(days: int = 7):
    if days not in (7, 28, 90):
        raise HTTPException(400, "days must be one of 7, 28, 90")
    bounds = _window_bounds(days)
    items, issues = _inventory()
    measured = False
    try:
        with _readonly(_analytics_db_path()) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            views = dict(db.execute(
                """SELECT page_path, COUNT(*) FROM app_analytics_events
                   WHERE event_name = 'page_view' AND created_at BETWEEN :start_utc AND :end_utc
                     AND (page_path LIKE '/blog/%' OR page_path LIKE '/samples/%')
                   GROUP BY page_path""", bounds))
            samples = {r["slug"]: r for r in build_samples_report(db, bounds["start_utc"], bounds["end_utc"])}
        measured = True
        for item in items:
            if not item["published"] or item["kind"] == "course":
                continue
            sample = item["kind"] == "sample"
            item["views"] = views.get(("/samples/" if sample else "/blog/") + item["slug"], 0)
            if sample:
                row = samples.get(item["slug"], {})
                item.update(clicks=row.get("cta_clicks", 0), selections=row.get("card_views", 0))
    except (sqlite3.Error, OSError):
        pass
    return {"items": items, "issues": issues, "measured": measured, "window": bounds}


def _evaluation(path: Path) -> dict:
    """Only expose aggregates from complete, single-model, three-turn runs."""
    if path.is_symlink() or path.stat().st_size > 8_000_000:
        raise ValueError("unsupported report")
    records = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not 1 <= len(records) <= 100:
        raise ValueError("invalid run length")
    models = set()
    names = set()
    for row in records:
        if (not isinstance(row, dict) or row.get("mode") != "live" or row.get("calls") != 3
                or not isinstance(row.get("models"), list) or len(row["models"]) != 3
                or not isinstance(row.get("turn_answers"), list) or len(row["turn_answers"]) != 3
                or not all(isinstance(answer, str) and answer.strip() for answer in row["turn_answers"])):
            raise ValueError("not a complete model run")
        models.update(row["models"])
        names.add(row["name"])
    if len(models) != 1 or len(names) != len(records):
        raise ValueError("mixed models or duplicate cases")
    model = models.pop()
    if not isinstance(model, str) or not 1 <= len(model) <= 120:
        raise ValueError("missing model")
    summary = {
        "model": model, "cases": len(records), "families": len({r["family"] for r in records}),
        "recorded_at": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
    }
    for metric in ("output_score", "attribution_score"):
        values = [r[metric] for r in records]
        if not all(type(v) in (int, float) and 0 <= v <= 1 for v in values):
            raise ValueError("invalid metric")
        summary[metric] = round(sum(values) / len(values), 4)
    return summary


@router.get("/evaluations")
def evaluations():
    """Read reports only. This endpoint cannot initiate a model call."""
    root = storage.DATA_DIR / "evaluations"
    results = []
    excluded = 0
    # Timestamped names sort newest first. Bound work even with years of history.
    for path in sorted(root.glob("research-continuity-live-*.jsonl"), reverse=True)[:12]:
        try:
            results.append(_evaluation(path))
        except (KeyError, OSError, TypeError, ValueError, OverflowError):
            excluded += 1
    results.sort(key=lambda run: run["recorded_at"], reverse=True)
    return {"runs": results, "excluded": excluded}
