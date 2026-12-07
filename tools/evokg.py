"""EvoKG: append-only experience memory for agent work, after MAGE (arXiv:2605.10064).

One markdown note per memory lives under ``<store>/experience``; task types, skills and
prerequisite edges live in ``<store>/registry.json``. Mastery, the learnable frontier and
the next consolidation targets are recomputed from the notes on every read, so the store
holds no mutable state that could need a rollback. Every rule ``record`` enforces is
checked again on read, and a note's file name must equal the id derived from its content,
so a sync-conflict copy, a hand-written file or an edited body cannot reach a prompt.
Skill documents are the exception that can need a rollback: ``<store>/skill-docs`` keeps the
copies ``snapshot`` and ``record --mutates`` make of them, and undoing a change is copying one back.

    python3 tools/evokg.py bundle --task-type paper-deep-review --query "..."
    python3 tools/evokg.py record --outcome failure --task-type paper-deep-review \\
        --skill source-audit --title "..." --reward-source verify.py --evidence <path> --body -
    python3 tools/evokg.py status
    python3 tools/evokg.py snapshot <skill document>   # before editing it

The store is ``--store`` or ``$EVOKG_HOME``. Standard library only, Python 3.9+.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from graphlib import CycleError, TopologicalSorter
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence

K = 3  # memories per bundle (MAGE Table 8)
LONG_CONTEXT_CHARS = 500  # shorter query: 2 success + 1 failure, otherwise 1 + 2
MAX_BODY_CHARS = 1500  # bounds what one bundle can add to a prompt
EVIDENCE_SHOWN = 160  # a principle's evidence lists note ids; the bundle shows only its head
ALPHA, GAMMA, THETA = 0.6, 0.1, 0.5  # mastery ratchet (Eq. 2) and the mastered threshold
# ponytail: weights are a convention, not calibrated; change them here (a failure's mastery cost vs a success)
SEVERITY_WEIGHT = {"major": 1.0, "minor": 0.5, "nit": 0.0}
LAMBDA, TOP_M = 0.3, 3  # recency-weighted round-robin (Eq. 1)
DELTA, MIN_SAMPLES = 0.03, 5  # regression flag after a skill document changed
OUTCOMES = ("success", "failure", "principle")
_LABELS = {"success": "성공 예시", "failure": "실패 교정", "principle": "원칙"}
_FIELDS = ("type", "outcome", "task_type", "skill", "title", "created", "reward_source", "evidence",
           "severity", "supersedes", "mutates_path", "mutates_sha256", "tags")
_ID = re.compile(r"\d{8}-[sfp]-[a-z0-9-]+-[0-9a-f]{8}")

Note = Dict[str, Any]


class EvoKGError(ValueError):
    """A write or read the store refuses; the message says how to fix it."""


def _scalar(raw: str) -> Any:
    try:
        return json.loads(raw)
    except ValueError:  # hand-edited: unquoted, or YAML single-quoted
        return raw[1:-1].replace("''", "'") if raw[:1] == raw[-1:] == "'" and len(raw) > 1 else raw.strip('"')


def _note_id(note: Note) -> str:
    """The file name a note must have: date, outcome, task type and a hash of what it says."""
    digest = hashlib.sha256(f"{note['created']}\n{note['title']}\n{note['body']}".encode("utf-8")).hexdigest()[:8]
    return f"{note['created'][:10].replace('-', '')}-{note['outcome'][0]}-{note['task_type']}-{digest}"


def _check_provenance(note: Note) -> None:
    """Who graded it and where that is written down. Applied when recording and on every read."""
    source, evidence = (str(note.get(field) or "").strip() for field in ("reward_source", "evidence"))
    if not source or not evidence:
        raise EvoKGError("evidence 와 reward_source(예: verify.py, 독립 검증 레인, CI, 사용자)가 필요합니다")
    if note["outcome"] == "success" and source.lower().startswith("self"):
        raise EvoKGError("성공은 작성자가 아닌 것이 채점해야 합니다. reward_source 에 검증 주체를 적으세요")


def _check_links(note: Note, by_id: Dict[str, Note], tasks: Dict[str, Any]) -> None:
    """What a note points at: its skill, the notes it replaces, and (for a principle) its grounds.

    These fields can be edited in Obsidian without changing the file name, so they are checked on
    every read as well as at record time. A note replaces only an existing note of its own kind,
    which keeps the success/failure counts whole (any note may be corrected this way, including one
    filed under the wrong date or task type). A principle goes in front of every bundle of its task
    type, so it cannot come from nowhere: its evidence has to name a success or failure note of
    that task type.
    """
    if note["skill"] not in tasks.get(note["task_type"], {}).get("skills", ()):
        raise EvoKGError(f"registry.json 에서 '{note['skill']}' 은 '{note['task_type']}' 의 스킬이 아닙니다")
    is_principle = note["outcome"] == "principle"
    for target in note["supersedes"]:
        old = by_id.get(target)
        if old is None or old is note:
            raise EvoKGError(f"supersedes 대상이 없습니다: {target}")
        if (old["outcome"] == "principle") != is_principle:
            raise EvoKGError(f"원칙은 원칙만, 성공·실패 노트는 성공·실패 노트만 대체합니다: {target}")
    if is_principle and not any(
            cited in by_id and by_id[cited]["task_type"] == note["task_type"] and by_id[cited]["outcome"] != "principle"
            for cited in _ID.findall(str(note.get("evidence") or ""))):
        raise EvoKGError("원칙의 evidence 에는 그 원칙이 묶은 같은 과제 유형의 성공·실패 노트 id 가 있어야 합니다")


def _parse(path: Path, note_id: Optional[str] = None) -> Note:
    """Read one note; its id is the file name unless given. Tolerates Obsidian rewriting the
    frontmatter (block lists, unquoted strings)."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:  # e.g. an iCloud file that could not be downloaded, or not UTF-8
        raise EvoKGError(f"노트를 읽을 수 없습니다: {path}") from exc
    parts = re.split(r"\n---[ \t]*\n", text[4:], maxsplit=1) if text.startswith("---\n") else []
    front, body = parts if len(parts) == 2 else ("", text)
    note: Note = {"id": note_id or path.stem}
    key = None
    for line in front.split("\n"):  # not splitlines(): U+2028, U+2029 and U+0085 may sit inside a value
        if line.lstrip().startswith("- ") and key:
            if not isinstance(note.get(key), list):
                note[key] = []
            note[key].append(_scalar(line.split("- ", 1)[1].strip()))
            continue
        key, found, raw = line.partition(":")
        key = key.strip() if found else None
        if key:
            note[key] = _scalar(raw.strip()) if raw.strip() else []
    replaced = note.get("supersedes") or []
    if isinstance(replaced, str):  # a scalar or an unquoted flow list after a hand edit
        replaced = [item.strip(" '\"") for item in replaced.strip("[]").split(",") if item.strip()]
    note["supersedes"] = replaced
    note["title"] = str(note.get("title") or "")
    body = body.strip()
    note["body"] = body.partition("\n")[2].strip() if body.startswith("# ") else body
    try:
        if note.get("type") != "agent-experience" or note.get("outcome") not in OUTCOMES or not all(
                isinstance(note.get(field), str) and note[field] for field in ("task_type", "skill", "created")):
            raise EvoKGError("노트가 아니거나 type·outcome·task_type·skill·created 가 깨진 파일입니다")
        note["created"] = _utc(note["created"])  # one format, so plain string order is time order
        _check_provenance(note)
        if note.get("severity") in ([], None, ""):
            note.pop("severity", None)  # an emptied property reads as absent, like the other optional fields
        if "severity" in note and (note["severity"] not in list(SEVERITY_WEIGHT) or note["outcome"] != "failure"):
            raise EvoKGError(f"severity 는 실패 노트에만 쓰고 {list(SEVERITY_WEIGHT)} 중 하나여야 합니다")
        if note["id"] != _note_id(note):
            raise EvoKGError("파일 이름이 내용과 맞지 않습니다. 동기화 충돌 사본이거나, 기록 뒤에 제목·본문·created 가 "
                             "바뀌었거나, record 를 거치지 않은 파일입니다")
    except EvoKGError as exc:
        raise EvoKGError(f"{exc}: {path}") from exc
    return note


