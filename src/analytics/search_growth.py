"""Admin search report. Search exports, referral hits and consented sessions stay separate."""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import re
import sqlite3
from collections import Counter, defaultdict
from contextlib import closing
from pathlib import Path

from .ga4_bigquery_sync import ensure_analytics_db
from .visits_report import KST, _ga4_status, _window_bounds, blog_counts_by_article

PROVIDERS = ("google", "google_ai", "bing_ai", "naver")
WINDOWS = (7, 28, 90)
PILOT = {
    "hipporag-neurobiologically-inspired-long-term-memory",
    "hipporag2-from-rag-to-memory",
    "causalrag-causal-graph-retrieval",
    "causalrag2-hugrag-hierarchical-causal-gating",
    "rag-vs-graphrag-systematic-evaluation",
}
HEADERS = {
    "url": "page", "top pages": "page", "페이지": "page", "인기 페이지": "page", "상위 페이지": "page",
    "클릭": "clicks", "클릭수": "clicks", "노출": "impressions", "노출수": "impressions",
    "순위": "position", "평균 게재순위": "position", "average position": "position",
    "인용": "citations", "인용 수": "citations", "클릭률": "ctr",
}
PAGE = re.compile(r"(?:https://jiphyeonjeon\.kr)?/blog/([a-zA-Z0-9_-]{1,128})(\?view=deep)?")
SCHEMA = """CREATE TABLE IF NOT EXISTS search_page_exports (
    provider TEXT NOT NULL, days INTEGER NOT NULL, end_date TEXT NOT NULL,
    imported_at TEXT NOT NULL, metrics TEXT NOT NULL,
    PRIMARY KEY (provider, days, end_date)
)"""


def catalog(posts: list[dict]) -> dict[str, dict]:
    return {p["slug"]: p for p in posts if p.get("published") and p.get("category") == "paper-review"
            and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", p.get("slug") or "")}


def _count(raw: str) -> int:
    if not re.fullmatch(r"(?:[0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3}){1,3})", raw):
        raise ValueError
    return int(raw.replace(",", ""))


def parse_export(text: str, provider: str, posts: dict[str, dict]) -> tuple[dict, int]:
    """Keep just per-URL numeric observations. Never persist query rows or unknown columns."""
    if provider not in PROVIDERS:
        raise ValueError("지원하지 않는 출처입니다.")
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    headers = [field.strip().lower() for field in next(reader, [])]
    headers = [HEADERS.get(name, name) for name in headers]
    fields = {"citations"} if provider == "bing_ai" else {"clicks", "impressions"}
    allowed = fields | {"page"}
    if provider != "bing_ai":
        allowed.add("ctr")
    if provider == "google":
        allowed.add("position")
    if not (fields | {"page"}) <= set(headers) <= allowed or len(set(headers)) != len(headers):
        raise ValueError("페이지별 CSV의 열 이름과 출처를 확인하세요. 검색어·개인정보 열은 허용하지 않습니다.")
    result = {}
    skipped = 0
    for line, row in enumerate(reader, 2):
        if not row:
            continue
        try:
            record = dict(zip(headers, (v.strip() for v in row), strict=True))
            match = PAGE.fullmatch(record["page"])
            if not match or match[1] not in posts:
                skipped += 1
                continue
            path = match[1] + (match[2] or "")
            if path in result:
                raise ValueError
            values = {name: _count(record[name]) for name in fields}
            if provider != "bing_ai" and values["clicks"] > values["impressions"]:
                raise ValueError
            if record.get("position"):
                position = float(record["position"])
                if not math.isfinite(position) or not 1 <= position <= 1_000_000:
                    raise ValueError
                values["position"] = position
            result[path] = values
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"{line}행의 숫자, 열 수 또는 URL 중복을 확인하세요.") from exc
    if not result:
        raise ValueError("발행된 논문 리뷰와 일치하는 URL이 없습니다.")
    return result, skipped


def save_export(db: Path, provider: str, days: int, end: dt.date, rows: dict, *, preview: bool) -> dict:
    if days not in WINDOWS or provider not in PROVIDERS or not dt.date(2000, 1, 1) <= end <= dt.datetime.now(KST).date():
        raise ValueError("기간과 종료일을 확인하세요.")
    key = (provider, days, end.isoformat())
    if not preview:
        ensure_analytics_db(db)
    with closing(sqlite3.connect(db if db.exists() else ":memory:")) as conn, conn:
        if not preview:
            conn.execute(SCHEMA)
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE name='search_page_exports'").fetchone()
        if exists:
            exists = conn.execute(
                "SELECT 1 FROM search_page_exports WHERE provider=? AND days=? AND end_date=?", key
            ).fetchone()
        if not preview:
            conn.execute("INSERT OR REPLACE INTO search_page_exports VALUES (?, ?, ?, ?, ?)",
                         (*key, dt.datetime.now(dt.timezone.utc).isoformat(), json.dumps(rows)))
    return {"count": len(rows), "replaces": bool(exists), "saved": not preview,
            "start": (end - dt.timedelta(days=days - 1)).isoformat(), "end": end.isoformat()}


