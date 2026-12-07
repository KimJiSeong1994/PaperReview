---
name: explainer-assembly
description: >
  Final stage of explainer-video. Muxes the character (or static board) video with the
  approved narration without re-encoding audio, runs QA (audio bitstream identity, duration,
  board fidelity, motion), writes preview and report, then cleans superseded artifacts.
  Use when finishing, verifying, publishing or cleaning an explainer video.
---

# 4단계: 결합·검수·정리

선행: `boards`, `narration`, `character` fresh. `python3 $M start WORKDIR assembly`

## 1. 결합
```bash
ffmpeg -v error -y -i character/character-video.mp4 -i narration/narration.m4a \
  -map 0:v -map 1:a -c copy -movflags +faststart final.mp4
```
- `-shortest` 금지(1편에서 마지막 AAC 패킷이 잘림). 음성은 재인코딩하지 않는다.
- `character.mode=none`이면 보드를 장면 시작 시각대로 이어 붙이고(0.3초 페이드) 같은 방식으로 결합.

## 2. QA 게이트
- 음성 동일성: `ffmpeg -i final.mp4 -map 0:a -c copy -f adts -` 해시 == `timing.json.audio_sha256`.
  같으면 내레이션 단계의 전사·잡음 검증이 최종본에도 그대로 성립한다.
- 길이: `timing.duration`과 0.1초 이내.
- 보드 충실도: 장면마다 중앙 시각 프레임의 칠판 영역(`geometry.board_box`) MAE ≤ 3.
- 캐릭터: 장면마다 2초 간격 두 프레임의 오른쪽 영역 차이 > 1(움직임 존재).
- 미리보기: 장면 중앙 프레임 5열 시트 `preview.jpg` → `read`로 확인.
- `report.json`: 길이, 해상도, 위 수치, 비용, 사람 시청·청취 여부(false면 false로).

## 3. 정리
최종본 검증 후에만. 남김: `final.mp4`, `preview.jpg`, `report.json`, `manifest.json`, `source.md`, `script.json`,
`storyboard.md`, `boards/`, `narration/narration.m4a`, `narration/timing.json`, 새로 승인한 캐릭터 클립.
삭제: `boards-raw/`, `narration/lines/`, 정규화 중간 파일, 검수 시트, 거부된 시험본.
`character/character-video.mp4`처럼 manifest 출력인 파일은 `rm`이 아니라 `manifest.py release`로 지운다
(직접 지우면 해당 단계와 하류가 stale이 된다).

## 완료·게시
`python3 $M done WORKDIR assembly --outputs final.mp4 report.json --verify audio_identical=true`
블로그 본문 삽입은 `youtube-nocookie.com/embed/<id>` 반응형 iframe을 도입부 뒤에 넣고, 별도 worktree에서 해당 글만 고쳐 PR로 배포한다(1편 PR #387).