def _render(note: Note) -> str:
    front = "\n".join(
        f"{key}: {json.dumps(note[key], ensure_ascii=False)}" for key in _FIELDS if note.get(key) not in (None, "", [])
    )
    return f"---\n{front}\n---\n# {note['title']}\n\n{note['body']}\n"


def load_registry(store: Path) -> Dict[str, Any]:
    """Task types and skills; rejects dangling references and prerequisite cycles."""
    try:
        registry = json.loads((store / "registry.json").read_text(encoding="utf-8"))
        skills, tasks = registry["skills"], registry["task_types"]
        edges = {name: list(skill.get("prerequisites", [])) for name, skill in skills.items()}
        used = {s for task in tasks.values() for s in task["skills"]} | {p for ps in edges.values() for p in ps}
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise EvoKGError(f"{store / 'registry.json'} 을 읽을 수 없습니다: {exc!r}") from exc
    if used - set(skills):
        raise EvoKGError(f"registry.json 이 등록되지 않은 스킬을 가리킵니다: {sorted(used - set(skills))}")
    odd = [name for name in (*skills, *tasks) if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name)]
    if odd:  # ids become file names and Obsidian tags
        raise EvoKGError(f"registry.json 의 id 는 소문자·숫자·하이픈만 씁니다: {odd}")
    try:
        tuple(TopologicalSorter(edges).static_order())
    except CycleError as exc:
        raise EvoKGError(f"선수 그래프에 순환이 있습니다: {exc.args[1]}") from exc
    return registry


