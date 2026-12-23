// Keeps the coding-agent harness honest (AGENTS.md, CLAUDE.md, .mcp.json, docs/agents-harness.md and
// .claude/skills): every command, file, CLI flag, MCP tool, model slot and library function they name must
// exist, the skills' headers must parse, and the helper scripts and pattern scenarios must work.
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { validateScenario } from '../src/scenario/index.js';
import { MODEL_SLOTS, isKnownSlot } from '../src/three/index.js';
import { runNode } from './helpers/spawn.js';
import { distFresh } from './helpers/dist.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { dirname, join, relative } = await mod('node:path');
const node = (globalThis as any).process.execPath as string;

const root: string = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const at = (p: string) => join(root, p);
const read = (p: string): string => readFileSync(at(p), 'utf8');
const built = distFresh(); // the built library, up to date (see helpers/dist.ts)

const SKILLS: string[] = readdirSync(at('.claude/skills')).filter((d: string) => existsSync(at(`.claude/skills/${d}/SKILL.md`))).sort();
const DOCS: string[] = ['AGENTS.md', 'CLAUDE.md', 'docs/agents-harness.md', ...SKILLS.map((s) => `.claude/skills/${s}/SKILL.md`)];
const skillDir = (doc: string): string | null => (doc.startsWith('.claude/skills/') ? dirname(doc) : null);

/** Inline code spans and fenced code lines of a Markdown file. */
function codeOf(text: string): { spans: string[]; lines: string[]; blocks: { lang: string; body: string }[] } {
  const blocks: { lang: string; body: string }[] = [];
  const prose = text.replace(/^```(\w*)[^\n]*\n([\s\S]*?)^```\s*$/gm, (_m, lang: string, body: string) => {
    blocks.push({ lang, body });
    return '';
  });
  const spans = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
  const lines = blocks.flatMap((b) => b.body.split('\n'));
  return { spans, lines, blocks };
}

/** Every command-like line: fenced lines and inline spans (a table cell's command is a span). */
const commands = (doc: string): string[] => {
  const { spans, lines } = codeOf(read(doc));
  return [...lines, ...spans].map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
};

