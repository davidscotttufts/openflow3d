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

it('a constant: accepts members added where a caller only reads them, or optional ones in a parameter object; not required inputs', async () => {
  const { addsMembersOnly, apiRemovals } = await mod('../scripts/api-diff.mjs');
  // A JSON Schema constant gaining a field of the format (a member line of an object-literal constant).
  const was = 'properties: { readonly a: { readonly type: "number"; }; }';
  const now = 'properties: { readonly a: { readonly type: "number"; }; readonly b: { readonly type: "string"; }; }';
  expect(addsMembersOnly(was, now)).toBe(true);
  const sig = (line: string) => ({ exports: { '.': { s: 'const' } }, signatures: { '.': { s: [line] } } });
  expect(apiRemovals(sig(was), sig(now))).toEqual([]);
  // A function-typed constant: a required member added to its options object breaks callers that leave it out.
  expect(addsMembersOnly('(opts: { a: number; }) => void', '(opts: { a: number; b: string; }) => void')).toBe(false);
  expect(apiRemovals(sig('(opts: { a: number; }) => void'), sig('(opts: { a: number; b: string; }) => void'))).toHaveLength(1);
  // An optional one doesn't: those callers still type-check.
  expect(addsMembersOnly('(opts: { a: number; }) => void', '(opts: { a: number; b?: string; }) => void')).toBe(true);
  expect(addsMembersOnly('f: (opts: { a: number; }) => void', 'f: (opts: { a: number; b?: string; }) => void')).toBe(true);
  expect(addsMembersOnly('f: (opts: { a: number; }) => void', 'f: (opts: { a: number; b: string; }) => void')).toBe(false);
  // Inside a callback's parameters (the caller provides that function) or in a function's return type: a change.
  expect(addsMembersOnly('(cb: (x: { a: number; }) => void) => void', '(cb: (x: { a: number; b?: string; }) => void) => void')).toBe(false);
  expect(addsMembersOnly('() => { a: number; }', '() => { a: number; b: string; }')).toBe(false);
  expect(addsMembersOnly('f: () => { a: number; }', 'f: () => { a: number; b: string; }')).toBe(false);
  expect(addsMembersOnly('m: { g(x: number): { a: number; }; }', 'm: { g(x: number): { a: number; b: string; }; }')).toBe(false);
  // An object-literal constant's own members still may grow beside a function member.
  expect(addsMembersOnly('o: { f: () => void; }', 'o: { f: () => void; g: number; }')).toBe(true);
});

it('compares signature lines whatever order the .d.ts emitter gave object members and union parts, and nothing else', async () => {
  const { apiRemovals, canonicalOrder } = await mod('../scripts/api-diff.mjs');
  const sig = (line: string) => ({ exports: { '.': { s: 'const' } }, signatures: { '.': { s: [line] } } });
  // TypeScript 7 writes inferred object types and unions in another order than 5.9: the same type.
  const ts5 = 'properties: { readonly a: { arc: { type: string; }; straight?: undefined; } | { straight: number; arc?: undefined; }; readonly b: "x" | "y"; }';
  const ts7 = 'properties: { readonly b: "y" | "x"; readonly a: { straight: number; arc?: undefined; } | { straight?: undefined; arc: { type: string; }; }; }';
  expect(canonicalOrder(ts5)).toBe(canonicalOrder(ts7));
  expect(apiRemovals(sig(ts5), sig(ts7))).toEqual([]);
  expect(canonicalOrder('static x: { b: 1; a: 2; }')).toBe('static x: { a: 2; b: 1; }');
  expect(canonicalOrder('high-bay: { b: 1; a: 2; }')).toBe('high-bay: { a: 2; b: 1; }');
  // A renamed, retyped or no longer optional member is still a change.
  expect(apiRemovals(sig(ts5), sig(ts7.replace('straight: number', 'straightLength: number')))).toHaveLength(1);
  expect(apiRemovals(sig(ts5), sig(ts7.replace('straight: number', 'straight: string')))).toHaveLength(1);
  expect(apiRemovals(sig(ts5), sig(ts7.replace('arc?: undefined', 'arc: undefined')))).toHaveLength(1);
  expect(apiRemovals(sig('{ a: number; }'), sig('{ readonly a: number; }'))).toHaveLength(1);
  // Order that is part of a type stays: parameters, tuples, overloads (call signatures and methods).
  expect(canonicalOrder('(b: string, a: number) => void')).toBe('(b: string, a: number) => void');
  expect(canonicalOrder('[string, number]')).toBe('[string, number]');
  expect(canonicalOrder('{ (b: string): void; (a: number): void; }')).toBe('{ (b: string): void; (a: number): void; }');
  expect(canonicalOrder('{ f(b: string): void; f(a: number): void; }')).toBe('{ f(b: string): void; f(a: number): void; }');
  // A line that isn't a type is compared as it is.
  expect(canonicalOrder('not a type ::')).toBe('not a type ::');
});