def load_notes(store: Path) -> List[Note]:
    """Every note, oldest first, each one re-checked against the rules ``record`` enforces."""
    tasks = load_registry(store)["task_types"]
    folder = store / "experience"
    offline = sorted(path.name for path in folder.glob(".*.md.icloud"))
    if offline:  # an evicted note would silently drop out of bundles and duplicate checks
        raise EvoKGError(f"iCloud 에서 내려받지 않은 노트가 있습니다. 내려받은 뒤 다시 실행하세요: {offline[:3]}")
    notes = sorted((_parse(path) for path in folder.glob("*.md")), key=lambda n: (n["created"], n["id"]))
    by_id = {note["id"]: note for note in notes}
    for note in notes:
        try:
            _check_links(note, by_id, tasks)
        except EvoKGError as exc:
            raise EvoKGError(f"{exc}: {folder / (note['id'] + '.md')}") from exc
    try:  # notes that supersede each other would all vanish
        tuple(TopologicalSorter({note["id"]: note["supersedes"] for note in notes}).static_order())
    except CycleError as exc:
        raise EvoKGError(f"supersedes 가 서로를 가리킵니다: {exc.args[1]}") from exc
    return notes


def eligible(notes: Sequence[Note]) -> List[Note]:
    """Notes no later note supersedes. Superseded notes stay on disk but never reach a prompt."""
    superseded = {old for note in notes for old in note["supersedes"]}
    return [note for note in notes if note["id"] not in superseded]


def _utc(value: Optional[str]) -> str:
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00")) if value else datetime.now(timezone.utc)
    except ValueError as exc:
        raise EvoKGError(f"--created 는 ISO-8601 이어야 합니다: {value}") from exc
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds")


def _norm(text: str) -> str:
    return " ".join(text.lower().split())


