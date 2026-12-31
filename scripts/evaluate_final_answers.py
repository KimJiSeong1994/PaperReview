"""Replay the 24 Korean final-answer cases. No network or user data by default.

--responses FILE reads JSONL captures. Add --grades FILE to apply an independent
reviewer's JSON mapping of case IDs to [content 0/1, evidence 0/1, reason, ...].
Only --live --out NEWFILE uses paid model calls. Never upload a grading file.
"""
from __future__ import annotations

import argparse
import asyncio
from contextlib import ExitStack
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
FIXTURE = ROOT / "scripts/fixtures/final_answers.json"
SAMPLES = {"g": "graphrag-core-explained", "m": "long-term-agent-memory"}
IDS = [f"{group}{i:02}" for group, size in zip("ABCDEF", (6, 4, 4, 2, 4, 4)) for i in range(1, size + 1)]
PARENTS = {"E02": "E01", "E04": "E03", "F04": "F03"}


def parse(text):
    def unique(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError(f"중복된 키: {key}")
            result[key] = value
        return result

    return json.loads(text, object_pairs_hook=unique)


def load_protocol():
    plan = parse(FIXTURE.read_text(encoding="utf8"))
    sources = {}
    for key, slug in SAMPLES.items():
        sample = parse((ROOT / "data/samples/conversations" / f"{slug}.json").read_text(encoding="utf8"))
        sources[key] = next(b for t in sample["turns"] for b in t["blocks"] if b["type"] == "search_results")
    validate(plan, sources)
    return plan, sources


def validate(plan, sources):
    if [c[0] for c in plan["cases"]] != IDS or len(plan["pdf"]) != 3:
        raise ValueError("24개 문항과 3쪽 문서가 필요합니다.")
    for key, corpus, question, facts, expected, *parent in plan["cases"]:
        papers = sources[corpus]["papers"]
        if len(papers) != 20 or not question.strip() or not facts or not expected:
            raise ValueError(f"{key}: 원본 자료와 채점 요건을 확인하세요.")
        if parent != ([PARENTS[key]] if key in PARENTS else []):
            raise ValueError(f"{key}: 선행 문항 오류")
        available = {str(i) for i, p in enumerate(papers, 1) if p.get("abstract")}
        if key.startswith("E"):
            available.add("B1" if key in ("E01", "E02") else "R1")
        if key.startswith("F"):
            available.update({"P1", "P2", "P3"})
        if not set(expected) <= available:
            raise ValueError(f"{key}: 유효하지 않은 근거 번호")


def generated(row):
    turn = row.get("turn", {})
    calls = [c for c in row["calls"] if c["kind"] == "answer"]
    return bool(len(calls) == 1 and calls[0].get("complete") is True and calls[0].get("state") == "completed"
                and isinstance(calls[0].get("raw"), str) and calls[0]["raw"].strip()
                and calls[0].get("returned") == turn.get("model") == calls[0].get("requested")
                and turn.get("model") and turn["status"] == "done" and turn["content"].strip())


def structural(case, turn, papers):
    from app.assistant.evidence import CitationStream

    key, _, _, _, expected, *parent = case
    blocks = {b["type"]: b for b in turn["blocks"]}
    scope = blocks.get("evidence_scope", {})
    ranks = [int(n) for n in expected if n.isdecimal()]
    whole = key.startswith("D")
    if whole:
        ranks = list(range(1, len(papers) + 1))
    if ranks and (scope.get("total") != len(papers) or scope.get("scope") != ("all" if whole else "selection")
                  or scope.get("paper_indices") != ranks or bool(scope.get("inherited")) != bool(parent)):
        return False
    allowed = {str(n) for n in ranks if papers[n - 1].get("abstract")}
    if "B1" in expected:
        saved = blocks.get("bookmark_refs", {}).get("bookmarks", [])
        if not saved or saved[0].get("id") != "ref-g7":
            return False
        allowed.add("B1")
    if "R1" in expected:
        if blocks.get("review_ref", {}).get("session_id") != "ref-m4":
            return False
        allowed.add("R1")
    if key.startswith("F"):
        doc = blocks.get("document_ref", {})
        if doc.get("id") != "fixture-pdf" or doc.get("read_pages") != 3:
            return False
        allowed.update({"P1", "P2", "P3"})
    # Evaluate the UI text. Marker inclusion does not prove a claim.
    checked = []
    guard = CitationStream(checked.append, allowed, expected)
    guard.feed(turn["content"])
    guard.finish()
    text = "".join(checked)
    return not guard.missing and "출처 확인 필요" not in text and "근거 인용을 확인하지 못했습니다" not in text


def evaluate(plan, sources, rows, grades=None):
    by_id = {r["id"]: r for r in rows}
    if len(rows) != len(IDS) or set(by_id) != set(IDS) or len({r["revision"] for r in rows}) != 1:
        raise ValueError("한 버전의 24개 문항이 각각 한 번씩 있어야 합니다.")
    if len({r["turn"]["model"] for r in rows if r.get("valid") is True}) > 1:
        raise ValueError("서로 다른 답변 모델의 결과가 섞여 있습니다.")
    if grades is not None and (not isinstance(grades, dict) or set(grades) != set(IDS)):
        raise ValueError("24개 문항 모두 검토자 판정이 필요합니다.")
    totals = dict(n=len(IDS), generated=0, structural_pass=0, structural_failures=[])
    if grades is not None:
        totals.update(content_pass=0, evidence_pass=0, strict_pass=0, strict_failures=[])
    for case in plan["cases"]:
        key, corpus, question = case[:3]
        row = by_id[key]
        ref = reference(key)
        expected_blocks = [{"type": "research_ref", **ref}] if ref else []
        if row["user"]["content"] != question or row["user"]["blocks"] != expected_blocks:
            raise ValueError(f"{key}: 평가 질문 또는 선택 자료 불일치")
        valid = row.get("valid") is True and generated(row)
        ok = valid and structural(case, row["turn"], sources[corpus]["papers"])
        totals["generated"] += valid
        totals["structural_pass"] += ok
        if not ok:
            totals["structural_failures"].append(key)
        if grades is not None:
            mark = grades[key]
            if (not isinstance(mark, list) or len(mark) < 3 or not isinstance(mark[2], str) or not mark[2].strip()
                    or any(type(n) not in (bool, int) or n not in (0, 1) for n in mark[:2])):
                raise ValueError(f"{key}: 내용·근거 0/1과 검토 이유가 필요합니다.")
            totals["content_pass"] += int(valid and mark[0])
            totals["evidence_pass"] += int(ok and mark[1])
            passed = bool(ok and mark[0] and mark[1])
            totals["strict_pass"] += passed
            if not passed:
                totals["strict_failures"].append(key)
    return totals


def reference(key):
    if key in ("E01", "E03"):
        kind, source, rank = ("bookmark", "ref-g7", 2) if key == "E01" else ("review", "ref-m4", 1)
        return dict(kind=kind, id=source, search_seq=2, paper_indices=[rank])
    if key.startswith("F"):
        return dict(kind="document", id="fixture-pdf", **({"search_seq": 2, "paper_indices": [7]} if key == "F03" else {}))
    return None


class Sink:
    """Store exactly the final turn and the context needed by the next case."""

    def finish_turn(self, turn_id, content, blocks, intent, status, model, latency_ms, answer_context=None):
        self.turn = dict(role="assistant", content=content, blocks=blocks, intent=intent, status=status,
                         model=model, latency_ms=latency_ms, answer_context=answer_context)


def generate(plan, sources, output):
    """Run serially in a dedicated CLI process, with each answer attempted once."""
    with ExitStack() as stack:
        temp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.dict(os.environ, DATA_DIR=str(temp), EVENTS_DB_PATH=str(temp / "events.db"),
                                      PROFILE_DB_PATH=str(temp / "profile.db")))
        from app.assistant import profile, tools, turn_runner as tr
        from routers import bookmarks, conversations, reviews
        from routers.deps.auth import AuthenticatedPrincipal

        principal = AuthenticatedPrincipal("eval-only", "ephemeral")
        saved = sources["g"]["papers"][6]
        review = sources["m"]["papers"][3]
        stub = stack.enter_context(patch.object(conversations, "_get_conversation_db"))
        stub.return_value.use_document.return_value = dict(id="fixture-pdf", title="프로젝트 가람 평가 기록",
                                                          pages=plan["pdf"], page_count=3)
        stack.enter_context(patch.object(bookmarks, "_get_owned", return_value=dict(
            id="ref-g7", title=saved["title"], query="", papers=[saved], report_markdown=saved["abstract"], highlights=[])))
        stack.enter_context(patch.object(reviews, "resolve_owned_completed_review", return_value=dict(
            id="ref-m4", title=review["title"], report_markdown=review["abstract"])))
        stack.enter_context(patch.object(tr, "load_owned_bookmarks", return_value=[]))
        stack.enter_context(patch.object(tr, "build_memory_block", return_value=""))
        stack.enter_context(patch.object(profile, "cached_profile", return_value=None))
        stack.enter_context(patch.object(tr, "remember_turn", return_value=None))
        stack.enter_context(patch.object(tr, "record_llm_usage", return_value=None))
        stack.enter_context(patch.object(tools, "fetch_paper_text", return_value=""))
        names = ("answer_from_results", "answer_from_bookmarks", "answer_from_review", "answer_from_document")
        stack.enter_context(patch.object(tools, "TOOLS_BY_NAME", {k: tools.TOOLS_BY_NAME[k] for k in names}))
        revision = subprocess.check_output(["git", "rev-parse", "--short=8", "HEAD"], cwd=ROOT, text=True).strip()
        if tr.DEFAULT_CONVERSATION_MODEL != "gpt-6.1-sol":
            raise ValueError("이 실측 프로토콜은 gpt-6.1-sol 전용입니다.")
        client = tr.get_openai_client().with_options(max_retries=0, timeout=90.0)
        stack.enter_context(patch.object(tr, "get_openai_client", return_value=client))
        create = client.responses.create
        calls = []

        def observe(**kwargs):
            kind = "answer" if kwargs.get("stream") else "router"
            if any(c["kind"] == kind for c in calls):
                raise RuntimeError("반복 호출 차단")
            entry = dict(kind=kind, requested=kwargs["model"], complete=False)
            calls.append(entry)
            response = create(**kwargs)
            if kind == "router":
                entry.update(complete=response.status == "completed", returned=response.model, state=response.status)
                return response

            def stream():
                parts = []
                try:
                    for event in response:
                        if event.type == "response.output_text.delta":
                            parts.append(event.delta)
                        if event.type == "response.completed":
                            entry.update(complete=True, returned=event.response.model, state=event.response.status)
                        yield event
                finally:
                    entry["raw"] = "".join(parts)
                    response.close()
            return stream()

        stack.enter_context(patch.object(client.responses, "create", observe))
        previous = {}
        with output.open("x", encoding="utf8") as capture:
            for key, group, question, _, _, *parent in plan["cases"]:
                block = sources[group]
                history = [dict(role="user", content=block["query"], seq=1, blocks=[], status="done", intent=None),
                           dict(role="assistant", content="검색 결과 20편입니다.", seq=2, blocks=[block],
                                status="done", intent="search")]
                if parent:
                    prior = previous[parent[0]]
                    history.extend([prior["user"], prior["turn"]])
                ref = reference(key)
                payload = conversations._resolve_research_ref(conversations.ResearchRef(**ref), principal, history) if ref else None
                user = dict(seq=len(history) + 1, role="user", content=question, status="done", intent=None,
                            blocks=conversations._source_blocks(payload) or [])
                calls = []
                events = []
                sink = Sink()
                asyncio.run(tr.run_turn(sink, key, key, principal, history + [user], events.append,
                                        research_ref=payload, private=key.startswith("F")))
                row = dict(id=key, user=user, turn=dict(sink.turn, seq=user["seq"] + 1), revision=revision,
                           calls=calls, utc=datetime.now(timezone.utc).isoformat())
                row["valid"] = generated(row) and "".join(e.get("delta", "") for e in events) == sink.turn["content"]
                print(json.dumps(row, ensure_ascii=False), file=capture, flush=True)
                previous[key] = row
        return list(previous.values())


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--responses", type=Path, help="기존 답변 JSONL 검증")
    parser.add_argument("--grades", type=Path, help="검토자가 작성한 판정 JSON")
    parser.add_argument("--live", action="store_true", help="실제 모델에 유료 요청")
    parser.add_argument("--out", type=Path, help="새 답변 파일")
    args = parser.parse_args(argv)
    if args.live != bool(args.out) or args.live and args.responses or args.grades and not args.responses:
        parser.error("--live --out 새파일 또는 --responses 답변파일 [--grades 판정파일]을 사용하세요.")
    try:
        plan, sources = load_protocol()
        if args.live or args.responses:
            rows = generate(plan, sources, args.out) if args.live else [
                parse(line) for line in args.responses.read_text(encoding="utf8").splitlines()]
            grades = parse(args.grades.read_text(encoding="utf8")) if args.grades else None
            if args.grades and grades is None:
                raise ValueError("검토자 판정이 없습니다.")
            output = evaluate(plan, sources, rows, grades)
        else:
            output = plan
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
