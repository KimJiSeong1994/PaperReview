"""Isolated CPU inference for a single benchmark. No application or provider imports."""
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
            or folder.parent.name != "snapshots" or root.name != "models--cross-encoder--ms-marco-MiniLM-L-6-v2"):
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


def main():
    # Reserve a private descriptor for JSON. Libraries cannot corrupt the protocol with stdout logs.
    with os.fdopen(os.dup(1), "wb", buffering=0) as replies:
        os.dup2(2, 1)
        folder = _checked_snapshot(*sys.argv[1:])
        import torch
        from sentence_transformers import CrossEncoder

        torch.set_num_threads(1)
        torch.set_num_interop_threads(1)
        model = CrossEncoder(
            str(folder), device="cpu", local_files_only=True, trust_remote_code=False, max_length=512,
        )
        replies.write(json.dumps(folder.name).encode() + b"\n")
        for line in sys.stdin.buffer:
            replies.write(json.dumps(_choose(model, json.loads(line))).encode() + b"\n")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Neither inputs nor provider and library errors belong in the parent process's log.
        sys.exit(1)