def _copy_folder(store: Path, document: Path) -> Path:
    """Where one skill document's copies live. The path hash keeps same-named documents apart."""
    where = hashlib.sha256(str(document).encode("utf-8")).hexdigest()[:8]
    return store / "skill-docs" / f"{document.parent.name}-{document.name}-{where}"


def _copies(store: Path, document: Path) -> List[Path]:
    """Kept versions of one skill document, oldest first (names start with the UTC time they were kept)."""
    folder = _copy_folder(store, document)
    offline = sorted(path.name for path in folder.glob(".*.snapshot.icloud"))
    if offline:  # an evicted copy would silently shift which version counts as the earlier one
        raise EvoKGError(f"iCloud 에서 내려받지 않은 사본이 있습니다. 내려받은 뒤 다시 실행하세요: {offline[:3]}")
    return sorted(folder.glob("*.snapshot"))


def snapshot(store: Path, document: Path, data: Optional[bytes] = None) -> Path:
    """Keep a copy of a skill document in the store and return it. An unchanged document is not copied again."""
    try:
        data = document.read_bytes() if data is None else data
    except OSError as exc:
        raise EvoKGError(f"문서를 읽을 수 없습니다: {document}") from exc
    digest = hashlib.sha256(data).hexdigest()[:12]
    kept = _copies(store, document)
    if kept and kept[-1].stem.endswith(digest):
        return kept[-1]
    # ".snapshot", not ".md": Obsidian must not index old skill documents as notes
    target = _copy_folder(store, document) / f"{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}-{digest}.snapshot"
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    except OSError as exc:
        raise EvoKGError(f"사본을 쓸 수 없습니다: {target}") from exc
    return target


def earlier_copy(store: Path, document: Path, sha256: Optional[str]) -> Optional[Path]:
    """The kept version just before the one a change note recorded: what a rollback copies back.

    If the same version was recorded more than once, the latest occurrence is the reference point.
    """
    kept = _copies(store, document)
    found = [index for index, path in enumerate(kept) if sha256 and path.stem.endswith(sha256[:12])]
    return kept[found[-1] - 1] if found and found[-1] else None


