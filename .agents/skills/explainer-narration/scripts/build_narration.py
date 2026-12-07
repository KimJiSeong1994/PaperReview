#!/usr/bin/env python3
"""Normalize per-sentence TTS lines, assemble scene timing, apply speed, encode narration.

Run from the repo root:
  uvx --python 3.12 --with numpy python .agents/skills/explainer-narration/scripts/build_narration.py WORKDIR
Inputs : WORKDIR/script.json, WORKDIR/narration/lines/<scene>_<i>.wav, manifest settings.speed
Outputs: WORKDIR/narration/narration.m4a, WORKDIR/narration/timing.json
Loudness is measured in MONO (-16 LUFS). The stereo output reads about +3 LU higher; that is expected.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

SR = 48000
PRE, GAP, POST = 0.5, 0.45, 0.9
TARGET = -16.0


def ff(*args: str) -> None:
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def loudness(path: Path) -> float:
    err = subprocess.run(['ffmpeg', '-hide_banner', '-i', str(path), '-af', 'loudnorm=print_format=json',
                          '-f', 'null', '-'], capture_output=True, text=True).stderr
    return float(json.loads(err[err.rindex('{'):err.rindex('}') + 1])['input_i'])


def read_f32(path: Path) -> np.ndarray:
    return np.frombuffer(subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'f32le',
                                                  '-ac', '1', '-ar', str(SR), '-']), np.float32)


def write_f32(path: Path, x: np.ndarray) -> None:
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-',
                    '-c:a', 'pcm_f32le', str(path)], input=x.astype(np.float32).tobytes(), check=True)


def normalize_line(src: Path, tmp: Path) -> tuple[np.ndarray, float]:
    trimmed = tmp / f'{src.stem}-trim.wav'
    ff('-i', str(src), '-af',
       'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.08,areverse,'
       'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.12,areverse,'
       'afade=t=in:d=0.015,areverse,afade=t=in:d=0.04,areverse,highpass=f=60',
       '-ac', '1', '-ar', str(SR), '-c:a', 'pcm_f32le', str(trimmed))
    x = read_f32(trimmed)
    out = tmp / f'{src.stem}-norm.wav'
    limited = tmp / f'{src.stem}-lim.wav'
    gain_db = 0.0
    for _ in range(4):
        # Gain, then a transparent peak limiter at -1.5 dBFS. Scaling the whole line to fix
        # one peak would drop its loudness (seen as -17.6 LUFS lines), so limit peaks instead.
        write_f32(out, x * 10 ** (gain_db / 20))
        ff('-i', str(out), '-af', 'alimiter=limit=0.84:attack=5:release=50:level=disabled',
           '-c:a', 'pcm_f32le', str(limited))
        level = loudness(limited)
        if abs(level - TARGET) <= 0.3:
            break
        gain_db += TARGET - level
    return read_f32(limited), level


def main() -> None:
    wd = Path(sys.argv[1])
    script = json.loads((wd / 'script.json').read_text())
    speed = json.loads((wd / 'manifest.json').read_text())['settings']['speed']
    lines_dir = wd / 'narration' / 'lines'
    keys = [[f"{s['id']}_{k}" for k in range(len(s['narration']))] for s in script['scenes']]
    missing = [k for ks in keys for k in ks if not (lines_dir / f'{k}.wav').exists()]
    if missing:
        sys.exit(f'문장 음성 누락: {missing}')

    sil = lambda s: np.zeros(int(round(s * SR)), np.float32)
    parts, starts, levels, line_starts = [], [], {}, {}
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        cursor = 0
        for scene, ks in zip(script['scenes'], keys):
            starts.append(cursor / SR)
            seq = [sil(PRE)]
            line_starts[scene['id']] = []
            for i, k in enumerate(ks):
                x, levels[k] = normalize_line(lines_dir / f'{k}.wav', tmp)
                line_starts[scene['id']].append((cursor + sum(len(p) for p in seq)) / SR)
                seq.append(x)
                if i < len(ks) - 1:
                    seq.append(sil(GAP))
            seq.append(sil(POST))
            a = np.concatenate(seq)
            parts.append(a)
            cursor += len(a)
            print(f"{scene['id']} {len(a) / SR:.1f}s", flush=True)
        full = tmp / 'full1x.wav'
        write_f32(full, np.concatenate(parts))
        out = wd / 'narration' / 'narration.m4a'
        ff('-i', str(full), '-af', f'atempo={speed},aformat=channel_layouts=stereo', '-ar', str(SR),
           '-c:a', 'aac', '-b:a', '192k', str(out))

    duration = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                              '-of', 'csv=p=0', str(out)]).decode())
    adts = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(out), '-map', '0:a:0', '-c:a', 'copy', '-f', 'adts', '-'])
    timing = {
        'speed': speed,
        'duration': round(duration, 3),
        'scene_ids': [s['id'] for s in script['scenes']],
        'scene_starts': [round(t / speed, 3) for t in starts],
        'line_starts': {sid: [round(t / speed, 3) for t in ts] for sid, ts in line_starts.items()},
        'audio_sha256': hashlib.sha256(adts).hexdigest(),
        'line_loudness_lufs_mono': {k: round(v, 2) for k, v in levels.items()},
        'gaps_seconds_at_1x': {'pre': PRE, 'between': GAP, 'post': POST},
    }
    (wd / 'narration' / 'timing.json').write_text(json.dumps(timing, ensure_ascii=False, indent=2) + '\n')
    vals = list(levels.values())
    print(f'duration {duration:.1f}s, line loudness {min(vals):.2f}..{max(vals):.2f} LUFS (mono)')


if __name__ == '__main__':
    main()
