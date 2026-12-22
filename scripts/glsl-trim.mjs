// The shader trims of scripts/build-standalone.mjs, in a module of their own for
// test/glsl-trim.test.ts. three.js keeps its shaders as strings, which esbuild doesn't
// minify: drop their tabs, comments, blank lines and the spaces round operators, which
// GLSL ignores, and join the code lines between two preprocessor lines into one. A
// preprocessor line stays a line of its own; #include, #pragma and #extension lines
// (which three.js and onBeforeCompile patches look for by their text) stay as they are,
// and a #define keeps the space that makes it a plain or a function-like macro. Every
// token stays the same (the test checks it on all of three's shaders).
const OPS = / ?([-+*/%=<>!&|^?:,;(){}[\]]) ?/g;
const squeeze = (s) => s.replace(/\s+/g, ' ').replace(OPS, '$1');
const trimDirective = (l) => {
  const d = /^#\s*(\w+)\s*(.*)$/.exec(l);
  if (!d) return l;
  const [, kw, rest] = d;
  if (kw === 'if' || kw === 'elif') return `#${kw} ${squeeze(rest)}`;
  if (kw === 'ifdef' || kw === 'ifndef' || kw === 'else' || kw === 'endif' || kw === 'undef') return rest ? `#${kw} ${rest.replace(/\s+/g, ' ')}` : `#${kw}`;
  const m = kw === 'define' && /^(\w+)(\([^)]*\))?(?:\s+(.*))?$/.exec(rest);
  if (m) return `#define ${m[1]}${m[2] ? m[2].replace(/\s+/g, '') : ''}${m[3] ? ` ${squeeze(m[3])}` : ''}`;
  return l;
};
// Two code lines joined: a space only where the tokens would otherwise run together.
const glue = (a, b) => (/[\w.]$/.test(a) && /^[\w.]/.test(b)) || (/[-+*/%<>=!&|^]$/.test(a) && /^[-+*/%<>=&|^]/.test(b)) ? ' ' : '';
export const trimLines = (lines) => {
  const out = [];
  let code = false; // the last line out is code that the next code line can join
  lines.forEach((l, k) => {
    l = l.replace(/\/\/.*$/, '').trim();
    if (!l) {
      // A first or last empty line is the string's leading or trailing line end: keep it.
      if (k === 0 || k === lines.length - 1) out.push(l), (code = false);
    } else if (l.startsWith('#')) out.push(trimDirective(l)), (code = false);
    else if (code) out[out.length - 1] += glue(out[out.length - 1], (l = squeeze(l))) + l;
    else out.push(squeeze(l)), (code = true);
  });
  return out;
};
export const trimShader = (q) => {
  if ((q.match(/\\n/g) ?? []).length < 2 || !/[;#]/.test(q)) return q;
  return `"${trimLines(q.slice(1, -1).split('\\n').map((l) => l.replace(/(?:\\t)+/g, ' '))).join('\\n')}"`;
};