def record(
    store: Path, *, outcome: str, task_type: str, skill: str, title: str, body: str, reward_source: str,
    evidence: str, supersedes: Sequence[str] = (), mutates: Optional[str] = None, created: Optional[str] = None,
    severity: Optional[str] = None,
) -> Path:
    """Append one memory and return its path. Never overwrites: a correction is a new note that supersedes."""
    tasks = load_registry(store)["task_types"]
    title = " ".join(title.split())
    body = body.replace("\r\n", "\n").replace("\r", "\n").strip()  # reading converts these; hash what will be read
    if outcome not in OUTCOMES:
        raise EvoKGError(f"outcome 은 {OUTCOMES} 중 하나여야 합니다")
    if task_type not in tasks:
        raise EvoKGError(f"등록되지 않은 과제 유형 '{task_type}'. registry.json: {sorted(tasks)}")
    if not title or not body:
        raise EvoKGError("title 과 body 가 필요합니다")
    try:  # bytes that were not UTF-8 reach Python as lone surrogates, which cannot be hashed or written
        "\n".join((title, body, evidence, reward_source, mutates or "")).encode("utf-8")
    except UnicodeError as exc:
        raise EvoKGError("UTF-8 로 쓸 수 없는 문자가 들어 있습니다. 입력의 인코딩을 확인하세요") from exc
    if len(body) > MAX_BODY_CHARS:
        raise EvoKGError(f"body 가 {len(body)}자입니다. {MAX_BODY_CHARS}자 이하로 줄이세요")
    if mutates and outcome != "principle":
        raise EvoKGError("--mutates 는 principle 노트에만 씁니다")
    if severity is not None and (outcome != "failure" or severity not in list(SEVERITY_WEIGHT)):
        raise EvoKGError(f"--severity 는 실패 노트에만 {list(SEVERITY_WEIGHT)} 중 하나로 씁니다")
    note: Note = {
        "type": "agent-experience", "outcome": outcome, "task_type": task_type, "skill": skill, "title": title,
        "created": _utc(created), "reward_source": reward_source.strip(), "evidence": evidence.strip(),
        "supersedes": list(supersedes), "body": body, "severity": severity,
        "tags": ["type/agent-experience", f"outcome/{outcome}", f"task/{task_type}", f"skill/{skill}"],
    }
    _check_provenance(note)
    notes = load_notes(store)
    _check_links(note, {old["id"]: old for old in notes}, tasks)
    same = _norm(f"{title}\n{body}")
    for old in eligible(notes):
        if (old["outcome"], old["task_type"]) != (outcome, task_type):
            continue
        if _norm(f"{old['title']}\n{old['body']}") == same and old["id"] not in supersedes:  # repeating a note we supersede is fine
            raise EvoKGError(f"같은 노트가 이미 있습니다: {old['id']}")
        if outcome == "principle" and old["skill"] == skill and old["id"] not in supersedes:
            raise EvoKGError(f"'{skill}' 에는 살아 있는 원칙이 있습니다. 내용을 합쳐 --supersedes {old['id']} 로 대체하세요")
    note_id = _note_id(note)
    if mutates:
        document = Path(mutates).expanduser().resolve()
        try:
            changed_document = document.read_bytes()
        except OSError as exc:
            raise EvoKGError(f"--mutates 문서를 읽을 수 없습니다: {document}") from exc
        note["mutates_sha256"] = hashlib.sha256(changed_document).hexdigest()
        note["mutates_path"] = str(document)
    target = store / "experience" / f"{note_id}.md"
    target.parent.mkdir(exist_ok=True)
    if target.exists():
        hint = " (대체하려는 노트와 created 까지 같습니다. --created 를 다르게 주세요)" if note_id in supersedes else ""
        raise EvoKGError(f"같은 노트가 이미 있습니다: {note_id}{hint}")
    scratch = target.with_name(f".{note_id}.tmp")  # dotfile: Obsidian ignores it; readers never see a partial note
    scratch.write_text(_render(note), encoding="utf-8")
    try:  # only a note whose every field reads back unchanged may enter the store
        read = _parse(scratch, note_id)
        changed = [field for field in (*_FIELDS, "body") if read.get(field) != note.get(field)]
        if changed:
            raise EvoKGError(f"다시 읽으면 달라지는 속성 {changed}")
    except EvoKGError as exc:
        scratch.unlink()
        raise EvoKGError(f"이 노트는 쓴 그대로 다시 읽히지 않아 기록하지 않았습니다: {exc}") from exc
    if mutates:  # after every refusal above: a copy without its note would pose as an earlier version
        try:
            snapshot(store, document, changed_document)
        except EvoKGError:
            scratch.unlink()
            raise
    os.replace(scratch, target)
    return target


def _tokens(text: str) -> set:
    return set(re.findall(r"\w{2,}", text.lower()))


def bundle(store: Path, task_type: str, query: str = "") -> Dict[str, List[Note]]:
    """Task-filtered memories for one prompt: the newest live principle of each skill, then K=3
    success/failure notes (success first)."""
    tasks = load_registry(store)["task_types"]
    if task_type not in tasks:
        raise EvoKGError(f"등록되지 않은 과제 유형 '{task_type}'")
    pool = [note for note in eligible(load_notes(store)) if note["task_type"] == task_type]
    words = _tokens(query)
    principle = {note["skill"]: note for note in pool if note["outcome"] == "principle"}  # oldest first: newest wins

    def ranked(outcome: str) -> List[Note]:
        # ponytail: lexical overlap within one task type; move to embeddings once a type holds hundreds of notes
        mine = [note for note in pool if note["outcome"] == outcome]
        return sorted(mine, key=lambda n: (len(words & _tokens(f"{n['title']} {n['body']}")), n["created"]),
                      reverse=True)

    success, failure = ranked("success"), ranked("failure")
    take_success = min(2 if len(query) < LONG_CONTEXT_CHARS else 1, len(success))
    take_failure = min(K - take_success, len(failure))
    take_success = min(K - take_failure, len(success))  # an empty channel yields its slots to the other
    return {"principle": [principle[skill] for skill in tasks[task_type]["skills"] if skill in principle],
            "success": success[:take_success], "failure": failure[:take_failure]}


