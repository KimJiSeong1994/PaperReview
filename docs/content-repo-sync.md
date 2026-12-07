# 블로그 콘텐츠 저장소 동기화 운영 가이드

콘텐츠 정본은 `KimJiSeong1994/jiphyeonjeon-content`(비공개)에 있고, 앱은 그 체크아웃을 `BLOG_CONTENT_DIR` 로 읽는다. 발행은 콘텐츠 저장소 PR 로만 한다. 코드 저장소의 `data/blog` 는 개발 기본값이자 전환기 폴백이다.

## 흐름

1. 콘텐츠 저장소 `main` 에 `posts/`·`figures/` 변경이 푸시된다.
2. 콘텐츠 저장소의 `notify-app` 워크플로가 PaperReview 에 `repository_dispatch`(`content-updated`)를 보낸다.
3. PaperReview 의 `content-sync` 워크플로가 서버에 SSH 로 들어가 `scripts/sync_blog_content.py` 를 실행한다: `git pull --ff-only` → `scripts/build_posts_index.py --out posts.json` → 검증 → `/api/blog/posts` 확인.
4. 앱은 요청마다 `posts.json` 을 읽으므로 재시작 없이 새 콘텐츠가 서빙된다.

`content-sync` 에는 주기 실행도 걸려 있다(매시 7분·37분, UTC 기준 cron). 2단계의 dispatch 가 실패해도 주기 실행이 돌면 발행이 반영된다. 다만 언제 도는지는 GitHub 가 정하고, 이 저장소의 다른 예약 워크플로는 예약 시각보다 몇 시간씩 늦게 시작해 왔다(아래 참고). 발행을 바로 반영하려면 `gh workflow run content-sync.yml --repo KimJiSeong1994/PaperReview` 로 수동 실행한다. 새 커밋이 없는 주기는 변화 없는 pull 과 인덱스 재생성으로 끝난다. 이 스크립트로 동기화하는 한, 인덱스는 옆에 만든 뒤 검증하고 바꿔 넣으므로 읽는 쪽이 반쯤 쓰인 파일을 보거나 검증에 실패한 인덱스가 서빙되는 일은 없다.

주기 실행에 대해 알아 둘 것:

- 기본 브랜치(`main`)의 워크플로 정의로 돈다.
- 예약 시각에 시작한다고 기대하지 않는다. 이 저장소의 일일 예약 워크플로 네 개는 2026-12-05~07 에 예약 시각보다 5시간 20분~7시간 반 늦게 시작했다. 이 워크플로의 주기 실행은 추가(2026-12-07 13:50 UTC 병합) 뒤 예약 시각이 세 번 지난 15:29 UTC 까지 한 번도 시작되지 않았다. 확인은 `gh run list --workflow content-sync.yml --event schedule` 로 한다.
- 서버 쪽 원인으로 실패하면(예: 서버의 콘텐츠 체크아웃이 더럽혀져 `git pull --ff-only` 가 거부됨) 주기 실행마다 같은 실패가 반복된다. Actions 의 `content-sync` 실행 목록에서 확인한다.
- 실행은 한 번에 하나만 돈다(`concurrency`). 수동 실행이 주기 실행 뒤에 대기 중일 때 다음 주기 실행이 그 자리를 대신할 수 있는데, 어느 쪽이든 최신 상태를 가져오므로 결과는 같다.
- 동기화는 배포가 아니므로 `production` 환경의 배포 기록을 만들지 않는다(`deployment: false`).

## 서버 1회 설정

```bash
# 1) 비공개 콘텐츠 저장소용 deploy key (읽기 전용)
ssh-keygen -t ed25519 -f ~/.ssh/jiphyeonjeon-content -N "" -C "ec2 content sync"
#    → 공개키를 콘텐츠 저장소 Settings > Deploy keys 에 등록
cat >> ~/.ssh/config <<'CFG'
Host github-content
  HostName github.com
  IdentityFile ~/.ssh/jiphyeonjeon-content
  IdentitiesOnly yes
CFG

# 2) 체크아웃 + 첫 인덱스
git clone git@github-content:KimJiSeong1994/jiphyeonjeon-content.git ~/jiphyeonjeon-content
~/PaperReviewAgent/venv/bin/python ~/PaperReviewAgent/scripts/sync_blog_content.py --content-dir ~/jiphyeonjeon-content

# 3) 서비스가 그 경로를 읽도록 ($APP_ROOT/.env 는 시작 시 load_dotenv 로 읽힌다)
echo "BLOG_CONTENT_DIR=$HOME/jiphyeonjeon-content" >> ~/PaperReviewAgent/.env
sudo systemctl restart paperreview
curl -fsS "http://127.0.0.1:8000/api/blog/posts?limit=1"
```

## GitHub 설정

- 콘텐츠 저장소 secret `CONTENT_DISPATCH_TOKEN`: PaperReview 에 "Contents: read & write" 권한이 있는 fine-grained PAT (repository_dispatch 에 필요). 없거나 틀려도 주기 실행이 반영하므로 필수는 아니고, 있으면 병합 직후에 반영된다.
- PaperReview 의 `content-sync` 워크플로는 기존 배포 secret(`EC2_SSH_KEY`, `EC2_HOST`, `EC2_USER`)과 `production` environment 를 그대로 쓴다. 다만 배포 기록은 남기지 않는다.

## 발행 방법 (콘텐츠 저장소에서만)

```bash
cd ~/git/jiphyeonjeon-content
python scripts/add_post.py post.json --figures ./figs   # posts/<slug>.md(.deep.md) + figures/
python scripts/build_posts_index.py --out /tmp/posts.json
git checkout -b publish/<slug> && git add -A && git commit && gh pr create
```

- `post.json` 은 앱의 posts index 레코드 형태(slug·title·content 필수, deep_content·tags·excerpt·thumbnail_url 선택). 기존 글 교체는 `--update`.
- 코드 저장소의 `data/blog/posts.json`·`figures/` 는 **동결**: PR 에서 바뀌면 CI `content-frozen` 잡이 실패한다.
- 서버에 `BLOG_CONTENT_DIR` 가 설정되면 관리자 쓰기 API(`POST/PUT/DELETE /api/blog/posts`)는 409 로 거부한다. 로컬 개발(기본 `data/blog`)에서는 그대로 동작한다.

## 전환기 규칙

- 롤백: `BLOG_CONTENT_DIR` 를 비우고 재시작하면 `data/blog` 로 돌아간다.
- `data/blog` 삭제와 CI `content` 경로 필터는 서버 전환이 안정된 뒤 별도 PR 로 한다(`.omc/plans/content-separation-plan.md` Phase 0·1).
