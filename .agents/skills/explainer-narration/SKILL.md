---
name: explainer-narration
description: >
  Stage 2b of explainer-video. Synthesizes every storyboard sentence with one Gemini TTS
  model and voice, normalizes loudness, builds scene timing at the target speed and verifies
  noise, loudness and transcript. Produces narration.m4a and timing.json, the single audio
  source of truth. Use when making or fixing explainer narration.
---

# 2b단계: 내레이션

선행: `storyboard` fresh. `python3 $M start WORKDIR narration`

## 1. 모델 확인
짧은 문장 1회로 후보 모델 시험: 응답 mimeType, 앞 4바이트, 샘플레이트 기록.
- 429 `GenerateRequestsPerDayPerProjectPerModel` = 일일 한도. 기다리지 말고 모델 변경·보고.
- 400 "Developer instruction is not enabled" = 지시문·system_instruction 불가 모델.
- `set settings.tts.model=...`로 고정. 전 문장 같은 모델. 도중 한도 시 섞지 말고 전부 재생성.

## 2. 문장별 합성
- 요청에는 낭독할 문장만(지시문 금지). 음성 Kore.
- 숫자·영문은 `pronunciations`로 바꾼 문장을 보낸다.
- 응답 해석: `data[:4]==b'RIFF'`이면 `wave`로 프레임만 추출, 아니면 mime의 rate로 L16 리틀엔디언 PCM.
  헤더를 샘플로 쓰면 모든 문장 앞에 약 0.13초 잡음(1편 사고).
- `narration/lines/<scene>_<i>.wav`, 모델명은 `lines.json`에 기록. 재실행 시 있는 파일은 건너뜀.

## 3. 정규화·타이밍 — `scripts/build_narration.py WORKDIR`
- 문장별: 앞뒤 무음 -50dB 정리, 15ms/40ms 페이드, 60Hz 고역통과, **모노**에서 -16 LUFS.
  gain → `alimiter`(-1.5dBFS) → 재측정을 ±0.3 LU까지 반복. 피크를 맞추려고 문장 전체를 줄이면 음량이
  -17.6까지 떨어진다(2편 실제) — 리미터로 처리. 강한 잡음 제거 필터는 쓰지 않는다.
- 장면 = 0.5초 + 문장(사이 0.45초) + 0.9초. 전체를 이어 `atempo=<speed>`, 스테레오 AAC 192k → `narration.m4a`.
- `timing.json`: `speed`, `duration`, `scene_ids`, `scene_starts`(배속 반영), `audio_sha256`(ADTS 비트스트림 해시).

## 4. 검증 게이트 — `scripts/verify_narration.py WORKDIR [--accept KEY...]`
- 잡음: 무음 직후 짧은 버스트 0, 클리핑 0.
- 음량: 장면별 차이 1 LU 이하(스테레오는 모노보다 약 +3 LU가 정상).
- 전사: mlx-whisper large-v3-turbo로 문장 순서·내용 대조, 0.8 미만은 이유 기록(영문 용어 표기 등).
- 사람 청취는 하지 않았다면 그렇게 보고.

## 완료
`python3 $M done WORKDIR narration --outputs narration/narration.m4a narration/timing.json --verify bursts=0 loudness_spread_lu=<x> asr_min=<x>`
