// The API check compares with the newest release: a release comes after its own pre-releases.
import { expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { execFileSync } = await mod('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { lastReleaseWithApi } = await mod('../scripts/api-diff.mjs');

it('takes v1.0.0 over v1.0.0-rc.10', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-api-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd: dir, stdio: 'ignore' });
    git('init', '-q');
    mkdirSync(join(dir, 'api'));
    for (const tag of ['v1.0.0-rc.9', 'v1.0.0-rc.10', 'v1.0.0']) {
      writeFileSync(join(dir, 'api/exports.json'), JSON.stringify({ '.': { [tag]: 'const' } }));
      git('add', 'api/exports.json');
      git('commit', '-q', '-m', tag);
      git('tag', tag);
    }
    expect(lastReleaseWithApi(dir)?.tag).toBe('v1.0.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
