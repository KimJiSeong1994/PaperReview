#!/usr/bin/env python3
"""Shared manifest for the explainer-video skill family.

Stage DAG: storyboard -> {boards, narration} -> character -> assembly
A done stage stores its output digest and the dependency digests it was built
from, so changing an upstream artifact marks downstream stages stale.

Run from the repo root; output paths are relative to WORKDIR.
  manifest.py init WORKDIR --slug S --source URL [--title T] [--speed 1.4]
  manifest.py show WORKDIR
  manifest.py require WORKDIR STAGE
  manifest.py start WORKDIR STAGE
  manifest.py done WORKDIR STAGE --outputs REL... [--verify k=v...] [--note T]
  manifest.py block|fail WORKDIR STAGE --note T
  manifest.py reset WORKDIR STAGE
  manifest.py release WORKDIR STAGE REL...   # delete verified intermediates, stay fresh
  manifest.py set WORKDIR settings.a.b=JSON...
  manifest.py log WORKDIR --kind budget|decision|note --text T
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import sys
from pathlib import Path

SCHEMA = 'explainer-video.manifest.v1'
STAGES = ('storyboard', 'boards', 'narration', 'character', 'assembly')
DEPS = {
    'storyboard': (),
    'boards': ('storyboard',),
    'narration': ('storyboard',),
    'character': ('boards', 'narration'),
    'assembly': ('boards', 'narration', 'character'),
}
DEFAULT_SETTINGS = {
    'language': 'ko',
    'register': '존댓말',
    'speed': 1.4,
    'tts': {'model': None, 'voice': 'Kore'},
    # flow-loop: one approved Flow clip looped on every board; none: static boards
    'character': {'mode': 'flow-loop', 'clip': None, 'reference_board': None, 'talk': None, 'idle': None},
    'style_master': 'assets/style-master.png',
    'geometry': {
        'board_seam': [812, 842],
        'character_seam': [842, 872],
        'arm_box': [700, 380, 900, 640],
        'face_box': [860, 230, 1180, 450],
        'body_box': [700, 60, 1240, 630],
        'board_box': [40, 40, 800, 560],
    },
}
_cache: dict = {}


def now() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec='seconds')


def load(wd: Path) -> dict:
    path = wd / 'manifest.json'
    if not path.exists():
        sys.exit(f'manifest.json 없음: {wd} (먼저 init)')
    m = json.loads(path.read_text(encoding='utf-8'))
    if m.get('schema') != SCHEMA:
        sys.exit(f'지원하지 않는 schema: {m.get("schema")}')
    return m


def save(wd: Path, m: dict) -> None:
    (wd / 'manifest.json').write_text(json.dumps(m, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def digest(wd: Path, outputs: list, released: dict | None = None) -> str:
    released = released or {}
    key = (str(wd.resolve()), tuple(sorted(outputs)), json.dumps(released, sort_keys=True))
    if key not in _cache:
        h = hashlib.sha256()
        for rel in sorted(outputs):
            p = wd / rel
            if rel in released and not p.exists():
                # Intentionally deleted after verification: replay the per-file hashes recorded at release.
                for name, sha in released[rel]:
                    h.update(name.encode())
                    h.update(bytes.fromhex(sha))
                continue
            if not p.exists():
                h.update(f'missing:{rel}'.encode())
                continue
            files = [p] if p.is_file() else sorted(
                f for f in p.rglob('*') if f.is_file() and not f.name.startswith('.'))
            for f in files:
                h.update(str(f.relative_to(wd)).encode())
                h.update(hashlib.sha256(f.read_bytes()).digest())
        _cache[key] = h.hexdigest()
    return _cache[key]


def freshness(wd: Path, m: dict, stage: str) -> tuple:
    st = m['stages'][stage]
    if st['status'] != 'done':
        return False, f'{stage}={st["status"]}'
    if digest(wd, st['outputs'], st.get('released')) != st['digest']:
        return False, f'{stage}: 완료 후 산출물이 바뀜 → 다시 검증·완료 처리'
    for dep in DEPS[stage]:
        ok, why = freshness(wd, m, dep)
        if not ok:
            return False, f'{stage} ← {why}'
        if st['dep_digest'].get(dep) != m['stages'][dep]['digest']:
            return False, f'{stage}: 이전 {dep} 기준으로 만들어짐 → {stage} 재실행'
    return True, 'fresh'


def file_hashes(wd: Path, rel: str) -> list:
    p = wd / rel
    files = [p] if p.is_file() else sorted(f for f in p.rglob('*') if f.is_file() and not f.name.startswith('.'))
    return [[str(f.relative_to(wd)), hashlib.sha256(f.read_bytes()).hexdigest()] for f in files]


def blockers(wd: Path, m: dict, stage: str) -> list:
    out = []
    for dep in DEPS[stage]:
        ok, why = freshness(wd, m, dep)
        if not ok:
            out.append(why)
    return out


def value(raw: str):
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return raw


def log_event(m: dict, kind: str, text: str) -> None:
    m['log'].append({'time': now(), 'kind': kind, 'text': text})


def cmd_init(a):
    wd = Path(a.workdir)
    wd.mkdir(parents=True, exist_ok=True)
    if (wd / 'manifest.json').exists() and not a.force:
        sys.exit('manifest.json이 이미 있음 (--force로 덮어쓰기)')
    settings = json.loads(json.dumps(DEFAULT_SETTINGS))
    settings['speed'] = a.speed
    m = {'schema': SCHEMA, 'slug': a.slug, 'source': {'url': a.source, 'title': a.title},
         'settings': settings,
         'stages': {s: {'status': 'pending', 'outputs': [], 'digest': None, 'dep_digest': {},
                        'verify': {}, 'note': '', 'updated_at': None} for s in STAGES},
         'log': []}
    log_event(m, 'init', a.slug)
    save(wd, m)
    print(f'초기화: {wd / "manifest.json"}')


def cmd_show(a):
    wd = Path(a.workdir)
    m = load(wd)
    s = m['settings']
    print(f'{m["slug"]} | {m["source"]["url"]} | 배속 {s["speed"]} | 캐릭터 {s["character"]["mode"]}')
    nxt = None
    for stage in STAGES:
        ok, why = freshness(wd, m, stage)
        blocked = blockers(wd, m, stage)
        print(f' {"✓" if ok else ("·" if blocked else "→")} {stage:<10} {"fresh" if ok else why}')
        if not ok and not blocked and nxt is None:
            nxt = stage
    print(f'다음 단계: {nxt} (/skill:explainer-{nxt})' if nxt else '모든 단계 완료')


def cmd_require(a):
    wd = Path(a.workdir)
    bad = blockers(wd, load(wd), a.stage)
    if bad:
        print('선행 단계 미충족:\n  ' + '\n  '.join(bad))
        sys.exit(1)
    print(f'{a.stage}: 선행 단계 충족')


def cmd_status(a, status):
    wd = Path(a.workdir)
    m = load(wd)
    if status == 'in_progress':
        bad = blockers(wd, m, a.stage)
        if bad:
            sys.exit('선행 단계 미충족:\n  ' + '\n  '.join(bad))
    st = m['stages'][a.stage]
    st.update(status=status, updated_at=now())
    if getattr(a, 'note', None):
        st['note'] = a.note
    log_event(m, status, f'{a.stage}: {getattr(a, "note", None) or ""}')
    save(wd, m)
    print(f'{a.stage} → {status}')


def cmd_done(a):
    wd = Path(a.workdir)
    m = load(wd)
    bad = blockers(wd, m, a.stage)
    if bad:
        sys.exit('완료 처리 거부 — 선행 단계 미충족:\n  ' + '\n  '.join(bad))
    outputs = sorted(set(a.outputs or []))
    static = a.stage == 'character' and m['settings']['character']['mode'] == 'none'
    if not outputs and not static:
        sys.exit('--outputs가 필요합니다 (WORKDIR 기준 상대 경로)')
    missing = [o for o in outputs if not (wd / o).exists()]
    if missing:
        sys.exit(f'산출물 없음: {missing}')
    m['stages'][a.stage].update(
        status='done', outputs=outputs, digest=digest(wd, outputs),
        dep_digest={d: m['stages'][d]['digest'] for d in DEPS[a.stage]},
        verify={k: value(v) for k, _, v in (x.partition('=') for x in a.verify or [])},
        note=a.note or '', updated_at=now())
    log_event(m, 'done', f'{a.stage}: {a.note or ""}')
    save(wd, m)
    cmd_show(a)


def cmd_release(a):
    """Delete verified intermediate outputs while keeping downstream stages fresh."""
    wd = Path(a.workdir)
    m = load(wd)
    st = m['stages'][a.stage]
    ok, why = freshness(wd, m, a.stage)
    if not ok:
        sys.exit(f'정리 거부 — {why}')
    released = st.setdefault('released', {})
    for rel in a.paths:
        if rel not in st['outputs']:
            sys.exit(f'{rel}은 {a.stage}의 산출물이 아닙니다')
        released[rel] = file_hashes(wd, rel)
    for rel in a.paths:
        p = wd / rel
        if p.is_dir():
            import shutil
            shutil.rmtree(p)
        elif p.exists():
            p.unlink()
    log_event(m, 'release', f'{a.stage}: {" ".join(a.paths)}')
    save(wd, m)
    print(f'{a.stage}: 정리 {a.paths} (검증 기록은 유지)')


def cmd_reset(a):
    wd = Path(a.workdir)
    m = load(wd)
    m['stages'][a.stage] = {'status': 'pending', 'outputs': [], 'digest': None, 'dep_digest': {},
                            'verify': {}, 'note': '', 'updated_at': now()}
    log_event(m, 'reset', a.stage)
    save(wd, m)
    print(f'{a.stage} → pending')


def cmd_set(a):
    wd = Path(a.workdir)
    m = load(wd)
    for item in a.assignments:
        key, _, raw = item.partition('=')
        parts = key.split('.')
        if parts[0] not in ('settings', 'source') or len(parts) < 2:
            sys.exit(f'settings.* 또는 source.* 만 설정할 수 있습니다: {key}')
        node = m
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value(raw)
    log_event(m, 'set', ' '.join(a.assignments))
    save(wd, m)
    print('설정 갱신: ' + ', '.join(a.assignments))


def cmd_log(a):
    wd = Path(a.workdir)
    m = load(wd)
    log_event(m, a.kind, a.text)
    save(wd, m)
    print(f'기록: [{a.kind}] {a.text}')


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)

    def add(name, fn, stage=False):
        sp = sub.add_parser(name)
        sp.add_argument('workdir')
        if stage:
            sp.add_argument('stage', choices=STAGES)
        sp.set_defaults(fn=fn)
        return sp

    sp = add('init', cmd_init)
    sp.add_argument('--slug', required=True)
    sp.add_argument('--source', required=True)
    sp.add_argument('--title', default='')
    sp.add_argument('--speed', type=float, default=DEFAULT_SETTINGS['speed'])
    sp.add_argument('--force', action='store_true')
    add('show', cmd_show)
    add('require', cmd_require, stage=True)
    add('start', lambda a: cmd_status(a, 'in_progress'), stage=True)
    sp = add('done', cmd_done, stage=True)
    sp.add_argument('--outputs', nargs='*')
    sp.add_argument('--verify', nargs='*')
    sp.add_argument('--note')
    add('block', lambda a: cmd_status(a, 'blocked'), stage=True).add_argument('--note', required=True)
    add('fail', lambda a: cmd_status(a, 'failed'), stage=True).add_argument('--note', required=True)
    add('reset', cmd_reset, stage=True)
    add('release', cmd_release, stage=True).add_argument('paths', nargs='+')
    add('set', cmd_set).add_argument('assignments', nargs='+')
    sp = add('log', cmd_log)
    sp.add_argument('--kind', required=True, choices=('budget', 'decision', 'note'))
    sp.add_argument('--text', required=True)
    a = p.parse_args()
    a.fn(a)


if __name__ == '__main__':
    main()
