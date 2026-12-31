"""Conversation-local references. Persist turn pointers, never a second copy of user text."""

from collections.abc import Callable
from dataclasses import dataclass, replace
import re
from typing import Any


def _indices(values: Any, valid: set[int]) -> tuple[int, ...]:
    if not isinstance(values, (list, tuple)):
        return ()
    return tuple(dict.fromkeys(n for n in values if type(n) is int and n in valid))


@dataclass(frozen=True)
class MixedComparison:
    """An explicit saved source plus ranks. Reopen the original user turn to recheck ownership."""

    request_seq: int
    kind: str
    source_id: str
    ranks: tuple[int, ...]


@dataclass(frozen=True)
class Discussion:
    search_seq: int = 0
    focus: tuple[int, ...] = ()
    comparison: tuple[int, ...] = ()
    constraints: tuple[int, ...] = ()
    pending: str = ""
    application: bool = False
    request_seq: int = 0
    retired: tuple[int, ...] = ()
    mixed: MixedComparison | None = None

    @classmethod
    def restore(cls, history: list[dict], paper_numbers: Callable[[str], list[int]]) -> "Discussion":
        """Replay only the current result set. A repeated query has a new sequence."""
        state = cls()
        ranks: set[int] = set()
        users: set[int] = set()
        sources: dict[int, dict] = {}
        question = {}
        for turn in history:
            if turn.get("status", "done") != "done":
                continue
            seq = turn.get("seq", 0)
            if turn.get("role") == "user":
                question = turn
                users.add(seq)
                for block in turn.get("blocks") or []:
                    if block.get("type") == "research_ref" and block.get("paper_indices"):
                        sources[seq] = block
                continue
            if turn.get("role") != "assistant":
                continue
            blocks = {b.get("type"): b for b in turn.get("blocks") or []}
            saved = turn.get("answer_context") or {}
            if "search_results" in blocks:
                ranks = set(range(1, len(blocks["search_results"]["papers"]) + 1))
                # Ranks always reset. Only user statements explicitly carried
                # over by the new search may cross this boundary.
                constraints = _indices(saved.get("constraints"), users)[-4:]
                state = cls(search_seq=seq, constraints=constraints)
                users = {question.get("seq"), *constraints} & users
                continue
            if {"bookmark_refs", "review_ref", "document_ref"} & blocks.keys():
                # A source-only turn retires every earlier pair. Mixed replies point back to
                # the original, explicit user selection even after repeated follow-ups.
                anchor = saved.get("mixed_request_seq", question.get("seq"))
                ref = sources.get(anchor) if type(anchor) is int else None
                mixed = None
                if ref and state.search_seq and ref.get("search_seq") == state.search_seq:
                    selected = _indices(ref["paper_indices"], ranks)
                    source_id = ref.get("id")
                    if (selected and len(selected) == len(ref["paper_indices"]) and isinstance(source_id, str)
                            and ref.get("kind") in ("bookmark", "review", "document")):
                        mixed = MixedComparison(anchor, ref["kind"], source_id, selected)
                if mixed:
                    constraints = _indices(saved.get("constraints", state.constraints), users)[-4:]
                    retired = (set(state.retired) | set(state.constraints)) - set(constraints)
                    state = cls(search_seq=state.search_seq, mixed=mixed, constraints=constraints,
                                retired=tuple(sorted(retired)[-8:]))
                else:
                    state = cls(search_seq=state.search_seq)
                continue
            if turn.get("intent") == "search":
                state = cls(search_seq=state.search_seq)
                continue
            if saved and saved.get("search_seq") == state.search_seq:
                request = saved.get("request_seq")
                constraints = _indices(saved.get("constraints"), users)[-4:]
                retired = (set(state.retired) | set(state.constraints)) - set(constraints)
                state = cls(
                    search_seq=state.search_seq,
                    focus=_indices(saved.get("focus"), ranks),
                    comparison=_indices(saved.get("comparison"), ranks),
                    constraints=constraints,
                    retired=tuple(sorted(retired)[-8:]),
                    pending=saved.get("pending") if saved.get("pending") in ("paper", "research") else "",
                    application=saved.get("application") is True,
                    request_seq=request if type(request) is int and request in users else 0,
                )
                continue
            # Unrelated acknowledgments preserve the subject, but cannot keep a
            # pending request alive and accidentally consume a subsequent number.
            state = replace(state, pending="", application=False, request_seq=0)
            # Old conversations have no state. Use what the user actually
            # requested, not the order of citations in the generated text.
            if turn.get("intent") == "answer" and ranks:
                named = paper_numbers(question.get("content", ""))
                selected = _indices(named, ranks)
                if selected and len(selected) == len(named):
                    state = replace(state, focus=selected,
                                    comparison=selected if len(selected) >= 2 else state.comparison)
            for kind in ("review_started", "paper_pdf", "pdf_highlights"):
                if kind in blocks:
                    rank = blocks[kind].get("paper_index")
                    state = replace(state, focus=(rank,)) if rank in ranks else cls(search_seq=state.search_seq)
                    break
        return state

    def recent(self, history: list[dict], replaced: tuple[int, ...] = ()) -> list[dict]:
        """Exclude prior search results and exchanges whose constraints were superseded."""
        excluded = set(self.retired + replaced)
        turns = []
        omit = False
        for turn in history[-8:]:
            if turn.get("seq", 0) < self.search_seq - 1 or turn.get("status", "done") != "done":
                continue
            if turn["role"] == "user":
                omit = turn.get("seq") in excluded
            if not omit:
                turns.append(turn)
        return turns

    def mixed_context(self, history: list[dict], anchor: int, constraints: tuple[int, ...]) -> str:
        """Keep active conditions, the comparison request and two follow-ups, never a retired condition."""
        excluded = set(self.retired) | (set(self.constraints) - set(constraints))
        questions = [t["seq"] for t in history if t.get("role") == "user" and t.get("seq", 0) >= anchor
                     and t["seq"] not in excluded and t.get("status", "done") == "done"]
        # A condition may be at the end of an edited project draft (up to 2,000 characters).
        selected = (*constraints, *questions[:1], *questions[1:][-2:])
        return user_excerpts(history, selected, max_chars=2_000)

    def source_question(self, history: list[dict], scope: str | None) -> int:
        """Recover the initiating user request, even outside the short dialogue window."""
        if scope not in ("focus", "comparison", "subset"):
            return 0
        target = self.comparison if scope == "comparison" else self.focus
        if not target:
            return 0
        for i in range(len(history) - 1, 0, -1):
            reply, question = history[i], history[i - 1]
            if reply.get("seq", 0) <= self.search_seq:
                break
            if reply.get("intent") != "answer" or question.get("role") != "user":
                continue
            saved = reply.get("answer_context") or {}
            if tuple(saved.get("focus", ())) == target and question.get("seq") not in self.retired:
                return question["seq"]
        return 0

    def describe(self) -> str:
        def numbers(refs):
            return ", ".join(map(str, refs)) or "없음"

        if self.mixed:
            source = {"bookmark": "저장 자료", "review": "딥리뷰", "document": "내 PDF"}[self.mixed.kind]
            return (
                f"현재 비교 대상: {source} 한 건 및 검색 논문 {numbers(self.mixed.ranks)}번. "
                "같은 대상을 이어서 비교하는 질문에는 scope=comparison을 사용하세요.\n"
                f"사용자가 제시한 조건의 대화 순번: {numbers(self.constraints)}"
            )
        return (
            f"현재 논의 대상: {numbers(self.focus)}\n비교 후보: {numbers(self.comparison)}\n"
            f"확인 대기: {self.pending or '없음'} · 연구 적용 요청: {self.application}\n"
            f"사용자가 제시한 조건의 대화 순번: {numbers(self.constraints)}"
        )

    def resolve(self, scope: str, indices: Any, count: int) -> tuple[int, ...] | None:
        """None means unresolvable. Only an explicit results scope means all papers."""
        if scope == "results":
            return ()
        if scope == "focus":
            return self.focus or None
        if scope == "comparison":
            return self.comparison if len(self.comparison) >= 2 else None
        if scope == "subset" and isinstance(indices, list) and 1 <= len(indices) <= 3:
            candidates = set(self.focus + self.comparison) or set(range(1, count + 1))
            chosen = _indices(indices, candidates)
            if len(chosen) == len(indices):
                return chosen
        return None

    def advance(self, route: dict, user_seq: int) -> dict:
        focus = tuple(route.get("answer_refs", self.focus))
        comparison = focus if len(focus) >= 2 else self.comparison
        if route.get("scope") == "results":
            comparison = ()
        pending = route.get("pending", "")
        request = self.request_seq if route.get("resuming") else user_seq
        return {
            "search_seq": self.search_seq,
            "focus": focus, "comparison": comparison,
            "constraints": tuple(route.get("constraint_turns", self.constraints))[-4:],
            "pending": pending, "application": bool(route.get("application")),
            "request_seq": request if pending else 0,
        }