def format_bundle(task_type: str, picked: Dict[str, List[Note]]) -> str:
    """Markdown block to put in front of a task."""
    if not any(picked.values()):
        return f"(evokg: '{task_type}' 과제 유형의 기록이 없습니다)"
    parts = [
        f"## 과거 경험 (evokg · {task_type})",
        "같은 과제 유형에서 검증을 거쳐 기록된 경험이다. 이번 과제의 요구와 충돌하면 과제의 요구가 우선한다.",
    ]
    for outcome in ("principle", "success", "failure"):
        if picked[outcome]:
            parts.append(f"### {_LABELS[outcome]}")
        for note in picked[outcome]:
            evidence = str(note["evidence"])
            if len(evidence) > EVIDENCE_SHOWN:
                evidence = evidence[:EVIDENCE_SHOWN] + "…"
            parts.append(f"#### {note['title']}\n`{note['id']}` · 채점: {note['reward_source']} · 근거: {evidence}"
                         f"\n\n{note['body']}")
    return "\n\n".join(parts)


def mastery(outcomes: Iterable[float]) -> float:
    """Asymmetric EMA over outcomes in [0, 1], oldest first: rises fast on success, decays slowly."""
    level = 0.0
    for observed in outcomes:
        if observed >= level:
            level = ALPHA * observed + (1 - ALPHA) * level
        else:
            level -= GAMMA * (level - observed)
    return level


def _runs(notes: Sequence[Note], skill: str) -> List[Note]:
    return [n for n in notes if n["skill"] == skill and n["outcome"] in ("success", "failure")]


def skill_state(registry: Dict[str, Any], notes: Sequence[Note]) -> Dict[str, Dict[str, Any]]:
    """Per skill: mastery, success/failure counts, and whether it is on the learnable frontier.

    One UTC day is one measurement: that day's success rate is the ratchet's input, so a pass
    recorded next to the errors it took to get there does not read as a clean success. A failure
    counts SEVERITY_WEIGHT[severity] (absent = major); a day with no weight at all is skipped.
    """
    state: Dict[str, Dict[str, Any]] = {}
    for name in registry["skills"]:
        days: Dict[str, List[float]] = {}  # day -> [successes, summed failure weight]
        runs = _runs(notes, name)
        for note in runs:
            day = days.setdefault(note["created"][:10], [0.0, 0.0])
            if note["outcome"] == "success":
                day[0] += 1
            else:
                day[1] += SEVERITY_WEIGHT[note.get("severity", "major")]
        wins = sum(1 for note in runs if note["outcome"] == "success")
        state[name] = {"mastery": mastery(won / (won + lost) for _, (won, lost) in sorted(days.items()) if won + lost),
                       "success": wins, "failure": len(runs) - wins}
    for name, skill in registry["skills"].items():
        ready = all(state[p]["mastery"] >= THETA for p in skill.get("prerequisites", []))
        state[name]["frontier"] = ready and state[name]["mastery"] < THETA
    return state


