"""Compare the default local follow-up against a frozen synthetic replay, offline only."""

import argparse
import json
from pathlib import Path

from src.search_eval.graph_followup_eval import audit_overlap, capture, report

ROOT = Path(__file__).resolve().parents[2] / "data/search_eval"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--audit-overlap",
        type=Path,
        nargs=2,
        metavar=("PREVIOUS", "CURRENT"),
        help="Audit prior development family/text exposure in a newer test split",
    )
    parser.add_argument("--fixture", type=Path, default=ROOT / "graph_followup_v1.json")
    parser.add_argument(
        "--baseline", type=Path, help="Override the paired baseline snapshot"
    )
    parser.add_argument(
        "--preference",
        choices=("similar", "citing", "references"),
        help="Compare an opt-in first relation with the current default on the same cases",
    )
    parser.add_argument(
        "--snapshot", action="store_true", help="Print replay instead of comparison"
    )
    parser.add_argument(
        "--revision", default="working-tree", help="Label for the code being run"
    )
    args = parser.parse_args()
    if args.audit_overlap:
        previous, current = (
            json.loads(p.read_text(encoding="utf-8")) for p in args.audit_overlap
        )
        print(json.dumps(audit_overlap(previous, current), indent=2))
        return
    dataset = json.loads(args.fixture.read_text(encoding="utf-8"))
    current = capture(dataset, args.revision, args.preference)
    if args.snapshot:
        payload = current
    else:
        if args.preference and not args.baseline:
            baseline = capture(dataset, args.revision)
        else:
            path = args.baseline or ROOT / "graph_followup_baseline_v1.json"
            baseline = json.loads(path.read_text(encoding="utf-8"))
        payload = report(dataset, baseline, current)
    print(json.dumps(payload, indent=2, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
