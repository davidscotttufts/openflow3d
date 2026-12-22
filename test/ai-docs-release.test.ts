// docs/ai.md says which MCP tools are in the newest release on npm: every tool
// in its table that the release's server doesn't have is marked "(next release)",
// and no other. (Preparing a release, the docs name the new version and drop the marks.)
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { readFileSync } = await mod('node:fs');
const { execFileSync } = await mod('node:child_process');

const root = new URL('..', import.meta.url).pathname;
const git = (...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};
const tag = git('tag', '--list', 'v*', '--sort=-v:refname')?.split('\n').find(Boolean);
const released = tag ? git('show', `${tag}:bin/mcp-tools.mjs`) : null;

describe.skipIf(!released || !distFresh())('docs/ai.md and the released MCP tools', () => {
  it(`marks the tools that ${tag} does not have, and names that release`, async () => {
    const doc: string = readFileSync(new URL('../docs/ai.md', import.meta.url), 'utf8');
    const { TOOLS } = await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname);
    const names: string[] = TOOLS.map((t: { name: string }) => t.name);
    // A tool of the release has a handler there: `  name: (a) =>` or `  name: [`.
    const inRelease = (n: string) => new RegExp(`^\\s+${n}: `, 'm').test(released!);
    const table = doc.slice(doc.indexOf('| Tool | What it does |'), doc.indexOf('\n\n', doc.indexOf('| Tool | What it does |')));
    const rows = [...table.matchAll(/^\| `([a-z_]+)`( \*\(next release\)\*)? \|/gm)].map((m) => ({ name: m[1]!, marked: !!m[2] }));
    expect(rows.map((r) => r.name).sort()).toEqual([...names].sort());
    // While a release is being prepared the docs may name it already (package.json's version): then nothing is marked.
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const named = /in openflow3d (\S+), on npm/.exec(doc)?.[1];
    expect([tag!.replace(/^v/, ''), version]).toContain(named);
    const preparing = named !== tag!.replace(/^v/, '');
    for (const r of rows) expect({ tool: r.name, marked: r.marked }).toEqual({ tool: r.name, marked: !preparing && !inRelease(r.name) });
  });

  it('explain_bottleneck says when keepingUp is false, with the open-orders threshold the code uses', async () => {
    const doc: string = readFileSync(new URL('../docs/ai.md', import.meta.url), 'utf8');
    const { TOOLS } = await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname);
    const { SIMULATION_TOOL_DEFS } = await mod(new URL('../dist/assistant/tools.js', import.meta.url).pathname);
    const rule = /more than 10 orders are open at the end and more are open than (were )?completed/;
    expect(doc).toMatch(rule);
    expect(TOOLS.find((t: { name: string }) => t.name === 'explain_bottleneck').description).toMatch(rule);
    expect(SIMULATION_TOOL_DEFS.find((t: { name: string }) => t.name === 'explain_bottleneck').description).toMatch(rule);
  });
});
