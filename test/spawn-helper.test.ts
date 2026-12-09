import { describe, expect, it } from 'vitest';
import { runNode } from './helpers/spawn.js';

describe('test/helpers/spawn.ts', () => {
  it('a child that exits without reading its input gives its exit code, not an unhandled EPIPE', async () => {
    // 8 MB is far past a pipe's buffer, so the write is still going when the child has gone.
    for (let i = 0; i < 5; i++) {
      const r = await runNode(['-e', 'process.exit(3)'], { input: 'x'.repeat(8_000_000) });
      expect(r.code).toBe(3);
    }
  }, 60_000);

  it('a child that reads its input still gets all of it', async () => {
    const r = await runNode(['-e', "let n = 0; process.stdin.on('data', (d) => (n += d.length)).on('end', () => console.log(n))"], { input: 'y'.repeat(1_000_000) });
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('1000000');
  }, 60_000);
});
