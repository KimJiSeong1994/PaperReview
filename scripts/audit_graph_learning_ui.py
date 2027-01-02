"""Run the production build in Chromium with mock API responses, without opening a network connection."""

import argparse
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from scripts.audit_graph_delivery import GRAPH, ORIGIN, PAPERS

LEARNING = "/api/search/graph-learning"
FOLLOW = "/api/search/graph-followup"


def check(browser, dist, out, width, theme):
    page = browser.new_page(
        viewport={"width": width, "height": 844},
        service_workers="block",
        locale="ko-KR",
    )
    page.set_default_timeout(5500)
    errors, events, requests = [], [], []
    settings: dict[str, str | bool | None] = {
        "available": True,
        "grant": None,
        "preferred": None,
    }
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(f"""localStorage.setItem("theme", "{theme}");
      localStorage.setItem("username", "fixture");localStorage.setItem("access_token", "fixture");""")

    def handle(route):
        req = route.request
        u = urlsplit(req.url)
        path = u.path
        if u.hostname != "graph-check.invalid":
            errors.append("unexpected network request")
            return route.abort()
        if not path.startswith("/api/"):
            file = (dist / (path.lstrip("/") or "index.html")).resolve()
            if file.is_relative_to(dist) and file.is_file():
                return route.fulfill(path=file)
            return route.fulfill(status=404, body="")
        if path == LEARNING:
            if req.method == "PUT":
                settings["grant"] = "a" * 32 if req.post_data_json["enabled"] else None
            return route.fulfill(json=settings)
        if path == LEARNING + "/prepare":
            return route.fulfill(json={"grant": settings["grant"], "edit": "e" * 32})
        if path == LEARNING + "/events":
            events.append(req.post_data_json)
            return route.fulfill(json={"preferred": None})
        if path == FOLLOW:
            requests.append(req.post_data_json)
            result = {
                "reason": "related",
                "stop_reason": "candidates_found",
                "needs_external": False,
                "steps": [{"action": "similar", "status": "ok", "new": 2}],
                "evidence": [],
                "additions": [
                    {
                        "title": "Evidence study 0",
                        "via": "similar",
                        "seed_rank": 1,
                        "year": "2025",
                        "url": "https://doi.org/10.9999/0",
                    },
                    {
                        "title": "그래프 기반 학술 검색의 재현성과 인용 근거",
                        "via": "similar",
                        "seed_rank": 2,
                        "year": "2026",
                        "url": "https://doi.org/10.1234/study",
                    },
                ],
            }
            if settings["grant"] and "learning" in requests[-1]:
                result["attempt"] = "b" * 32
            return route.fulfill(json=result)
        if path == "/api/deep-search":
            errors.append("unexpected external exploration")
        return route.fulfill(
            json={
                "/api/version": {
                    "capabilities": [
                        "graph_agentic",
                        "graph_followup",
                        "graph_learning",
                    ]
                },
                "/api/auth/verify": {
                    "valid": True,
                    "username": "fixture",
                    "role": "user",
                },
                "/api/search": {
                    "total": len(PAPERS),
                    "results": {"arxiv": PAPERS},
                    "cache_hit": True,
                },
                "/api/graph-data": GRAPH,
                "/api/me/conversations": [],
                "/api/bookmarks": [],
                "/api/batch-references": {"references": []},
            }.get(path, {})
        )

    page.route("**/*", handle)

    def shot(name):
        page.evaluate("document.fonts.ready")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if out:
            out.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=out / f"{width}-{theme}-{name}.png")

    try:
        page.goto(ORIGIN + "/?q=graph", wait_until="domcontentloaded")
        mode = page.locator("button.ag-mode").first
        summary = page.locator(".ag-summary").first
        summary.click()
        assert "learning" not in requests[0] and not events
        expect(page.locator(".ag-votes")).to_have_count(0)
        mode.click()
        page.get_by_role("menuitem", name="맞춤 설정…").click()
        shot("consent")
        page.get_by_role("button", name="기록에 동의하고 평가 반영").click()
        page.get_by_text("다음 검색부터 평가할 수 있습니다.").wait_for()
        page.get_by_role("button", name="닫기", exact=True).first.click()
        assert len(requests) == 1 and not events
        page.goto(ORIGIN + "/?q=graph", wait_until="domcontentloaded")
        summary.click()
        assert requests[-1]["learning"]["cache_hit"] is True
        helpful = page.get_by_role("button", name="도움 됨")
        helpful.scroll_into_view_if_needed()
        page.wait_for_timeout(1200)
        helpful.click()
        expect(helpful).to_have_attribute("aria-pressed", "true")
        summary.click()
        summary.click()
        expect(helpful).to_have_attribute("aria-pressed", "true")
        shot("voted")
        mode.click()
        page.get_by_role("menuitem", name="맞춤 설정…").click()
        page.get_by_role("button", name="동의 철회 및 기록 삭제").click()
        page.get_by_text("검색 평가 기록과 선호를 삭제했습니다.").wait_for()
        expect(page.locator(".ag-votes")).to_have_count(0)
        assert settings["grant"] is None and not errors, errors
        kinds = [e["kind"] for e in events]
        assert "expanded" in kinds and "viewed" in kinds and "helpful" in kinds, kinds
        assert all(e.get("slot") == 2 or e.get("slots") == [2] for e in events)
        print(width, theme, len(requests), kinds)
    finally:
        page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=Path("web-ui/dist"))
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for width, theme in ((390, "light"), (320, "dark"), (1300, "light")):
            check(browser, args.dist.resolve(), args.out, width, theme)
        browser.close()