def user_excerpts(history: list[dict], seqs: tuple[int, ...], max_chars: int = 400) -> str:
    """Select verbatim statements by their conversation-local sequence IDs."""
    selected = set(seqs)
    return "\n".join(
        f"#{t['seq']} {t['content'][:max_chars]}" for t in history
        if t.get("role") == "user" and t.get("seq") in selected and t.get("status", "done") == "done"
    )


def withdraws_all_conditions(message: str) -> bool:
    """An explicit reset can bypass routing when the comparison itself is unambiguous."""
    return bool(re.match(
        r"\s*(?:(?:앞선|앞|기존|이전)\s*(?:연구|실험)?\s*(?:조건|제약)(?:들)?(?:은|을|를)?\s*"
        r"(?:모두|전부|다)\s*(?:취소|철회)(?:하고|해줘|해주세요|합니다|할게요|[.,!]|$)"
        r"|(?:drop|ignore|remove) all (?:previous|prior) (?:constraints|conditions)\b)",
        message, re.I,
    ))


def constraint_turns(
    values: Any, history: list[dict], user_seq: int, state: Discussion,
    message: str, correction: Any, *, carry: bool,
) -> tuple[int, ...]:
    """Keep existing conditions unless the user replaces them or starts a new task."""
    eligible = {t["seq"] for t in state.recent(history) if t.get("role") == "user" and "seq" in t}
    selected = _indices(values, eligible | set(state.constraints) | {user_seq})
    if not carry:
        return selected[-4:]
    # Never clear conditions just because a model omitted an id or returned
    # invalid pointers. A replacement must be grounded in the new utterance.
    quoted = isinstance(correction, str) and len(correction.strip()) >= 3 and correction in message
    corrected = quoted or re.search(r"정정|취소|철회|대신|조건을?\s*바꿔|\b(?:instead|correction|ignore my previous)\b", message, re.I)
    if corrected and (user_seq in selected or values == []):
        return selected[-4:]
    return tuple(dict.fromkeys((*state.constraints, *selected)))[-4:]