def evolve_targets(registry: Dict[str, Any], notes: Sequence[Note]) -> List[Dict[str, Any]]:
    """Task types with failures no principle has consolidated yet, most urgent first.

    Score = open failures + LAMBDA * (principles written since this type was last consolidated).
    Unlike the paper's cumulative failure count, consolidated failures stop counting, so an old
    backlog cannot pin one type at the top of a store that lives for years.
    """
    live = eligible(notes)
    principles = [note for note in live if note["outcome"] == "principle"]
    failures = [note for note in live if note["outcome"] == "failure"]
    rows = []
    for task_type in registry["task_types"]:
        turns = [turn for turn, note in enumerate(principles, 1) if note["task_type"] == task_type]
        last = turns[-1] if turns else 0
        since = principles[last - 1]["created"] if last else ""
        still_open = sum(1 for note in failures if note["task_type"] == task_type and note["created"] > since)
        if still_open:
            rows.append({"task_type": task_type, "open_failures": still_open, "last_turn": last,
                         "score": still_open + LAMBDA * (len(principles) + 1 - last)})
    return sorted(rows, key=lambda row: row["score"], reverse=True)


def mutation_report(notes: Sequence[Note]) -> List[Dict[str, Any]]:
    """For each skill whose document a principle note changed: success rate before/after, drift, regression."""
    latest = {note["skill"]: note for note in notes if note.get("mutates_path")}  # notes are oldest first
    recorded = {note["mutates_path"]: note.get("mutates_sha256") for note in notes if note.get("mutates_path")}
    rows = []
    for skill, change in latest.items():
        runs = [(note["created"], note["outcome"] == "success") for note in _runs(notes, skill)]
        before = [won for when, won in runs if when <= change["created"]][-10:]
        after = [won for when, won in runs if when > change["created"]]
        document = Path(str(change["mutates_path"]))
        try:
            digest = hashlib.sha256(document.read_bytes()).hexdigest()
        except OSError:
            digest = None
        rows.append({
            "skill": skill, "note": change["id"], "path": str(document), "sha256": change.get("mutates_sha256"),
            "before": before, "after": after,
            "drifted": digest not in (None, recorded[change["mutates_path"]]), "missing": digest is None,
            "regressed": min(len(before), len(after)) >= MIN_SAMPLES
            and sum(after) / len(after) < sum(before) / len(before) - DELTA,
        })
    return rows


