"""Exercise built web assets with isolated Chromium contexts and synthetic API replies.

Run from the server checkout after building web-ui:
    python -m scripts.audit_graph_delivery --dist web-ui/dist
Supply --baseline OLD_DIST to compare the same requests with a prior build.
No live API calls or account credentials. Byte counts are uncompressed file
sizes and per-file gzip estimates, not wall time or production transfers.
"""
import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

ORIGIN = "https://graph-check.invalid"
PAPERS = [
    {"title": f"Evidence study {i}", "doi": f"10.9999/{i}", "result_key": f"doi:10.9999/{i}",
     "year": 2021 + i, "authors": ["Fixture"], "citations": i, "source": "arxiv", "doc_id": str(i)}
    for i in range(3)
]
GRAPH = {
    "nodes": [{"id": p["result_key"], "title": p["title"], "x": i / 2 - .5,
               "y": .4 if i == 1 else -.4, "year": p["year"]} for i, p in enumerate(PAPERS)],
    "edges": [{"source": p["result_key"], "target": PAPERS[0]["result_key"], "weight": .8} for p in PAPERS[1:]],
}
POST = {"id": "example", "slug": "fixture", "title": "Fixture", "excerpt": "Math.",
        "author": "Example", "created_at": "2026-01-01", "tags": [], "reading_time_min": 1,
        "content": "## Verification\n\nInline math $x^2+1$."}


def run_case(browser, root, case, baseline):
    root = root.resolve()
    page = browser.new_page(viewport={"width": 1300, "height": 860}, service_workers="block")
    page.set_default_timeout(8000)
    calls, requests, errors = Counter(), [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route_request(route):
        url = urlsplit(route.request.url)
        if url.hostname != "graph-check.invalid":
            errors.append("unexpected external resource")
            route.abort()
            return
        path = url.path
        if path.startswith("/api/"):
            calls[path] += 1
            if case == "data_retry" and path == "/api/graph-data" and calls[path] == 1:
                route.fulfill(status=503, json={"detail": "internal-test-error"})
                return
            fixtures = {
                "/api/auth/verify": {"valid": True, "username": "fixture", "role": "user"},
                "/api/version": {"capabilities": ["graph_agentic"]},
                "/api/search": {"total": len(PAPERS), "results": {"arxiv": PAPERS}},
                "/api/batch-references": {"references": []},
                "/api/graph-data": {"nodes": [], "edges": []} if case == "empty" else GRAPH,
                "/api/blog/posts/fixture": POST,
                "/api/blog/posts": {"posts": [POST], "total": 1},
            }
            route.fulfill(json=fixtures.get(path, {}))
            return
        file = (root / ("index.html" if path in ("/", "/blog/fixture") else path.lstrip("/"))).resolve()
        if not file.is_relative_to(root) or not file.is_file():
            route.fulfill(status=404, body="")
            return
        if file.suffix in (".js", ".css"):
            if case == "runtime_retry" and file.name.startswith("plotly-basic.min-"):
                calls["runtime"] += 1
                if calls["runtime"] == 1:
                    route.abort()
                    return
            requests.append(file)
        route.fulfill(path=file)

    page.route("**/*", route_request)
    if case == "render_retry":
        # A loaded chart can still reject at render time. Fail only the first
        # call so that retry has to remount the renderer with current props.
        page.add_init_script("""
        let plot;
        Object.defineProperty(window, 'Plotly', {
          configurable: true, get() { return plot; },
          set(value) {
            plot = value;
            const render = value.react;
            value.react = function () {
              value.react = render;
              return Promise.reject(new Error('fixture renderer failure'));
            };
          }
        });
        """)
    if case != "home":
        page.add_init_script("localStorage.setItem('access_token','fixture'); localStorage.setItem('username','fixture')")
    path = {"home": "/", "blog": "/blog/fixture"}.get(case, "/?q=graph")
    try:
        page.goto(ORIGIN + path)
        if case == "home":
            page.locator("#home-title").wait_for()
        elif case == "blog":
            page.locator(".blog-detail-content .katex").first.wait_for()
            assert page.locator(".katex").first.evaluate("n => getComputedStyle(n).fontFamily.includes('KaTeX')")
        else:
            expect(page.locator(".paper-card")).to_have_count(len(PAPERS))
            if case == "empty":
                page.get_by_text("그래프 데이터가 없습니다.", exact=True).wait_for()
            else:
                if case.endswith("_retry"):
                    retry = "그래프 데이터 다시 받기" if case == "data_retry" else "그래프 다시 불러오기"
                    button = page.get_by_role("button", name=retry)
                    button.wait_for()
                    assert not page.get_by_text("그래프 준비 완료", exact=True).count()
                    assert "internal-test-error" not in page.locator("body").inner_text()
                    page.locator(".paper-card").nth(1).click()
                    expect(page.locator(".detail-title")).to_have_text(PAPERS[1]["title"])
                    button.click()
                if case == "sigma":
                    page.locator(".sigma-graph-container canvas").first.wait_for()
                    page.get_by_text("표시 3/3편", exact=True).wait_for()
                    page.get_by_text("관계 2/2개", exact=True).wait_for()
                else:
                    page.locator(".js-plotly-plot .scatterlayer .point").first.wait_for()
                if case.endswith("_retry"):
                    expect(page.locator(".detail-title")).to_have_text(PAPERS[1]["title"])
                    assert calls["/api/graph-data"] == (2 if case == "data_retry" else 1)
                if case == "runtime_retry":
                    assert calls["runtime"] == 2
                if case == "render_retry":
                    assert "fixture renderer failure" not in page.locator("body").inner_text()
                assert calls["/api/search"] == 1
        page.wait_for_load_state("networkidle")
        assert not errors, (case, errors)
        assets = sorted(set(requests))
        files = [asset.name for asset in assets]
        if not baseline:
            if case != "blog":
                assert not any(name.startswith(("vendor-markdown-", "vendor-math-")) for name in files)
            assert any(name.startswith("vendor-sigma-") for name in files) == (case == "sigma")
            runtimes = [f for f in requests if f.name.startswith("plotly-basic.min-")]
            assert len(runtimes) == int(case == "graph" or case.endswith("_retry"))
            if case == "empty":
                assert not any(name.startswith("GraphView-") for name in files)
            if case == "graph":
                original = Path(__file__).resolve().parents[1] / "web-ui/node_modules/plotly.js-basic-dist-min/plotly-basic.min.js"
                assert runtimes[0].read_bytes() == original.read_bytes()
        report = {"js": 0, "css": 0, "js_gzip": 0, "css_gzip": 0}
        for asset in assets:
            kind = asset.suffix[1:]
            report[kind] += asset.stat().st_size
            report[kind + "_gzip"] += len(gzip.compress(asset.read_bytes(), compresslevel=6, mtime=0))
        return {**report, "files": files}
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=Path("web-ui/dist"))
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--sigma-dist", type=Path, help="Optional VITE_USE_SIGMA=true build")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        report = {}
        for key, root in (("before", args.baseline), ("after", args.dist)):
            if root:
                cases = ["home", "empty", "graph", "blog"]
                if key == "after":
                    cases.extend(["data_retry", "runtime_retry", "render_retry"])
                report[key] = {case: run_case(browser, root, case, key == "before") for case in cases}
        if args.sigma_dist:
            report["after"]["sigma"] = run_case(browser, args.sigma_dist, "sigma", False)
        browser.close()
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
