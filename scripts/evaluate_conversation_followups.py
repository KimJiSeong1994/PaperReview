"""Offline reference/route regression gate. No model, network, or account data."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.assistant import turn_runner as tr  # noqa: E402

DEFAULT_CASES = ROOT / "data/eval/conversation_followups.json"


def evaluate_cases(cases: list[dict]) -> list[dict]:
    results = []
    for case in cases:
        message, history, papers = case["message"], case["history"], case["papers"]
        expected = case["expected"]
        route = tr.precheck_route(message, history, papers)
        action = route["action"] if route else None
        refs = tr.answer_refs(message, history, papers) if action == "answer" else []
        action_ok = action == expected["action"]
        refs_ok = refs == expected["refs"] if expected["action"] == "answer" else None
        results.append({
            "id": case["id"], "actual_action": action, "actual_refs": refs,
            "action_ok": action_ok, "refs_ok": refs_ok, "passed": action_ok and refs_ok is not False,
        })
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text(encoding="utf-8"))
    if not cases or len(set(c["id"] for c in cases)) != len(cases):
        parser.error("Cases must be nonempty and have unique IDs.")
    results = evaluate_cases(cases)
    summary = {}
    for key in ("action_ok", "refs_ok", "passed"):
        checks = [r[key] for r in results if r[key] is not None]
        summary[key] = {"passed": sum(checks), "total": len(checks)}
    failures = [r for r in results if not r["passed"]]
    print(json.dumps({"summary": summary, "failures": failures}, indent=2, ensure_ascii=False))
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