def format_status(store: Path) -> str:
    """Human- and agent-readable summary of the store's derived state."""
    registry, notes = load_registry(store), load_notes(store)
    live = eligible(notes)
    counts = {outcome: sum(1 for note in live if note["outcome"] == outcome) for outcome in OUTCOMES}
    covered = {note["task_type"] for note in live} & set(registry["task_types"])
    lines = [
        f"evokg {store}",
        f"노트 {len(notes)}개 (유효 {len(live)} · 대체됨 {len(notes) - len(live)}) — "
        + " · ".join(f"{_LABELS[o]} {counts[o]}" for o in OUTCOMES),
        f"과제 유형 커버리지 {len(covered)}/{len(registry['task_types'])}",
        "",
        f"진화 대상 (미해결 실패가 있는 과제 유형, 상위 {TOP_M}개에 ★)",
    ]
    targets = evolve_targets(registry, notes)
    for rank, row in enumerate(targets):
        lines.append(f"  {'★' if rank < TOP_M else ' '} {row['task_type']}: 미해결 실패 {row['open_failures']}, "
                     f"점수 {row['score']:.1f}")
    if not targets:
        lines.append("  (없음)")
    crowded: Dict[tuple, int] = {}
    for note in live:
        if note["outcome"] == "principle":
            crowded[note["task_type"], note["skill"]] = crowded.get((note["task_type"], note["skill"]), 0) + 1
    for (task_type, skill), count in crowded.items():
        if count > 1:
            lines.append(f"  ⚠ {task_type}/{skill}: 살아 있는 원칙 {count}개. 번들에는 최신 1개만 들어가니 --supersedes 로 합칠 것")
    lines += ["", f"스킬 숙련도 (숙달 기준 {THETA}; 표본이 적으면 건수를 먼저 볼 것)"]
    for name, row in skill_state(registry, live).items():
        mark = "숙달" if row["mastery"] >= THETA else ("프런티어" if row["frontier"] else "선수 미충족")
        graded = [f"{level} {sum(1 for n in _runs(live, name) if n.get('severity') == level)}" for level in ("minor", "nit")]
        graded = [text for text in graded if not text.endswith(" 0")]
        lost = f"{row['failure']} ({' · '.join(graded)})" if graded else row["failure"]
        lines.append(f"  {name}: {row['mastery']:.2f} [{mark}] 성공 {row['success']} · 실패 {lost}")
    changes = mutation_report(live)
    if changes:
        lines += ["", "스킬 문서 변경 이후"]
    for row in changes:
        try:
            back = earlier_copy(store, Path(row["path"]), row["sha256"]) if row["regressed"] else None
            undo = f"회귀: 되돌릴지 검토 (이전 사본 {back})" if back else "회귀: 되돌릴지 검토 (이전 사본 없음)"
        except EvoKGError as exc:
            undo = f"회귀: 되돌릴지 검토 (사본 확인 불가: {exc})"
        flags = [text for flag, text in ((row["regressed"], undo), (row["drifted"], "기록 없는 변경"),
                                         (row["missing"], "문서 없음")) if flag]
        lines.append(f"  {row['skill']} ({row['note']}): 변경 전 {sum(row['before'])}/{len(row['before'])} → "
                     f"변경 후 {sum(row['after'])}/{len(row['after'])}" + (f" ⚠ {', '.join(flags)}" if flags else ""))
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point; returns the process exit code."""
    parser = argparse.ArgumentParser(prog="evokg", description="Append-only experience memory for agent work.")
    parser.add_argument("--store", default=os.environ.get("EVOKG_HOME"), help="store directory (default: $EVOKG_HOME)")
    commands = parser.add_subparsers(dest="command", required=True)
    rec = commands.add_parser("record", help="append one success, failure or principle note")
    rec.add_argument("--outcome", required=True, choices=OUTCOMES)
    for flag in ("--task-type", "--skill", "--title", "--reward-source", "--evidence"):
        rec.add_argument(flag, required=True)
    rec.add_argument("--body", required=True, help="note text, or - to read stdin")
    rec.add_argument("--supersedes", action="append", default=[], help="id of a note this one replaces (repeatable)")
    rec.add_argument("--mutates", help="skill document this principle changed; its sha256 and a copy are kept")
    rec.add_argument("--created", help="ISO-8601 time of the event (default: now)")
    rec.add_argument("--severity", choices=list(SEVERITY_WEIGHT), help="failure notes only; absent reads as major")
    pick = commands.add_parser("bundle", help="print the memories to put in front of a task")
    pick.add_argument("--task-type", required=True)
    pick.add_argument("--query", default="", help="task description used for ranking and the 2+1 / 1+2 split")
    commands.add_parser("status", help="mastery, frontier, consolidation targets, skill-change regressions")
    keep = commands.add_parser("snapshot", help="keep a copy of a skill document; run it before editing the document")
    keep.add_argument("document")
    args = parser.parse_args(argv)
    if not args.store:
        parser.error("--store 또는 EVOKG_HOME 이 필요합니다")
    store = Path(args.store).expanduser()
    try:
        if args.command == "record":
            try:
                body = sys.stdin.read() if args.body == "-" else args.body
            except UnicodeError as exc:
                raise EvoKGError("표준 입력이 UTF-8 이 아닙니다. 입력의 인코딩을 확인하세요") from exc
            print(record(
                store, outcome=args.outcome, task_type=args.task_type, skill=args.skill, title=args.title, body=body,
                reward_source=args.reward_source, evidence=args.evidence, supersedes=args.supersedes,
                mutates=args.mutates, created=args.created, severity=args.severity,
            ))
        elif args.command == "bundle":
            print(format_bundle(args.task_type, bundle(store, args.task_type, args.query)))
        elif args.command == "snapshot":
            print(snapshot(store, Path(args.document).expanduser().resolve()))
        else:
            print(format_status(store))
    except EvoKGError as exc:
        print(f"evokg: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
