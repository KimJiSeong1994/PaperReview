// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.each([['curriculum', '커리큘럼'], ['trends', '연구 동향'], ['mypage/memory', '내 기억']])('builds a non-indexed %s entry with the same client as the homepage', (route, title) => {
  const root = mkdtempSync(join(tmpdir(), 'jh-static-'));
  try {
    for (const path of ['scripts', 'src/seo', 'dist']) mkdirSync(join(root, path), { recursive: true });
    for (const path of ['scripts/create-static-routes.mjs', 'src/seo/introduceSample.json']) {
      copyFileSync(path, join(root, path));
    }
    // Vite moves the module into the head and names it with a content hash.
    const built = readFileSync('index.html', 'utf8')
      .replace('<script type="module" src="/src/main.tsx"></script>', '')
      .replace('</head>', '<script type="module" src="/assets/index-sample.js"></script></head>');
    writeFileSync(join(root, 'dist/index.html'), built);
    execFileSync(process.execPath, ['scripts/create-static-routes.mjs'], { cwd: root });
    const shell = readFileSync(join(root, `dist/${route}/index.html`), 'utf8');
    expect(shell).toContain('content="noindex, follow"');
    expect(shell).toContain('id="root"');
    expect(shell).toContain(`<title>${title} | 집현전</title>`);
    expect(shell).toContain('/assets/index-sample.js');
    expect(shell).not.toContain('rel="canonical"');
    expect(shell).not.toContain('id="home-json-ld"');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
