// The shader trims of the no-bundler scripts (scripts/glsl-trim.mjs): on every
// shader string in three.js they must keep each GLSL token, each preprocessor
// line as a line of its own, the plain or function-like form of each #define,
// and the #include, #pragma and #extension lines exactly as they were.
import { describe, expect, it } from 'vitest';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { trimLines, trimShader } = await mod('../scripts/glsl-trim.mjs');
const three = (f: string): string => readFileSync(new URL(`../node_modules/three/build/${f}`, import.meta.url), 'utf8');

const TOKEN = /\d+\.\d*(?:[eE][+-]?\d+)?[fFuU]?|\.\d+(?:[eE][+-]?\d+)?[fF]?|\d+[eE][+-]?\d+|0[xX][0-9a-fA-F]+[uU]?|\d+[uU]?|\w+|\+\+|--|<<=?|>>=?|[<>=!]=|&&|\|\||\^\^|[-+*/%&|^]=|\S/g;
const tokens = (s: string): string[] => s.match(TOKEN) ?? [];

/** A shader's structure: its preprocessor lines (tokens, and the exact text of those three.js looks for) and the token runs between them. */
function structure(src: string): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => (run.length && out.push(`code ${JSON.stringify(run)}`), (run = []));
  for (const raw of src.split('\n')) {
    const l = raw.replace(/\/\/.*$/, '').trim();
    if (!l.startsWith('#')) {
      run.push(...tokens(l));
      continue;
    }
    flush();
    const kw = /^#\s*(\w+)/.exec(l)?.[1];
    if (kw === 'include' || kw === 'pragma' || kw === 'extension') out.push(`exact ${l}`);
    else out.push(`${kw === 'define' && /^#\s*define\s+\w+\(/.test(l) ? 'macro()' : 'pp'} ${JSON.stringify(tokens(l))}`);
  }
  flush();
  return out;
}

/** The shader strings the build trims: double-quoted ones (as trimShader picks them) and glsl template literals. */
function shaders(src: string): { before: string; after: string }[] {
  const found: { before: string; after: string }[] = [];
  for (const [q] of src.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
    const t = trimShader(q);
    if (t !== q) found.push({ before: JSON.parse(q), after: JSON.parse(t) });
  }
  for (const [, body = ''] of src.matchAll(/\/\* glsl \*\/ ?`([^`]*)`/g)) found.push({ before: body, after: trimLines(body.split('\n')).join('\n') });
  return found;
}

describe('glsl-trim', () => {
  it('keeps every token, preprocessor line and #define form of three.js shaders, and makes them smaller', () => {
    let before = 0;
    let after = 0;
    let n = 0;
    for (const f of ['three.module.js', 'three.core.js'])
      for (const s of shaders(three(f))) {
        expect(structure(s.after), `${f}: ${s.before.slice(0, 80)}`).toEqual(structure(s.before));
        // The leading and trailing line ends stay: a chunk replaces a whole #include line.
        expect(s.after.startsWith('\n')).toBe(/^[ \t]*\n/.test(s.before));
        expect(s.after.endsWith('\n')).toBe(/\n[ \t]*$/.test(s.before));
        before += s.before.length;
        after += s.after.length;
        n++;
      }
    expect(n).toBeGreaterThan(150);
    expect(after).toBeLessThan(before * 0.9);
  });

  it('joins code lines without running tokens together, and keeps #define forms', () => {
    expect(trimLines(['', 'uniform vec3', '  diffuse;', 'a = b +', '+c;', 'x = y', '- 1;', ''])).toEqual(['', 'uniform vec3 diffuse;a=b+ +c;x=y-1;', '']);
    expect(trimLines(['#define saturate( a ) clamp( a, 0.0, 1.0 )', '#define FOO ( 1 + 2 )', '#define BAR', '#if defined( A ) || NUM > 0', '#include <common>'])).toEqual([
      '#define saturate(a) clamp(a,0.0,1.0)',
      '#define FOO (1+2)',
      '#define BAR',
      '#if defined(A)||NUM>0',
      '#include <common>',
    ]);
    expect(trimLines(['#pragma unroll_loop_start', 'for ( int i = 0; i < N; i ++ ) {', '  f( i );', '}', '#pragma unroll_loop_end'])).toEqual([
      '#pragma unroll_loop_start',
      'for(int i=0;i<N;i++){f(i);}',
      '#pragma unroll_loop_end',
    ]);
  });
});