/** Does a path (possibly with a * glob in its last part) exist, from the repo root or the skill's folder? */
function pathExists(p: string, doc: string): boolean {
  const clean = p.replace(/[.,:;)]+$/, '').replace(/\$\{CLAUDE_SKILL_DIR\}/, skillDir(doc) ?? '');
  const bases = [root, join(root, dirname(doc)), ...(skillDir(doc) ? [at(skillDir(doc)!)] : [])];
  // Expand * one path segment at a time.
  const matches = (dir: string, parts: string[]): boolean => {
    if (!parts.length) return existsSync(dir);
    const [head, ...rest] = parts as [string, ...string[]];
    if (!head.includes('*')) return matches(join(dir, head), rest);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
    const re = new RegExp(`^${head.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return readdirSync(dir).some((f: string) => re.test(f) && matches(join(dir, f), rest));
  };
  return bases.some((base) => matches(base, clean.split('/').filter(Boolean)));
}

const PATH_RE = /(?:^|[\s"'(=])((?:\$\{CLAUDE_SKILL_DIR\}\/|\.claude\/|src\/|docs\/|bin\/|scripts\/|schema\/|examples\/|test\/|python\/|api\/)[\w./*-]*)/g;

describe('agent harness: files and headers', () => {
  it('has AGENTS.md, CLAUDE.md importing it, and a project .mcp.json that starts the repo MCP server', () => {
    expect(existsSync(at('AGENTS.md'))).toBe(true);
    expect(read('CLAUDE.md').split('\n')).toContain('@AGENTS.md');
    const mcp = JSON.parse(read('.mcp.json'));
    const server = mcp.mcpServers?.openflow3d;
    expect(server.command).toBe('node');
    expect(existsSync(at(server.args[0]))).toBe(true);
    expect(server.args[0]).toBe('bin/openflow3d-mcp.mjs');
  });

  it('every skill has a SKILL.md whose frontmatter has a matching name and a trigger description', () => {
    expect(SKILLS).toEqual(['ai-experiments', 'build-scenario', 'import-layout', 'openflow3d-setup', 'port-3d-models']);
    for (const s of SKILLS) {
      const text = read(`.claude/skills/${s}/SKILL.md`);
      const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
      expect(m, `${s}: frontmatter`).not.toBeNull();
      const fields: Record<string, string> = {};
      for (const line of m![1]!.split('\n')) {
        const kv = /^([a-z][\w-]*):\s*(.*)$/.exec(line);
        expect(kv, `${s}: frontmatter line "${line}" is not "key: value"`).not.toBeNull();
        fields[kv![1]!] = kv![2]!;
      }
      expect(fields.name).toBe(s);
      expect(fields.name).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(fields.description!.length, `${s}: description`).toBeGreaterThan(80);
      expect(fields.description!.length, `${s}: description (portable limit 1024)`).toBeLessThanOrEqual(1024);
      expect(fields.description, `${s}: says when to use it`).toMatch(/Use when/);
      expect(fields.description, `${s}: plain YAML scalar (no ": " inside)`).not.toMatch(/: /);
      expect(text.split('\n').length, `${s}: SKILL.md under 500 lines`).toBeLessThan(500);
      expect(text, `${s}: ends with a validation step`).toMatch(/^## \d+\. Validate/m);
    }
  });

  it('every skill is listed in AGENTS.md, CLAUDE.md and docs/agents-harness.md', () => {
    for (const s of SKILLS) {
      expect(read('AGENTS.md')).toContain(`.claude/skills/${s}/SKILL.md`);
      expect(read('CLAUDE.md')).toContain(`/${s}`);
      expect(read('docs/agents-harness.md')).toContain(`.claude/skills/${s}/SKILL.md`);
    }
  });

  it('the helper-script loader is the same file in every skill', () => {
    const copies = SKILLS.map((s) => `.claude/skills/${s}/scripts/of3d.mjs`).filter((p) => existsSync(at(p)));
    expect(copies.length).toBeGreaterThanOrEqual(3);
    for (const c of copies) expect(read(c), c).toBe(read(copies[0]!));
  });

  it('the new doc is in the docs site menu', () => {
    expect(read('scripts/build-docs.mjs')).toContain("'docs/agents-harness.md'");
  });
});

describe('agent harness: everything it names exists', () => {
  const pkg = JSON.parse(read('package.json'));
  const cliSource = read('bin/openflow3d.mjs');
  const subcommands = new Set([...cliSource.matchAll(/case '([a-z]+)':/g)].map((m) => m[1]!));
  const known = /const KNOWN = new Set\(\[\.\.\.BOOL, ([^\]]*)\]\)/.exec(cliSource)![1]!;
  const bool = /const BOOL = new Set\(\[([^\]]*)\]\)/.exec(cliSource)![1]!;
  const cliFlags = new Set([...`${known},${bool}`.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]!));
  const tools = new Set([...read('bin/mcp-tools.mjs').matchAll(/^ {4}name: '([a-z_]+)',$/gm)].map((m) => m[1]!));

  it('found the CLI subcommands, flags and MCP tools to check against', () => {
    for (const c of ['validate', 'check', 'run', 'compare', 'schema', 'build', 'import', 'assets', 'models']) expect(subcommands.has(c), c).toBe(true);
    for (const f of ['seeds', 'warmup', 'strict', 'models', 'conveyor-layer', 'list-layers', 'ids', 'units', 'up', 'scenario']) expect(cliFlags.has(f), f).toBe(true);
    expect(tools.size).toBeGreaterThanOrEqual(14);
  });

  for (const doc of DOCS) {
    it(`${doc}: npm scripts, node/npx targets, CLI subcommands and flags exist`, () => {
      for (const line of commands(doc)) {
        for (const m of line.matchAll(/npm run ([\w:-]+)/g)) expect(pkg.scripts[m[1]!], `${doc}: npm run ${m[1]}`).toBeDefined();
        for (const m of line.matchAll(/(?:node|python3?|-P|npx vitest run)\s+(?:-I\s+)?([\w.${}/-]+\.(?:mjs|js|py|ts))/g)) if (!m[1]!.startsWith('/path/to/')) expect(pathExists(m[1]!, doc), `${doc}: ${m[1]} (in "${line}")`).toBe(true);
        for (const m of line.matchAll(/npx -y -p openflow3d@latest (openflow3d[\w-]*)|npx -p openflow3d@latest (openflow3d[\w-]*)/g)) expect(pkg.bin[m[1] ?? m[2]!], `${doc}: bin ${m[1] ?? m[2]}`).toBeDefined();
        const cli = /(?:node bin\/openflow3d\.mjs|npx -p openflow3d@latest openflow3d|^openflow3d)\s+([a-z]+)(.*)$/.exec(line);
        if (cli && !cli[1]!.startsWith('-')) {
          expect(subcommands.has(cli[1]!), `${doc}: openflow3d ${cli[1]} (in "${line}")`).toBe(true);
          for (const f of cli[2]!.matchAll(/\s--([a-z0-9-]+)/g)) expect(cliFlags.has(f[1]!), `${doc}: openflow3d ${cli[1]} --${f[1]} (in "${line}")`).toBe(true);
        }
        // A helper script's flags must appear in its source.
        const script = /(?:node|python3?|-P)\s+(?:-I\s+)?([\w.${}/-]+\/scripts\/[\w-]+\.(?:mjs|py)|scripts\/[\w-]+\.(?:mjs|py))(.*)$/.exec(line);
        if (script && pathExists(script[1]!, doc)) {
          const p = [script[1]!, join(skillDir(doc) ?? '', script[1]!), join(skillDir(doc) ?? '', script[1]!.replace(/^\$\{CLAUDE_SKILL_DIR\}\//, ''))].find((x) => existsSync(at(x)) && statSync(at(x)).isFile());
          if (p) {
            const src = read(p);
            for (const f of script[2]!.matchAll(/\s(--[a-z0-9-]+)/g)) expect(src.includes(`'${f[1]}'`) || src.includes(`"${f[1]}"`), `${doc}: ${p} has no option ${f[1]} (in "${line}")`).toBe(true);
          }
        }
      }
    });

    it(`${doc}: linked and mentioned files exist`, () => {
      const text = read(doc);
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const href = m[1]!;
        if (/^[a-z]+:/.test(href) || href.startsWith('#')) continue;
        const target = join(dirname(at(doc)), href.split('#')[0]!);
        expect(existsSync(target), `${doc}: link ${href}`).toBe(true);
      }
      const { spans, lines } = codeOf(text);
      for (const chunk of [...spans, ...lines]) {
        for (const m of chunk.matchAll(PATH_RE)) {
          const p = m[1]!;
          if (p.endsWith('/') && !existsSync(at(p)) && !pathExists(p, doc)) expect.fail(`${doc}: ${p}`);
          if (/<|\$\{(?!CLAUDE_SKILL_DIR)/.test(p)) continue;
          expect(pathExists(p, doc), `${doc}: ${p} (in "${chunk}")`).toBe(true);
        }
      }
    });

    it(`${doc}: model slots and MCP tools are real`, () => {
      const { spans, blocks } = codeOf(read(doc));
      for (const s of spans) {
        if (/^(load|node|vehicle):\S+$|^(aisle|lift|track)\.[a-z]+$/.test(s)) expect(isKnownSlot(s), `${doc}: slot ${s} (known: ${MODEL_SLOTS.join(', ')})`).toBe(true);
        if (/^[a-z]+(_[a-z]+)+$/.test(s)) expect(tools.has(s), `${doc}: MCP tool ${s}`).toBe(true);
      }
      for (const b of blocks.filter((x) => x.lang === 'json' && x.body.includes('"src"'))) {
        for (const slot of Object.keys(JSON.parse(b.body))) expect(isKnownSlot(slot), `${doc}: models.json slot ${slot}`).toBe(true);
      }
    });
  }

  it('library functions named in the harness are exported', async () => {
    const exported = new Set<string>();
    for (const sub of ['core', 'ai', 'three', 'assets', 'data']) for (const k of Object.keys(await import(`../src/${sub}/index.ts`))) exported.add(k);
    // Methods and callbacks the docs name, not exports.
    const methods = new Set(['complete', 'callsPerSimHour', 'reset', 'step', 'assign', 'lift', 'shuttle', 'outlets', 'busyTimes', 'canAccept', 'accept', 'poseOf', 'evaluate', 'make', 'decide', 'distFresh']); // distFresh: test/helpers/dist.ts
    for (const doc of DOCS) {
      const { spans, blocks } = codeOf(read(doc));
      const lines = blocks.filter((b) => b.lang !== 'python').flatMap((b) => b.body.split('\n'));
      for (const chunk of [...spans, ...lines.filter((l) => !/^\s*(#|\$|npx|node|npm|pip|python|claude|export|blender|freecadcmd|open|ls|cd|git)/.test(l))]) {
        for (const m of chunk.matchAll(/(?:^|[^.\w])(?:new\s+)?([A-Za-z]\w+)\(/g)) {
          const name = m[1]!;
          if (methods.has(name) || /^(Math|JSON|Number|String|Object|Array|import|require|print|open|super|float|int|len)$/.test(name)) continue;
          if (/^[A-Z]/.test(name) || /^[a-z]+[A-Z]/.test(name)) expect(exported.has(name), `${doc}: ${name}( is not exported by openflow3d (in "${chunk.trim()}")`).toBe(true);
        }
      }
    }
  }, 60_000);
});

describe.skipIf(!built)('agent harness: helper scripts run', () => {
  // Async, so a long script doesn't block the test worker (see helpers/spawn.ts).
  const run = async (args: string[], cwd = root, timeout?: number) => {
    const r = await runNode(args, { cwd, timeout });
    return { code: r.code as number, out: r.out + r.err };
  };
  const skill = (s: string, f: string) => at(`.claude/skills/${s}/scripts/${f}`);
  const tmp: string = mkdtempSync(join(tmpdir(), 'of3d-harness-'));

  it('build-scenario points at the cookbook, which exists, and keeps no copies of its patterns', async () => {
    expect(read('.claude/skills/build-scenario/SKILL.md')).toContain('docs/cookbook/README.md');
    expect(readdirSync(at('docs/cookbook')).filter((f: string) => f.endsWith('.json')).length).toBeGreaterThanOrEqual(9);
    expect(existsSync(at('.claude/skills/build-scenario/patterns'))).toBe(false);
  });

  it('normalize.mjs turns a millimetre Z-up model into metres, Y-up, +X, on the floor, and three.js agrees', async () => {
    // 500 wide (x), 3000 long (y), 800 high (z), in mm, Z-up, off the origin.
    writeFileSync(join(tmp, 'raw.glb'), writeGlb([boxMesh('body', [1000, 2000, 100], [1500, 5000, 900])]));
    const check = await run([skill('port-3d-models', 'normalize.mjs'), join(tmp, 'raw.glb'), '--check']);
    expect(check.out).toContain('does not stand on y = 0');
    expect(check.out).toContain('Z-up');
    const r = await run([skill('port-3d-models', 'normalize.mjs'), join(tmp, 'raw.glb'), '-o', join(tmp, 'fixed.glb'), '--units', 'mm', '--up', 'z', '--forward', 'auto', '--json']);
    expect(r.code, r.out).toBe(0);
    const res = JSON.parse(r.out);
    expect(res.sizeAfter.map((v: number) => +v.toFixed(3))).toEqual([3, 0.8, 0.5]);
    expect(res.boundsAfter.min[1]).toBeCloseTo(0, 6);
    // Re-running with no options changes nothing.
    const again = JSON.parse((await run([skill('port-3d-models', 'normalize.mjs'), join(tmp, 'fixed.glb'), '-o', join(tmp, 'again.glb'), '--json'])).out);
    expect(again.sizeAfter.map((v: number) => +v.toFixed(3))).toEqual([3, 0.8, 0.5]);

    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const { Box3, Vector3 } = await import('three');
    const bytes: Uint8Array = readFileSync(join(tmp, 'again.glb'));
    const gltf: any = await new Promise((ok, fail) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '', ok, fail));
    const box = new Box3().setFromObject(gltf.scene);
    const size = box.getSize(new Vector3());
    expect([size.x, size.y, size.z].map((v) => +v.toFixed(3))).toEqual([3, 0.8, 0.5]);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(0, 6);
    expect((box.min.z + box.max.z) / 2).toBeCloseTo(0, 6);
  }, 60_000);

  it('check-models.mjs passes the example models and names each fault in a bad models.json', async () => {
    let r = await run([skill('port-3d-models', 'check-models.mjs'), at('examples/assets/models.json')]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('models.json OK');
    writeFileSync(join(tmp, 'tote.glb'), readFileSync(at('examples/assets/tote.glb')));
    writeFileSync(
      join(tmp, 'models.json'),
      JSON.stringify({ opertor: 'tote.glb', operator: { src: 'tote.glb', animation: { clip: 'Walk' } }, 'load:tote': { src: 'tote.glb', lod: [{ distance: 40, src: 'gone.glb' }] }, 'node:mian': 'tote.glb' }),
    );
    r = await run([skill('port-3d-models', 'check-models.mjs'), join(tmp, 'models.json'), '--scenario', at('docs/cookbook/merge.json')]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('unknown slot "opertor"');
    expect(r.out).toContain('animation clip "Walk" is not in tote.glb');
    expect(r.out).toContain('gone.glb does not exist');
    expect(r.out).toContain('no node "mian"');
    expect(r.out).toContain('did you mean main?');
  }, 60_000);

  it('dxf-layers.mjs lists layers and refuses DWG and binary DXF with conversion advice', async () => {
    let r = await run([skill('import-layout', 'dxf-layers.mjs'), at('test/fixtures/dxf/r12-polyline.dxf')]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/✓ CONVEYOR\s+conveyor/);
    expect(r.out).toMatch(/✓ PICK\s+station/);
    expect(r.out).toContain('millimetres');
    r = await run([skill('import-layout', 'dxf-layers.mjs'), at('test/fixtures/dxf/right-turn.dxf'), '--conveyor-layer', '^NOPE$']);
    expect(r.out).toContain('--conveyor-layer "^(CONVEYOR)$"');
    r = await run([skill('import-layout', 'dxf-layers.mjs'), at('test/fixtures/dxf/drawing.dwg')]);
    expect(r.code).toBe(2);
    expect(r.out).toContain('ODAFileConverter');
    r = await run([skill('import-layout', 'dxf-layers.mjs'), at('test/fixtures/dxf/binary.dxf')]);
    expect(r.code).toBe(2);
  }, 60_000);

  it('decision-budget.mjs counts decisions without calling anything, and names a bad --drive id', async () => {
    let r = await run([skill('ai-experiments', 'decision-budget.mjs'), at('examples/scenarios/distribution-centre.json'), '--drive', 'forklifts', '--horizon', '1800', '--cap', '10', '--json']);
    expect(r.code, r.out).toBe(0);
    const b = JSON.parse(r.out);
    expect(b.decisions).toBeGreaterThan(0);
    expect(b.callsWithCap).toBe(Math.min(b.decisions, 5));
    r = await run([skill('ai-experiments', 'decision-budget.mjs'), at('examples/scenarios/distribution-centre.json'), '--drive', 'nope', '--horizon', '600']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('"nope"');
  }, 60_000);

  it('normalize.mjs measures a quantized (KHR_mesh_quantization) GLB as assets inspect does, and keeps it on the floor', async () => {
    const forklift = at('examples/assets/forklift.glb');
    const check = await run([skill('port-3d-models', 'normalize.mjs'), forklift, '--check', '--json']);
    expect(check.code, check.out).toBe(0);
    const c = JSON.parse(check.out);
    // assets inspect: 3.03 × 2.15 × 1.13 m (the raw quantized integers read as 99396 × 70539 × 36902).
    expect(c.sizeBefore.map((v: number) => +v.toFixed(2))).toEqual([3.03, 2.15, 1.13]);
    expect(c.advice.join(' ')).not.toMatch(/largest side/);
    const out = join(tmp, 'forklift-n.glb');
    const r = await run([skill('port-3d-models', 'normalize.mjs'), forklift, '-o', out, '--json']);
    expect(r.code, r.out).toBe(0);
    const res = JSON.parse(r.out);
    expect(res.sizeAfter.map((v: number) => +v.toFixed(2))).toEqual([3.03, 2.15, 1.13]);
    expect(res.boundsAfter.min[1]).toBeCloseTo(0, 6);
    // The library agrees about the written file: base on the floor, centred.
    const ins = await run([at('bin/openflow3d.mjs'), 'assets', 'inspect', out]);
    expect(ins.out).toMatch(/Bounds: 3\.03 × 2\.15 × 1\.13 .*from \(-1\.52, 0, -0\.56\) to \(1\.52, 2\.15, 0\.56\)/);
    // check-models measures it the same way (no "centimetres or millimetres?" warning).
    writeFileSync(join(tmp, 'q.glb'), readFileSync(forklift));
    writeFileSync(join(tmp, 'q-models.json'), JSON.stringify({ forklift: 'q.glb' }));
    const cm = await run([skill('port-3d-models', 'check-models.mjs'), join(tmp, 'q-models.json'), '--json']);
    expect(cm.out).not.toMatch(/centimetres or millimetres/);
  }, 60_000);

  it('decision-budget.mjs refuses bad numbers and a missing file with exit 1, naming the flag', async () => {
    const dc = at('examples/scenarios/distribution-centre.json');
    const bad = async (extra: string[], pattern: RegExp) => {
      const r = await run([skill('ai-experiments', 'decision-budget.mjs'), dc, '--drive', 'forklifts', '--horizon', '600', ...extra]);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(pattern);
    };
    await bad(['--cap', '-3'], /--cap must be a number of calls per simulated hour greater than 0, not "-3"/);
    await bad(['--cap', '10', '--usd-per-call', 'xyz'], /--usd-per-call must be a cost in US\$ per call, 0 or more, not "xyz"/);
    await bad(['--seed', '1.5'], /--seed must be a whole number/);
    const big = await run([skill('ai-experiments', 'decision-budget.mjs'), dc, '--drive', 'forklifts', '--horizon', '1e12']);
    expect(big.code).toBe(1);
    expect(big.out).toMatch(/--horizon must be a number of seconds greater than 0 and at most 2592000/);
    const gone = await run([skill('ai-experiments', 'decision-budget.mjs'), join(tmp, 'nope.json'), '--drive', 'forklifts']);
    expect(gone.code).toBe(1);
    expect(gone.out).toMatch(/nope\.json: no such file/);
    expect(gone.out).not.toMatch(/at .*\.mjs:\d+/); // no stack trace
  }, 60_000);

  it('dxf-layers.mjs: a missing file and a file that is not a DXF are clean errors with exit 1', async () => {
    let r = await run([skill('import-layout', 'dxf-layers.mjs'), join(tmp, 'missing.dxf')]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/missing\.dxf: no such file/);
    expect(r.out).not.toMatch(/ENOENT|at .*\.mjs:\d+/);
    writeFileSync(join(tmp, 'passwd.dxf'), 'root:x:0:0:root:/root:/bin/sh\n');
    r = await run([skill('import-layout', 'dxf-layers.mjs'), join(tmp, 'passwd.dxf')]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/is not an ASCII DXF file/);
    r = await run([skill('import-layout', 'dxf-layers.mjs'), at('test/fixtures/dxf/r12-polyline.dxf'), '--conveyor-layer', '(']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/bad layer pattern/);
  }, 60_000);

  it('the helper scripts also work when the skill folder is copied out of the repo (loader falls back to node_modules)', async () => {
    const proj = mkdtempSync(join(tmpdir(), 'of3d-proj-'));
    mkdirSync(join(proj, 'node_modules'));
    symlinkSync(root, join(proj, 'node_modules', 'openflow3d'), 'dir');
    const away = mkdtempSync(join(tmpdir(), 'of3d-skills-'));
    cpSync(at('.claude/skills/ai-experiments'), join(away, 'ai-experiments'), { recursive: true });
    const r = await run([join(away, 'ai-experiments/scripts/decision-budget.mjs'), at('examples/scenarios/distribution-centre.json'), '--drive', 'forklifts', '--horizon', '600'], proj);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/\d+ decisions in 600 s/);
    expect(relative(proj, away).startsWith('..')).toBe(true);
  }, 60_000);

  it('kpi-snapshot.mjs prints one line per example scenario, the same twice', async () => {
    // Every example scenario, twice: seconds each alone, but at load average 120 one ran past
    // runNode's default 55 s and was killed (code null). 140 s each, in a 300 s test.
    const a = await run([at('scripts/kpi-snapshot.mjs')], root, 140_000);
    expect(a.code, a.out).toBe(0);
    const n = readdirSync(at('examples/scenarios')).filter((f: string) => f.endsWith('.json')).length;
    expect(a.out.trim().split('\n')).toHaveLength(n);
    expect((await run([at('scripts/kpi-snapshot.mjs')], root, 140_000)).out).toBe(a.out);
  }, 300_000);

  it('the Python helper scripts parse (Blender, CadQuery and IfcOpenShell are not needed for this)', () => {
    const py = spawnSync('python3', ['--version'], { encoding: 'utf8' });
    if (py.status !== 0) return; // no Python on this machine
    const dir = at('.claude/skills/port-3d-models/scripts');
    for (const f of readdirSync(dir).filter((x: string) => x.endsWith('.py'))) {
      const r = spawnSync('python3', ['-I', '-c', 'import ast, sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])', join(dir, f)], { encoding: 'utf8' });
      expect(r.status, `${f}: ${r.stderr}`).toBe(0);
    }
  }, 60_000);
});
