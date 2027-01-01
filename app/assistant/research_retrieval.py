"""Paired top-1 retrieval on a bounded corpus. Only the scorer sees expected document IDs."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import sys
import time
import unicodedata
from collections.abc import Callable

from .research_replay import MAX_FILE_BYTES, _SCALE, _records, _scaled, normalize_query_id

_MINILM = "cross-encoder/ms-marco-MiniLM-L-6-v2"
_E5 = "intfloat/multilingual-e5-small"
_WORKER = Path(__file__).resolve().with_name("minilm_worker.py")
_WORKER_ENV = {
    "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1",
    "TOKENIZERS_PARALLELISM": "false", "CUDA_VISIBLE_DEVICES": "", "OMP_NUM_THREADS": "1",
    "MKL_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", "VECLIB_MAXIMUM_THREADS": "1",
    "NUMEXPR_NUM_THREADS": "1", "LANG": "C.UTF-8",
}
_COLUMNS = {"doc_id": 128, "text": 2000, "query_id": 128, "query": 300, "expected_id": 128}


def _normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _tokens(text: str) -> list[str]:
    return re.findall(r"[^\W_]+", _normalize(text))


def _probability(raw: str) -> int:
    score = _scaled(raw, "분류 점수와 임계값")
    if score > _SCALE:
        raise ValueError("분류 점수와 임계값은 0~1 사이여야 합니다.")
    return score


def _rows(text: str, fields: tuple[str, ...]):
    try:
        if not isinstance(text, str) or len(text) > MAX_FILE_BYTES or len(text.encode()) > MAX_FILE_BYTES:
            raise ValueError("각 파일은 1 MiB 이내여야 합니다.")
    except UnicodeEncodeError:
        raise ValueError("파일은 UTF-8 형식이어야 합니다.") from None

    seen, labels = set(), set()
    for n, row in enumerate(_records(text), 1):
        if n > 100:
            raise ValueError("각 파일은 100행까지 지원합니다.")
        if row.keys() != set(fields):
            raise ValueError("파일의 필수 열을 확인하세요. " + ", ".join(fields))
        for key, raw in row.items():
            if key == "route_score":
                _probability(raw)
                row[key] = str(raw)
                continue
            if (type(raw) is not str or not raw.strip() or len(raw) > _COLUMNS[key]
                    or not raw.translate({9: 32, 10: 32, 13: 32}).isprintable()
                    or (key.endswith("_id") and not raw.isprintable())):
                raise ValueError(f"{n}번째 행의 {key} 값과 길이를 확인하세요.")
            row[key] = normalize_query_id(raw) if key.endswith("_id") else raw.strip()
        key, value = row[fields[0]], row[fields[1]]
        label = _normalize(value)
        if fields[0] == "query_id":
            label = label.rstrip(" ?!.。…")
        if not _tokens(value):
            raise ValueError(f"{n}번째 행에 검색 가능한 단어가 없습니다.")
        if key in seen or label in labels:
            raise ValueError("한 파일에서 ID와 본문 또는 질문은 각각 고유해야 합니다.")
        seen.add(key)
        labels.add(label)
        yield tuple(row[k] for k in fields)
    if len(seen) < 2:
        raise ValueError("문서와 질문 파일은 각각 두 행 이상 필요합니다.")


def prepare_inputs(corpus: str, queries: str) -> tuple[list[tuple[str, str]], list[tuple[str, str, str, str]]]:
    docs = list(_rows(corpus, ("doc_id", "text")))
    questions = list(_rows(queries, ("query_id", "query", "expected_id", "route_score")))
    ids = {key for key, _ in docs}
    if any(expected not in ids for _, _, expected, _ in questions):
        raise ValueError("정답 문서 ID가 문서 파일에 없습니다.")
    return docs, questions


def _snapshot(name: str = _MINILM) -> Path | None:
    """Resolve a server-chosen safetensors snapshot locally. Never resolve a URL or fetch."""
    try:
        from huggingface_hub import try_to_load_from_cache

        weights = try_to_load_from_cache(name, "model.safetensors")
        if isinstance(weights, str):
            folder = Path(weights).parent
            if (re.fullmatch("[a-f0-9]{40}", folder.name)
                    and all((folder / f).is_file() for f in (
                        "model.safetensors", "config.json", "tokenizer_config.json", "tokenizer.json",
                    ))):
                return folder
    except (ImportError, OSError, ValueError):
        pass
    return None


def minilm_available() -> bool:
    return _snapshot() is not None


def e5_available() -> bool:
    return _snapshot(_E5) is not None


def model_version(mode: str) -> str:
    if mode == "tfidf":
        return "tfidf-char-wb-2-4-v1"
    if mode == "embedding":
        from src.utils.model_defaults import DEFAULT_EMBEDDING_MODEL

        return DEFAULT_EMBEDDING_MODEL
    if mode == "e5":
        folder = _snapshot(_E5)
        if folder is None:
            raise ValueError("다국어 E5 모델이 서버에 준비되어 있지 않습니다.")
        return _E5 + "@" + folder.name
    if mode != "minilm":
        raise ValueError("지원하는 검색 모델을 선택하세요.")
    folder = _snapshot()
    if folder is None:
        raise ValueError("MiniLM 모델이 서버에 준비되어 있지 않습니다.")
    return _MINILM + "@" + folder.name


class _LocalReranker:
    """One fixed local subprocess per benchmark. Never hold server state inside native inference."""

    def __init__(self, version: str, deadline: float | None):
        name = version.split("@", 1)[0]
        folder = _snapshot(_E5) if name == _E5 else _snapshot()
        if not folder or version != name + "@" + folder.name:
            raise ValueError("로컬 모델 판본을 다시 확인하세요.")
        self.deadline = deadline
        self.process = None
        try:
            if deadline is not None and deadline <= time.time():
                raise TimeoutError
            proc = subprocess.Popen(
                [sys.executable, "-I", "-u", str(_WORKER), str(folder), folder.name],
                env=_WORKER_ENV.copy(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, bufsize=0, close_fds=True,
            )
            self.process = proc
            os.set_blocking(proc.stdin.fileno(), False)
            os.set_blocking(proc.stdout.fileno(), False)
            if self._exchange(b"", 60) != folder.name:
                raise ValueError
        except Exception:
            self.close()
            raise RuntimeError("로컬 모델을 불러올 수 없습니다.") from None

    def _exchange(self, data: bytes, timeout: int):
        # Both directions have deadlines, including payloads larger than the pipe buffer.
        proc = self.process
        if proc is None:
            raise RuntimeError
        end = time.monotonic() + timeout
        if self.deadline is not None:
            end = min(end, time.monotonic() + self.deadline - time.time())
        src, dst = proc.stdout.fileno(), proc.stdin.fileno()
        with selectors.DefaultSelector() as sel:
            def ready():
                remaining = end - time.monotonic()
                if remaining <= 0 or not sel.select(remaining):
                    raise TimeoutError

            if data:
                sel.register(dst, selectors.EVENT_WRITE)
                view = memoryview(data)
                while view:
                    ready()
                    view = view[os.write(dst, view):]
                sel.unregister(dst)
            sel.register(src, selectors.EVENT_READ)
            response = b""
            while not response.endswith(b"\n"):
                ready()
                chunk = os.read(src, 256)
                if not chunk or len(response) + len(chunk) > 256:
                    raise ValueError
                response += chunk
        return json.loads(response)

    def index(self, texts):
        try:
            payload = json.dumps([None, texts], ensure_ascii=False).encode() + b"\n"
            if self._exchange(payload, 60) != len(texts):
                raise ValueError
        except Exception:
            self.close()
            raise RuntimeError("다국어 문서 색인을 준비하지 못했습니다.") from None

    def predict(self, query, texts):
        try:
            data = json.dumps([query, texts], ensure_ascii=False).encode() + b"\n"
            winner = self._exchange(data, 30)
            if type(winner) is not int or not 0 <= winner < len(texts):
                raise ValueError
            return winner
        except Exception:
            self.close()
            raise RuntimeError("로컬 모델 평가 결과를 확인할 수 없습니다.") from None

    def close(self):
        proc, self.process = self.process, None
        if proc is not None:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            proc.stdin.close()
            proc.stdout.close()


class RetrievalEngine:
    """BM25+ with positive IDF, then optional top-k reranking. Ties retain lexical order."""

    def __init__(self, docs: list[tuple[str, str]], *, mode: str, top_k: int, threshold: str,
                 rerank: Callable[[str, list[str]], int] | None = None, deadline: float | None = None):
        from rank_bm25 import BM25Plus

        if type(top_k) is not int or not 1 <= top_k <= 100 or not 2 <= len(docs) <= 100:
            raise ValueError("검색 후보 수와 문서 수를 확인하세요.")
        if mode == "embedding" and not callable(rerank):
            raise ValueError("임베딩 평가기를 확인하세요.")
        self.model_version = model_version(mode)
        self._mode = mode
        self._threshold = _probability(threshold)
        self._top_k = min(top_k, len(docs))
        self._rerank = rerank
        # Stable on reordered files. A two-document corpus gives zero IDF to
        # unique words in unmodified BM25Okapi. BM25Plus with delta=0 retains
        # positive IDF for those words and an exact zero for absent words.
        self._ids, self._texts = zip(*sorted(docs), strict=True)
        self._bm25 = BM25Plus([_tokens(t) for t in self._texts], delta=0)
        self.lexical_ids = ()
        self.shortlist_ids = ()
        self.reranked = False
        if mode != "embedding":
            from sklearn.feature_extraction.text import TfidfVectorizer

            self._vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), lowercase=False)
            self._vectors = self._vectorizer.fit_transform([_normalize(t) for t in self._texts])
        if mode in ("minilm", "e5"):
            self._model = _LocalReranker(self.model_version, deadline)
            if mode == "e5":
                self._model.index(self._texts)

    def close(self):
        if self._mode in ("minilm", "e5"):
            self._model.close()

    def _search(self, query: str) -> tuple[str | None, list[int]]:
        scores = self._bm25.get_scores(_tokens(query))
        ranked = sorted(range(len(scores)), key=scores.__getitem__, reverse=True)[:self._top_k]
        best = self._ids[ranked[0]] if scores[ranked[0]] > 0 else None
        return best, [i for i in ranked if scores[i] > 0]

    def baseline(self, query_text: str) -> str | None:
        return self._search(query_text)[0]

    def candidate(self, query_text: str, route_score: str) -> str | None:
        lexical, ranked = self._search(query_text)
        self.lexical_ids = tuple(self._ids[i] for i in ranked)
        self.shortlist_ids = (lexical,) if lexical is not None else ()
        self.reranked = False
        if _probability(route_score) < self._threshold:
            return lexical
        # Local candidates come from two positive-signal lists. Never fill an empty
        # shortlist with the first document IDs. Remote transfer remains lexical only.
        if self._mode != "embedding":
            query = self._vectorizer.transform([_normalize(query_text)])
            scores = (self._vectors @ query.T).toarray().ravel()
            char = sorted((i for i, score in enumerate(scores) if score > 0),
                          key=scores.__getitem__, reverse=True)[:self._top_k]
            fusion = {}
            for indices in (ranked, char):
                for pos, i in enumerate(indices, 1):
                    fusion[i] = fusion.get(i, 0.0) + 1 / (self._top_k + pos)
            ranked = sorted(fusion, key=fusion.__getitem__, reverse=True)[:self._top_k]
        if not ranked:
            return lexical
        self.reranked = True
        self.shortlist_ids = tuple(self._ids[i] for i in ranked)
        if self._mode == "tfidf":
            winner = max(ranked, key=scores.__getitem__)
            return self._ids[winner] if scores[winner] > 0 else lexical
        texts = [self._texts[i] for i in ranked]
        if self._mode == "embedding":
            winner = self._rerank(query_text, texts)
            if type(winner) is not int or not 0 <= winner < len(ranked):
                raise ValueError("임베딩 검색 결과가 유효하지 않습니다.")
        else:
            winner = self._model.predict(query_text, texts)
        return self._ids[ranked[winner]]
