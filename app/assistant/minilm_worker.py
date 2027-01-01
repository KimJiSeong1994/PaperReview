"""Isolated CPU inference for one benchmark or one private project. No application or provider imports."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import re
import sys


def _checked_snapshot(path: str, revision: str) -> Path:
    folder = Path(path).resolve(strict=True)
    root = folder.parent.parent
    if (not re.fullmatch("[0-9a-f]{40}", revision) or folder.name != revision
            or folder.parent.name != "snapshots" or root.name not in {
                "models--cross-encoder--ms-marco-MiniLM-L-6-v2", "models--intfloat--multilingual-e5-small",
            }):
        raise ValueError
    for name in ("config.json", "tokenizer.json", "tokenizer_config.json", "model.safetensors"):
        asset = (folder / name).resolve(strict=True)
        if not asset.is_relative_to(root) or not asset.is_file():
            raise ValueError
    return folder


def _choose(model, batch):
    query, texts = batch
    if (not isinstance(query, str) or not 1 <= len(query) <= 300
            or not isinstance(texts, list) or not 1 <= len(texts) <= 100
            or not all(isinstance(t, str) and 1 <= len(t) <= 2000 for t in texts)):
        raise ValueError
    scores = model.predict([(query, t) for t in texts], batch_size=16, show_progress_bar=False)
    if len(scores) != len(texts) or not all(math.isfinite(float(v)) for v in scores):
        raise ValueError
    return max(range(len(scores)), key=scores.__getitem__)


class _Multilingual:
    """Index once in input order and score all passages with a single query vector."""
    def __init__(self, folder):
        from transformers import AutoModel, AutoTokenizer

        self.tokenizer = AutoTokenizer.from_pretrained(str(folder), local_files_only=True, trust_remote_code=False)
        self.model = AutoModel.from_pretrained(str(folder), local_files_only=True, trust_remote_code=False,
                                               use_safetensors=True).eval()
        self.matrix = None

    def _encode(self, texts):
        import torch

        tokens = self.tokenizer(texts, max_length=512, padding=True, truncation=True, return_tensors="pt")
        with torch.inference_mode():
            hidden = self.model(**tokens).last_hidden_state
            mask = tokens["attention_mask"].unsqueeze(-1)
            mean = (hidden * mask).sum(1) / mask.sum(1)
            return torch.nn.functional.normalize(mean, p=2, dim=1)

    def index(self, texts):
        import torch

        if (not isinstance(texts, list) or not 2 <= len(texts) <= 100
                or not all(isinstance(t, str) and 1 <= len(t) <= 2000 for t in texts)):
            raise ValueError
        self.matrix = None  # Replacing the candidate set invalidates its entire old index.
        batches = [self._encode(["passage: " + t for t in texts[start:start+8]])
                   for start in range(0, len(texts), 8)]
        self.matrix = torch.cat(batches, dim=0)
        return len(self.matrix)

    def score_all(self, query):
        if self.matrix is None or not isinstance(query, str) or not 1 <= len(query) <= 300:
            raise ValueError
        vector = self._encode(["query: " + query])[0]
        scores = (self.matrix @ vector).tolist()
        if not all(math.isfinite(x) for x in scores):
            raise ValueError
        return scores


def main():
    # Reserve a private descriptor for JSON. Libraries cannot corrupt the protocol with stdout logs.
    with os.fdopen(os.dup(1), "wb", buffering=0) as replies:
        os.dup2(2, 1)
        folder = _checked_snapshot(*sys.argv[1:])
        import torch
        torch.set_num_threads(1)
        torch.set_num_interop_threads(1)
        if folder.parent.parent.name == "models--intfloat--multilingual-e5-small":
            model = _Multilingual(folder)
        else:
            from sentence_transformers import CrossEncoder
            model = CrossEncoder(
                str(folder), device="cpu", local_files_only=True, trust_remote_code=False, max_length=512,
            )
        replies.write(json.dumps(folder.name).encode() + b"\n")
        for line in sys.stdin.buffer:
            batch = json.loads(line)
            if type(batch) is not list or len(batch) != 2:
                raise ValueError
            if batch[0] is None:
                answer = model.index(batch[1])
            elif batch[1] is None:
                answer = model.score_all(batch[0])
            else:
                answer = _choose(model, batch)
            del batch, line  # Do not keep the last query or passages between requests.
            replies.write(json.dumps(answer).encode() + b"\n")
            del answer


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Neither inputs nor provider and library errors belong in the parent process's log.
        sys.exit(1)
