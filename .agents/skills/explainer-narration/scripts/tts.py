#!/usr/bin/env python3
"""Per-sentence Gemini TTS for explainer narration (skips existing lines).

Run from the repo root (needs GOOGLE_API_KEY; never print it):
  uvx --python 3.12 python .agents/skills/explainer-narration/scripts/tts.py WORKDIR
Model and voice come from manifest settings.tts. Sends only the spoken sentence (flash
TTS models read instructions aloud). Parses WAV (RIFF) responses so header bytes never
become audio. Stops at once on a daily quota error (exit 3).
Output: WORKDIR/narration/lines/<scene>_<i>.wav
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

API = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'


def spoken_lines(script: dict) -> list:
    pron = sorted(script.get('pronunciations', {}).items(), key=lambda x: -len(x[0]))
    items = []
    for scene in script['scenes']:
        for k, text in enumerate(scene['narration']):
            spoken = text
            for a, b in pron:
                spoken = spoken.replace(a, b)
            items.append((f"{scene['id']}_{k}", spoken))
    return items


def to_pcm(mime: str, data: bytes) -> tuple:
    if data[:4] == b'RIFF':
        w = wave.open(io.BytesIO(data))
        return w.readframes(w.getnframes()), w.getframerate(), w.getnchannels()
    rate = re.search(r'rate=(\d+)', mime)
    return data, int(rate.group(1)) if rate else 24000, 1  # raw L16, little-endian


def main() -> None:
    wd = Path(sys.argv[1])
    tts = json.loads((wd / 'manifest.json').read_text())['settings']['tts']
    if not tts.get('model'):
        sys.exit('settings.tts.model을 먼저 정하세요 (SKILL.md 1단계)')
    out = wd / 'narration' / 'lines'
    out.mkdir(parents=True, exist_ok=True)
    for key, spoken in spoken_lines(json.loads((wd / 'script.json').read_text())):
        target = out / f'{key}.wav'
        if target.exists():
            continue
        body = json.dumps({'contents': [{'parts': [{'text': spoken}]}],
                           'generationConfig': {'responseModalities': ['AUDIO'], 'speechConfig': {
                               'voiceConfig': {'prebuiltVoiceConfig': {'voiceName': tts['voice']}}}}}).encode()
        for _ in range(6):
            try:
                req = urllib.request.Request(API.format(model=tts['model']), data=body, headers={
                    'x-goog-api-key': os.environ['GOOGLE_API_KEY'], 'Content-Type': 'application/json'})
                part = json.load(urllib.request.urlopen(req, timeout=120))['candidates'][0]['content']['parts'][0]['inlineData']
                pcm, rate, channels = to_pcm(part.get('mimeType', ''), base64.b64decode(part['data']))
                with wave.open(str(target), 'wb') as w:
                    w.setnchannels(channels)
                    w.setsampwidth(2)
                    w.setframerate(rate)
                    w.writeframes(pcm)
                print(key, round(len(pcm) / rate / channels / 2, 1), flush=True)
                break
            except urllib.error.HTTPError as e:
                detail = e.read().decode()[:300]
                if 'PerDay' in detail:
                    print(key, 'DAILY_LIMIT', flush=True)
                    sys.exit(3)
                print(key, 'ERR', e.code, detail[:80], flush=True)
                time.sleep(15)
            except Exception as e:  # transient network errors
                print(key, 'ERR', str(e)[:80], flush=True)
                time.sleep(15)


if __name__ == '__main__':
    main()
