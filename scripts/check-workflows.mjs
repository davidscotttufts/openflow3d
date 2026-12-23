#!/usr/bin/env node
// Checks the GitHub Actions workflows in .github/workflows, with no
// dependency: a small YAML reader for the subset workflows use (block maps and
// lists, flow lists and maps, quoted and plain scalars, `|` and `>` blocks,
// comments), then two kinds of check.
//
// 1. Sanity and hardening, for every workflow: the file parses, it has `on`
//    and `jobs`, a top-level `permissions` block with known scopes and levels
//    (no `write-all`), each job runs somewhere and each step either `uses` or
//    `run`s, `needs` names jobs that exist, every action is pinned to a full
//    commit SHA with the version in a comment, there is no
//    `pull_request_target` trigger, and no `run` script pastes text an outsider
//    controls (an issue or pull request title, a branch name) into the shell.
// 2. Release evidence: the npm publish job publishes with `--provenance` and
//    has `id-token: write`, writes the SBOM before it publishes, a later job
//    attaches the SBOM to the GitHub release, and CI makes the SBOM and runs
//    this check on every pull request.
//
//   node scripts/check-workflows.mjs            check .github/workflows/*.yml
//   node scripts/check-workflows.mjs a.yml ...  check these files
//
// Exits 1 and lists the problems if there are any.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- YAML reader

/** Removes a trailing comment (a `#` at the start or after a space, outside quotes). */
function stripComment(s) {
  let q = null;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (q) {
      if (q === '"' && c === '\\') k++;
      else if (c === q) {
        if (q === "'" && s[k + 1] === "'") k++;
        else q = null;
      }
      continue;
    }
    if ((c === "'" || c === '"') && (k === 0 || /[\s:[{,-]/.test(s[k - 1]))) q = c;
    else if (c === '#' && (k === 0 || /\s/.test(s[k - 1]))) return s.slice(0, k).trimEnd();
  }
  return s.trimEnd();
}

/** Splits a flow list or map body on top-level commas. */
function splitFlow(body, n) {
  const parts = [];
  let depth = 0;
  let q = null;
  let start = 0;
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (q) {
      if (q === '"' && c === '\\') k++;
      else if (c === q) {
        if (q === "'" && body[k + 1] === "'") k++;
        else q = null;
      }
    } else if (c === "'" || c === '"') q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(start, k));
      start = k + 1;
    }
  }
  if (q || depth !== 0) throw new Error(`line ${n + 1}: unclosed quote or bracket in a flow collection`);
  const last = body.slice(start);
  if (last.trim() !== '' || parts.length) parts.push(last);
  return parts.map((p) => p.trim()).filter((p, i, all) => p !== '' || i < all.length - 1);
}

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{}&*!|>%@`-][^:#]*?|-[^\s:#][^:#]*?)\s*:(?:\s+(.*)|\s*)$/;

function unquoteKey(k) {
  if (k.startsWith('"')) return JSON.parse(k);
  if (k.startsWith("'")) return k.slice(1, -1).replace(/''/g, "'");
  return k;
}

function scalar(s, n) {
  s = s.trim();
  if (s.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(s)) throw new Error(`line ${n + 1}: bad single-quoted string: ${s}`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(s)) throw new Error(`line ${n + 1}: bad double-quoted string: ${s}`);
    try {
      return JSON.parse(s.replace(/\\'/g, "'"));
    } catch {
      throw new Error(`line ${n + 1}: bad escape in a double-quoted string: ${s}`);
    }
  }
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) throw new Error(`line ${n + 1}: a flow list must end on its line: ${s}`);
    return splitFlow(s.slice(1, -1), n).map((p) => scalar(p, n));
  }
  if (s.startsWith('{')) {
    if (!s.endsWith('}')) throw new Error(`line ${n + 1}: a flow map must end on its line: ${s}`);
    const out = {};
    for (const p of splitFlow(s.slice(1, -1), n)) {
      const m = KEY.exec(p);
      if (!m) throw new Error(`line ${n + 1}: not a key: value pair in a flow map: ${p}`);
      Object.defineProperty(out, unquoteKey(m[1]), { value: m[2] === undefined ? null : scalar(m[2], n), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  if (/^[&*!%@`]/.test(s)) throw new Error(`line ${n + 1}: anchors, aliases, tags and reserved characters are not supported: ${s}`);
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