def _reports(conn: sqlite3.Connection, days: int, today: dt.date, articles: dict) -> dict:
    sources = {name: None for name in PROVIDERS}
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='search_page_exports'").fetchone():
        return sources
    for provider in PROVIDERS:
        latest = conn.execute(
            "SELECT * FROM search_page_exports WHERE provider=? AND days=? AND end_date<=? "
            "ORDER BY end_date DESC LIMIT 1", (provider, days, today.isoformat())
        ).fetchone()
        if not latest:
            continue
        end = dt.date.fromisoformat(latest["end_date"])
        metrics = json.loads(latest["metrics"])
        totals = Counter()
        positions = 0
        for key, obs in metrics.items():
            slug, _, view = key.partition("?")
            if slug not in articles:
                continue
            article = articles[slug]
            item = article["sources"].setdefault(provider, {"pages": []})
            item["pages"].append({"mode": "deep" if view else "easy", **obs})
            for name in ("impressions", "clicks", "citations"):
                if name in obs:
                    totals[name] += obs[name]
                    item[name] = item.get(name, 0) + obs[name]
            totals["urls"] += 1
            if "position" in obs:
                positions += obs["impressions"]
                totals["weighted"] += obs["position"] * obs["impressions"]
        if not totals["urls"]:
            continue
        previous = conn.execute(
            "SELECT metrics FROM search_page_exports WHERE provider=? AND days=? AND end_date=?",
            (provider, days, (end - dt.timedelta(days=days)).isoformat()),
        ).fetchone()
        prior = json.loads(previous[0]) if previous else {}
        # A truncated export or added URL changes the denominator. Compare identical coverage only.
        key = "citations" if provider == "bing_ai" else "clicks"
        delta = None
        if prior.keys() == metrics.keys() and len(metrics) == totals["urls"]:
            delta = totals[key] - sum(row[key] for row in prior.values())
        weighted = totals.pop("weighted", 0)
        sources[provider] = {
            "delta": delta,
            "start": (end - dt.timedelta(days=days - 1)).isoformat(), "end": end.isoformat(),
            "imported_at": latest["imported_at"], "stale": (today - end).days > 7,
            "position": round(weighted / positions, 2) if positions else None,
            **totals,
        }
    return sources


def opportunities(articles: dict, sources: dict) -> list[dict]:
    """Editorial thresholds only. Scores do not imply expected lift."""
    google = sources["google"]
    baseline = google["clicks"] / google["impressions"] if google and google.get("impressions") else None
    candidates = []
    for slug, article in articles.items():
        if article["pilot"]:
            continue  # Keep the active measurement cohort stable.
        if baseline is not None and not google["stale"]:
            for page in article["sources"].get("google", {}).get("pages", []):
                if page["impressions"] < 100:
                    continue
                reason = None
                if page["clicks"] / page["impressions"] < baseline:
                    reason = "low_ctr"
                elif 4 <= page.get("position", 0) <= 20:
                    reason = "near_top"
                if reason:
                    candidates.append({"slug": slug, "reason": reason, **page})
        for mode, counts in article["reading"].items():
            if counts["reads"] >= 20 and counts["clicks"] == 0:
                candidates.append({"slug": slug, "mode": mode, "reason": "no_question", **counts})
    return sorted(candidates, key=lambda item: (
        item["reason"], -item.get("impressions", item.get("reads", 0)), item["slug"]
    ))


def link_candidates(posts: dict[str, dict]) -> list[dict]:
    """Suggest editorial checks. Tag overlap is not a citation or a finding of superiority."""
    tags = {}
    existing = {}
    by_tag = defaultdict(set)
    for slug, post in posts.items():
        if slug in PILOT:
            continue
        tags[slug] = {t.casefold() for t in post.get("tags", [])} - {"paperreview", "paper-review"}
        for tag in tags[slug]:
            by_tag[tag].add(slug)
        text = (post.get("content") or "") + "\n" + (post.get("deep_content") or "")
        existing[slug] = set(re.findall(r"/blog/([a-zA-Z0-9_-]+)", text))

    proposals = []
    for slug, topics in tags.items():
        counts = Counter(other for tag in topics for other in by_tag[tag]
                         if other != slug and other not in existing[slug])
        matches = [other for other, count in counts.items() if count >= 2]
        if not matches:
            continue
        other = min(matches, key=lambda x: (slug not in existing[x], -counts[x], x))
        proposals.append({
            "slug": slug, "target": other, "tags": sorted(topics & tags[other]),
            "reverse_link": slug in existing[other],
        })
    return sorted(proposals, key=lambda x: (
        not x["reverse_link"], -len(x["tags"]), x["slug"]
    ))


def build_search_growth(db: Path, days: int, posts: dict[str, dict], *, now=None) -> dict:
    window = _window_bounds(days, now)
    end = dt.date.fromisoformat(window["end_date"])
    articles = {slug: {"slug": slug, "title": post["title"], "pilot": slug in PILOT,
                       "reading": {}, "sources": {}, "published": post["created_at"][:10]}
                for slug, post in posts.items()}
    ga4_state = "never_run"
    first_read = None
    with closing(sqlite3.connect(db if db.exists() else ":memory:")) as conn:
        conn.row_factory = sqlite3.Row
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "app_analytics_events" in tables:
            first_read = conn.execute(
                "SELECT MIN(created_at) FROM app_analytics_events WHERE event_name='blog_read' AND created_at<=?",
                (window["end_utc"],)
            ).fetchone()[0]
            for mode in ("easy", "deep"):
                rows = blog_counts_by_article(conn, window["start_utc"], window["end_utc"], mode)
                for row in rows:
                    if row["slug"] in articles:
                        articles[row["slug"]]["reading"][mode] = dict(
                            reads=row["reads"], clicks=row["clicks"], starts=row["starts"]
                        )
        if {"ga_sync_runs", "ga_daily_metrics"} <= tables:
            ga4_state = _ga4_status(conn, window["start_date"], window["end_date"], 1)["state"]
        sources = _reports(conn, days, end, articles)
    return {
        "window": {"days": days, "start": window["start_date"], "end": window["end_date"]},
        "first_read": first_read, "ga4_state": ga4_state, "sources": sources,
        "links": link_candidates(posts),
        "articles": list(articles.values()), "opportunities": opportunities(articles, sources),
    }
