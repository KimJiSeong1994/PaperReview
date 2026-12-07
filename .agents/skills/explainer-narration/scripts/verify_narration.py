#!/usr/bin/env python3
"""Verify the final narration: noise bursts, clipping, scene loudness spread, transcript order.

Run from the repo root:
  HF_HUB_DISABLE_XET=1 uvx --python 3.12 --with numpy --with mlx-whisper python \
    .agents/skills/explainer-narration/scripts/verify_narration.py WORKDIR [--no-asr] [--accept KEY ...]
Writes WORKDIR/narration/verify.json. Exit 1 when a gate fails.
Gates: bursts == 0, clipping == 0, scene loudness spread <= 1.0 LU, every sentence ASR match >= 0.8
(or explicitly accepted with a reason, e.g. English terms transcribed in Latin letters).
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import subprocess
from pathlib import Path

import numpy as np

SR = 48000


def decode(path: Path) -> np.ndarray:
    return np.frombuffer(subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'f32le',
                                                  '-ac', '1', '-ar', str(SR), '-']), np.float32)


def bursts(x: np.ndarray) -> list[float]:
    """Short loud onsets right after near-silence that decay at once: the WAV-header symptom."""
    f = 240
    n = len(x) // f
    e = 20 * np.log10(np.sqrt((x[:n * f].reshape(n, f) ** 2).mean(1)) + 1e-9)
    hits = []
    for i in range(12, n - 14):
        if e[i - 10:i - 1].max() < -60 and e[i] > -40 and e[i + 4:i + 12].max() < -42:
            hits.append(round(i * f / SR, 3))
    return hits


def scene_loudness(path: Path, starts: list, duration: float) -> list[float]:
    out = []
    ends = starts[1:] + [duration]
    for a, b in zip(starts, ends):
        err = subprocess.run(['ffmpeg', '-hide_banner', '-ss', f'{a + 0.3:.3f}', '-t', f'{max(b - a - 0.9, 1.0):.3f}',
                              '-i', str(path), '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
                             capture_output=True, text=True).stderr
        out.append(float(json.loads(err[err.rindex('{'):err.rindex('}') + 1])['input_i']))
    return out


NUM_WORDS = [('백이십', '120'), ('사천구백오십', '4950'), ('천이백이십오', '1225'), ('육십', '60'), ('사십오', '45'),
             ('오십', '50'), ('삼십', '30'), ('이십사', '24'), ('십오', '15'), ('십이', '12'), ('천', '1000'), ('백', '100')]


def norm(s: str) -> str:
    s = s.lower().replace(',', '')
    for a, b in NUM_WORDS:
        s = s.replace(a, b)
    return re.sub(r'[^가-힣a-z0-9]', '', s)


def asr_match(path: Path, script: dict) -> dict:
    import mlx_whisper
    r = mlx_whisper.transcribe(str(path), path_or_hf_repo='mlx-community/whisper-large-v3-turbo-q4',
                               language='ko', condition_on_previous_text=False, verbose=None)
    full = norm(' '.join(s['text'] for s in r['segments']))
    pron = script.get('pronunciations', {})
    pos, out = 0, {}
    for sc in script['scenes']:
        for k, text in enumerate(sc['narration']):
            spoken = text
            for a, b in sorted(pron.items(), key=lambda x: -len(x[0])):
                spoken = spoken.replace(a, b)
            best = (0.0, pos)
            for ref in {norm(text), norm(spoken)}:
                n = len(ref)
                for i in range(pos, min(len(full) - n // 2, pos + 600)):
                    ratio = difflib.SequenceMatcher(None, ref, full[i:i + n]).ratio()
                    if ratio > best[0]:
                        best = (ratio, i)
            out[f"{sc['id']}_{k}"] = round(best[0], 3)
            pos = best[1] + len(norm(text)) // 2
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument('workdir')
    p.add_argument('--no-asr', action='store_true')
    p.add_argument('--accept', nargs='*', default=[], help='sentence keys accepted below 0.8 (record why)')
    a = p.parse_args()
    wd = Path(a.workdir)
    narration = wd / 'narration' / 'narration.m4a'
    timing = json.loads((wd / 'narration' / 'timing.json').read_text())
    script = json.loads((wd / 'script.json').read_text())

    x = decode(narration)
    report = {
        'bursts': bursts(x),
        'clipping_samples': int((np.abs(x) > 0.99).sum()),
        'scene_loudness_lufs': [round(v, 2) for v in scene_loudness(narration, timing['scene_starts'], timing['duration'])],
    }
    report['scene_loudness_spread_lu'] = round(max(report['scene_loudness_lufs']) - min(report['scene_loudness_lufs']), 2)
    if not a.no_asr:
        report['asr'] = asr_match(narration, script)
        report['asr_below_0_8'] = {k: v for k, v in report['asr'].items() if v < 0.8}
        report['asr_accepted'] = a.accept
    fails = []
    if report['bursts']:
        fails.append(f"bursts {report['bursts'][:5]}")
    if report['clipping_samples']:
        fails.append('clipping')
    if report['scene_loudness_spread_lu'] > 1.0:
        fails.append(f"loudness spread {report['scene_loudness_spread_lu']} LU")
    unexplained = [k for k in report.get('asr_below_0_8', {}) if k not in a.accept]
    if unexplained:
        fails.append(f'asr < 0.8: {unexplained}')
    report['pass'] = not fails
    report['failures'] = fails
    (wd / 'narration' / 'verify.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k: v for k, v in report.items() if k != 'asr'}, ensure_ascii=False))
    raise SystemExit(0 if report['pass'] else 1)


if __name__ == '__main__':
    main()
