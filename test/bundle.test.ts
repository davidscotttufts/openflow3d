// Bundlers honour package.json "sideEffects": the modules that register policies must survive tree shaking.
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const node = globalThis as unknown as { process: { cwd(): string }; Buffer: { from(s: string): { toString(enc: string): string } } };

describe('bundled builds', () => {
  it('keep every registered policy (built-in, linear and mlp)', async () => {
    const out = await build({
      stdin: { contents: "import { policyNames } from './src/core/index.ts'; export default policyNames().map((p) => p.name);", resolveDir: node.process.cwd(), loader: 'ts' },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      treeShaking: true,
      logLevel: 'silent',
    });
    const code = out.outputFiles[0]!.text;
    const names = (await import(`data:text/javascript;base64,${node.Buffer.from(code).toString('base64')}`)).default as string[];
    expect(names).toContain('fleet.nearestIdle');
    expect(names).toContain('fleet.linear');
    expect(names).toContain('crew.mlp');
    expect(names).toContain('storage.outboundFirst');
  }, 60_000);
});