/**
 * Parses the YAML subset GitHub workflows use. Keys stay strings (so `on` is
 * "on", not true). Throws an Error naming the line for anything else.
 */
export function parseYaml(text) {
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const lines = raw.map((r, n) => {
    if (/\t/.test(r.match(/^\s*/)[0])) throw new Error(`line ${n + 1}: tab in indentation`);
    const text = stripComment(r);
    return { ind: r.length - r.trimStart().length, text: text.trim(), n };
  });
  let i = 0;
  const skip = () => {
    while (i < lines.length && lines[i].text === '') i++;
  };
  const isItem = (t) => t === '-' || t.startsWith('- ');

  function node(minInd) {
    skip();
    if (i >= lines.length || lines[i].ind < minInd) return null;
    return isItem(lines[i].text) ? seq(lines[i].ind) : map(lines[i].ind);
  }

  function block(ind, header, n) {
    const fold = header[0] === '>';
    const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
    const body = [];
    let contentInd = -1;
    while (i < raw.length) {
      const r = raw[i];
      if (r.trim() === '') {
        body.push('');
        i++;
        continue;
      }
      const ri = r.length - r.trimStart().length;
      if (ri <= ind) break;
      if (contentInd < 0) contentInd = ri;
      if (ri < contentInd) throw new Error(`line ${i + 1}: block text indented less than its first line`);
      body.push(r.slice(contentInd));
      i++;
    }
    while (body.length && body[body.length - 1] === '' && chomp !== 'keep') body.pop();
    if (contentInd < 0) throw new Error(`line ${n + 1}: empty block scalar`);
    const textOut = fold ? body.join('\n').replace(/([^\n])\n(?=[^\n ])/g, '$1 ') : body.join('\n');
    return chomp === 'strip' ? textOut : `${textOut}\n`;
  }

  function value(rest, ind, n) {
    if (rest === undefined || rest === '') {
      skip();
      // A list may sit at the same indent as its key.
      if (i < lines.length && lines[i].ind === ind && isItem(lines[i].text)) return seq(ind);
      return node(ind + 1);
    }
    if (/^[|>][+-]?$/.test(rest)) {
      i++;
      return block(ind, rest, n);
    }
    i++;
    return scalar(rest, n);
  }

  function map(ind) {
    const out = {};
    for (;;) {
      skip();
      if (i >= lines.length) break;
      const L = lines[i];
      if (L.ind < ind) break;
      if (L.ind > ind) throw new Error(`line ${L.n + 1}: unexpected indentation`);
      if (isItem(L.text)) break;
      const m = KEY.exec(L.text);
      if (!m) throw new Error(`line ${L.n + 1}: expected "key: value": ${L.text}`);
      const key = unquoteKey(m[1]);
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`line ${L.n + 1}: duplicate key "${key}"`);
      const rest = m[2];
      if (rest === undefined || rest === '') i++;
      Object.defineProperty(out, key, { value: value(rest === undefined || rest === '' ? '' : rest, ind, L.n), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }

  function seq(ind) {
    const out = [];
    for (;;) {
      skip();
      if (i >= lines.length) break;
      const L = lines[i];
      if (L.ind < ind) break;
      if (L.ind > ind) throw new Error(`line ${L.n + 1}: unexpected indentation`);
      if (!isItem(L.text)) break;
      const content = L.text === '-' ? '' : L.text.slice(2).trimStart();
      if (content === '') {
        i++;
        out.push(node(ind + 1));
      } else if (isItem(content) || KEY.test(content)) {
        // "- key: value" (or "- - x"): the item is a map (or list) at the column of its content.
        const col = ind + (L.text.length - content.length);
        lines[i] = { ind: col, text: content, n: L.n };
        out.push(isItem(content) ? seq(col) : map(col));
      } else {
        i++;
        out.push(scalar(content, L.n));
      }
    }
    return out;
  }

  const doc = node(0);
  skip();
  if (i < lines.length) throw new Error(`line ${lines[i].n + 1}: unexpected indentation`);
  return doc;
}

// ---------------------------------------------------------------- checks

const SCOPES = new Set(['actions', 'attestations', 'checks', 'contents', 'deployments', 'discussions', 'id-token', 'issues', 'models', 'packages', 'pages', 'pull-requests', 'repository-projects', 'security-events', 'statuses']);
const LEVELS = new Set(['read', 'write', 'none']);
const STEP_KEYS = new Set(['id', 'if', 'name', 'uses', 'run', 'with', 'env', 'shell', 'working-directory', 'continue-on-error', 'timeout-minutes']);
const SHA_PIN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/[^@\s]+)?@[0-9a-f]{40}$/;
// Text from the event that whoever opens an issue, pull request or comment writes.
const UNTRUSTED = /\$\{\{\s*(github\.head_ref|github\.event\.(issue|pull_request|comment|review|review_comment|discussion|head_commit|commits|pages)[\w.*[\]]*\.(title|body|message|name|ref|label|email|page_name|head_ref|default_branch))\s*\}\}/;

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

function checkPermissions(where, p, problems) {
  if (typeof p === 'string') {
    if (p === 'write-all') problems.push(`${where}: permissions: write-all grants every scope; list the scopes it needs`);
    else if (p !== 'read-all' && p !== '{}') problems.push(`${where}: permissions: "${p}" is not read-all or a map of scopes`);
    return;
  }
  if (!isObj(p)) return problems.push(`${where}: permissions must be a map of scope: read|write|none`);
  for (const [k, v] of Object.entries(p)) {
    if (!SCOPES.has(k)) problems.push(`${where}: unknown permission scope "${k}"`);
    if (!LEVELS.has(v)) problems.push(`${where}: permission ${k} is "${v}", not read, write or none`);
  }
}

/** The `uses:` references in the raw text, with the comment on their line. */
function rawUses(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, n) => {
    const m = /^\s*(?:-\s+)?uses:\s*(['"]?)([^'"\s#]+)\1\s*(#.*)?$/.exec(line);
    if (m) out.push({ ref: m[2], comment: (m[3] ?? '').slice(1).trim(), line: n + 1 });
  });
  return out;
}

/**
 * Sanity and hardening problems of one workflow file, as strings
 * ("ci.yml: ..."). An empty list means it passed.
 */
export function lintWorkflow(file, text) {
  const problems = [];
  let wf;
  try {
    wf = parseYaml(text);
  } catch (e) {
    return [`${file}: does not parse: ${e.message}`];
  }
  if (!isObj(wf)) return [`${file}: the top level is not a map`];
  const on = wf.on;
  if (on === undefined || on === null) problems.push(`${file}: no "on" triggers`);
  const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : isObj(on) ? Object.keys(on) : [];
  if (triggers.includes('pull_request_target'))
    problems.push(`${file}: pull_request_target runs with write access and secrets on code from forks; use pull_request`);
  if (wf.permissions === undefined) problems.push(`${file}: no top-level permissions block; add one with the least each job needs (contents: read)`);
  else {
    checkPermissions(`${file}`, wf.permissions, problems);
    if (isObj(wf.permissions))
      for (const [k, v] of Object.entries(wf.permissions))
        if (v === 'write') problems.push(`${file}: top-level permissions give ${k}: write to every job; give it only to the job that needs it`);
  }
  if (!isObj(wf.jobs) || !Object.keys(wf.jobs).length) {
    problems.push(`${file}: no jobs`);
    return problems;
  }
  for (const [id, job] of Object.entries(wf.jobs)) {
    const where = `${file}: job ${id}`;
    if (!isObj(job)) {
      problems.push(`${where}: is not a map`);
      continue;
    }
    if (job.permissions !== undefined) checkPermissions(where, job.permissions, problems);
    for (const need of [job.needs ?? []].flat()) if (!(need in wf.jobs)) problems.push(`${where}: needs "${need}", which is not a job here`);
    if (job.uses !== undefined) {
      if (typeof job.uses !== 'string' || (!job.uses.startsWith('./') && !SHA_PIN.test(job.uses))) problems.push(`${where}: reusable workflow "${job.uses}" is not pinned to a full commit SHA`);
      continue;
    }
    if (job['runs-on'] === undefined) problems.push(`${where}: no runs-on`);
    if (!Array.isArray(job.steps) || !job.steps.length) {
      problems.push(`${where}: no steps`);
      continue;
    }
    job.steps.forEach((step, k) => {
      const at = `${where}, step ${k + 1}${isObj(step) && step.name ? ` (${step.name})` : ''}`;
      if (!isObj(step)) return problems.push(`${at}: is not a map`);
      for (const key of Object.keys(step)) if (!STEP_KEYS.has(key)) problems.push(`${at}: unknown step key "${key}"`);
      const hasUses = step.uses !== undefined;
      const hasRun = step.run !== undefined;
      if (hasUses === hasRun) problems.push(`${at}: needs exactly one of "uses" and "run"`);
      if (hasUses) {
        const u = String(step.uses);
        if (u.startsWith('docker://')) {
          if (!/@sha256:[0-9a-f]{64}$/.test(u)) problems.push(`${at}: docker image "${u}" is not pinned to a sha256 digest`);
        } else if (!u.startsWith('./') && !SHA_PIN.test(u)) problems.push(`${at}: action "${u}" is not pinned to a full commit SHA`);
      }
      if (hasRun) {
        if (typeof step.run !== 'string' || !step.run.trim()) problems.push(`${at}: empty run`);
        else {
          const m = UNTRUSTED.exec(step.run);
          if (m) problems.push(`${at}: run pastes \${{ ${m[1]} }} into the shell; pass it through env instead`);
        }
      }
    });
  }
  for (const u of rawUses(text))
    if (SHA_PIN.test(u.ref) && !/^v\d/.test(u.comment)) problems.push(`${file}: line ${u.line}: pinned action ${u.ref.split('@')[0]} has no "# vX.Y.Z" comment saying which version the SHA is`);
  return problems;
}

const stepsOf = (job) => (isObj(job) && Array.isArray(job.steps) ? job.steps.filter(isObj) : []);
const runs = (job) => stepsOf(job).map((s) => (typeof s.run === 'string' ? s.run : ''));
const perm = (wf, job, scope) => {
  const p = isObj(job) && job.permissions !== undefined ? job.permissions : wf.permissions;
  if (p === 'write-all') return 'write';
  if (p === 'read-all') return scope === 'id-token' ? 'none' : 'read';
  return isObj(p) ? (p[scope] ?? 'none') : 'none';
};
const SBOM_CMD = /node\s+scripts\/sbom\.mjs\b/;

/**
 * Release-evidence problems across the workflows, given as { 'publish.yml': text, ... }.
 * An empty list means the npm publish keeps its provenance and SBOM, and CI
 * checks both on every pull request.
 */
export function checkEvidence(files) {
  const problems = [];
  const parsed = {};
  for (const [f, text] of Object.entries(files)) {
    try {
      parsed[f] = parseYaml(text);
    } catch {
      /* lintWorkflow reports it */
    }
  }
  // The job that runs `npm publish`.
  const publishers = [];
  for (const [f, wf] of Object.entries(parsed))
    for (const [id, job] of Object.entries(isObj(wf?.jobs) ? wf.jobs : {})) if (runs(job).some((r) => /\bnpm\s+publish\b/.test(r))) publishers.push({ f, wf, id, job });
  if (!publishers.length) problems.push('no workflow job runs npm publish');
  for (const { f, wf, id, job } of publishers) {
    const where = `${f}: job ${id}`;
    const steps = stepsOf(job);
    const pubAt = steps.findIndex((s) => typeof s.run === 'string' && /\bnpm\s+publish\b/.test(s.run));
    for (const cmd of runs(job).join('\n').match(/\bnpm\s+publish\b[^\n]*/g) ?? [])
      if (!/(^|\s)--provenance(\s|$)/.test(cmd)) problems.push(`${where}: "${cmd.trim()}" has no --provenance`);
    if (perm(wf, job, 'id-token') !== 'write') problems.push(`${where}: needs permissions id-token: write for npm provenance and trusted publishing`);
    if (perm(wf, job, 'contents') === 'write') problems.push(`${where}: has contents: write; the publish job needs only read (attach release files in a separate job)`);
    const sbomAt = steps.findIndex((s) => typeof s.run === 'string' && SBOM_CMD.test(s.run));
    if (sbomAt < 0) problems.push(`${where}: no step makes the SBOM (node scripts/sbom.mjs)`);
    else if (sbomAt > pubAt) problems.push(`${where}: the SBOM is made after npm publish; make it first, so a package that cannot be described is not published`);
    // A later job attaches the SBOM to the GitHub release.
    const attach = Object.entries(wf.jobs).find(([, j]) => runs(j).some((r) => /\bgh\s+release\s+upload\b[^\n]*\.cdx\.json/.test(r)));
    if (!attach) problems.push(`${f}: no job attaches the SBOM (*.cdx.json) to the GitHub release with gh release upload`);
    else {
      const [aid, aj] = attach;
      if (![aj.needs ?? []].flat().includes(id)) problems.push(`${f}: job ${aid} attaches the SBOM but does not need ${id}`);
      if (perm(wf, aj, 'contents') !== 'write') problems.push(`${f}: job ${aid} needs permissions contents: write to attach the SBOM`);
      if (perm(wf, aj, 'id-token') === 'write') problems.push(`${f}: job ${aid} has id-token: write, which only the publish job needs`);
    }
    // A job that signs an attestation (actions/attest-build-provenance) may hold
    // id-token and attestations writes, but never contents: write.
    for (const [sid, sj] of Object.entries(wf.jobs))
      if (stepsOf(sj).some((st) => typeof st.uses === 'string' && st.uses.startsWith('actions/attest-build-provenance@')) && perm(wf, sj, 'contents') === 'write')
        problems.push(`${f}: job ${sid} signs an attestation and has contents: write; attach release files in a separate job`);
  }
  // CI makes the SBOM and runs this check on every pull request.
  const ci = Object.entries(parsed).filter(([, wf]) => {
    const on = wf?.on;
    return isObj(on) ? 'pull_request' in on : on === 'pull_request' || (Array.isArray(on) && on.includes('pull_request'));
  });
  const ciRuns = ci.flatMap(([, wf]) => Object.values(isObj(wf.jobs) ? wf.jobs : {}).flatMap(runs));
  if (!ci.length) problems.push('no workflow runs on pull_request');
  if (!ciRuns.some((r) => SBOM_CMD.test(r))) problems.push('no pull_request workflow makes the SBOM (node scripts/sbom.mjs), so a change that breaks it would go unnoticed until a release');
  if (!ciRuns.some((r) => /node\s+scripts\/check-workflows\.mjs\b/.test(r))) problems.push('no pull_request workflow runs node scripts/check-workflows.mjs');
  return problems;
}

/** All problems of the given workflow files ({ name: text }). */
export function checkWorkflows(files) {
  return [...Object.entries(files).flatMap(([f, t]) => lintWorkflow(f, t)), ...checkEvidence(files)];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dir = join(root, '.github/workflows');
  const paths = process.argv.length > 2 ? process.argv.slice(2) : readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => join(dir, f));
  const files = Object.fromEntries(paths.map((p) => [basename(p), readFileSync(p, 'utf8')]));
  const problems = checkWorkflows(files);
  if (problems.length) {
    console.error(`check-workflows: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`check-workflows: ${paths.length} workflows ok (parsed, least-privilege permissions, actions pinned by SHA, npm provenance and SBOM in place)`);
}
