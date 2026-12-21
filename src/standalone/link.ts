// Scene links: a scenario packed into the fragment of a link to the hosted
// viewer page (view.html), so any host with a browser can show the real engine.
// Shared by the MCP server (encodes, in Node) and the viewer (decodes, in the
// browser). No dependencies: Node 20.16+ and browsers have CompressionStream.
//
// Format s1:  <viewer>#s1=<data>&v=<engine version>
//   data = base64url (no padding) of deflate-raw of the UTF-8 JSON {"t": title, "s": scenario}
// Format s2 is for a scenario with an operations file: the same, with "o": operations.
// A viewer from before s2 refuses it by name, rather than play the scenario without its operations.
// The fragment is never sent to the server that hosts the viewer.
import { overLinkBudget } from './budget.js';

export { LINK_BUDGET, type SceneWork, sceneWork, overLinkBudget } from './budget.js';

/** The hosted viewer (GitHub Pages, built by scripts/build-demo.mjs). */
export const VIEWER_URL = 'https://davidscotttufts.github.io/openflow3d/view.html';

/** Caps, shared by the encoder (refuses to make bigger links) and the decoder (refuses bigger input). */
export const LINK_LIMITS = {
  /** Characters of the fragment's data. */
  maxData: 32_768,
  /** Bytes of JSON once inflated (a deflate bomb stops here). */
  maxJson: 1_048_576,
  /** Characters of the title. */
  maxTitle: 200,
};

export type LinkErrorCode = 'empty' | 'format' | 'newer-format' | 'too-large' | 'encoding' | 'inflate' | 'json' | 'shape' | 'over-budget';


/** Why a link could not be made or read; `code` says which check refused it. */
export class LinkError extends Error {
  constructor(
    readonly code: LinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LinkError';
  }
}

/** What a link carries. */
export interface SceneLink {
  title: string;
  scenario: { version: unknown; nodes: unknown[]; [k: string]: unknown };
  /** The operations file the scenario is run with (a link of format s2). */
  operations?: Record<string, unknown>;
  /** The engine version that made the link, if it said. */
  version?: string;
}

const VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
const DATA_RE = /^[A-Za-z0-9_-]+$/;
// Only "__proto__" is refused: JSON.parse makes it an own key, but code that
// copies objects by assignment would set a prototype with it. "constructor" and
// "prototype" are valid ids (a waypoint may be called that) and plain own keys
// here; the encoder refuses exactly what the decoder refuses.
const FORBIDDEN = '__proto__';

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(data: string): Uint8Array {
  const b64 = data.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (data.length % 4)) % 4);
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Read a stream to its end, refusing more than `max` bytes. */
async function readCapped(stream: ReadableStream<Uint8Array>, max: number, over: () => Error): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel().catch(() => {});
      throw over();
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function through(bytes: Uint8Array, t: CompressionStream | DecompressionStream, max: number, over: () => Error): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  return readCapped(source.pipeThrough(t as unknown as ReadableWritablePair<Uint8Array, Uint8Array>), max, over);
}

/** The first `max` UTF-16 units of a text, one fewer when the cut would split a surrogate pair (an emoji). */
function cutText(s: string, max: number): string {
  const cut = s.slice(0, max);
  return cut.length === max && /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * The fragment (without "#") for a scene: format s1, or s2 with operations, and the engine version.
 * Throws LinkError 'too-large' when the link would pass LINK_LIMITS,
 * 'over-budget' when the viewer would refuse the scene (LINK_BUDGET), 'json'
 * for a "__proto__" key (which the decoder refuses) and
 * 'shape' when `scenario` is not a scenario object or `operations` not an object.
 */
export async function encodeSceneLink(scene: { title?: string; scenario: object; operations?: object }, version: string): Promise<string> {
  const sc = scene?.scenario as { version?: unknown; nodes?: unknown } | null | undefined;
  if (!sc || typeof sc !== 'object' || Array.isArray(sc) || !Object.hasOwn(sc, 'version') || !Array.isArray(sc.nodes))
    throw new LinkError('shape', 'A link carries a scenario: an object with "version" and a "nodes" list.');
  const ops = scene.operations;
  if (ops !== undefined && !isObj(ops)) throw new LinkError('shape', 'The operations of a link must be an object.');
  const heavy = overLinkBudget(sc, undefined, ops);
  if (heavy) throw new LinkError('over-budget', heavy);
  if (!VERSION_RE.test(version)) throw new LinkError('format', `version must be 1 to 32 letters, digits, ".", "+" or "-", got ${JSON.stringify(version)}`);
  // At most maxTitle UTF-16 units (what the decoder checks), never cut inside a character such as an emoji.
  const title = cutText(String(scene.title ?? ''), LINK_LIMITS.maxTitle);
  const json = new TextEncoder().encode(
    JSON.stringify({ t: title, s: scene.scenario, o: ops }, function (k, v) {
      // Own keys only (JSON.stringify never sees an inherited one): the same rule as the decoder.
      if (k === FORBIDDEN && Object.hasOwn(this, k)) throw new LinkError('json', `The scenario has a "${k}" key, which a link may never carry.`);
      return v;
    }),
  );
  if (json.length > LINK_LIMITS.maxJson) throw new LinkError('too-large', `The scenario is ${Math.ceil(json.length / 1024)} KiB of JSON, over the ${LINK_LIMITS.maxJson / 1024} KiB a link may carry.`);
  const packed = await through(json, new CompressionStream('deflate-raw'), Infinity, () => new Error('unreachable'));
  const data = toBase64Url(packed);
  if (data.length > LINK_LIMITS.maxData) throw new LinkError('too-large', `The scenario packs to ${data.length} characters, over the ${LINK_LIMITS.maxData} a link may carry.`);
  return `${ops ? 's2' : 's1'}=${data}&v=${version}`;
}

/** A full link to the hosted viewer for a scene. */
export async function sceneLink(scene: { title?: string; scenario: object; operations?: object }, version: string, viewer = VIEWER_URL): Promise<string> {
  return `${viewer}#${await encodeSceneLink(scene, version)}`;
}

/**
 * Read a link's fragment (with or without "#"). Checks, in order: the format,
 * the size of the data, its characters, the inflated size, the JSON (no
 * __proto__ keys; constructor and prototype are ordinary keys) and its shape.
 * Throws LinkError.
 * The files themselves are not validated here: call validateScenario (and validateOperations).
 */
export async function decodeSceneLink(fragment: string): Promise<SceneLink> {
  const hash = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (!hash) throw new LinkError('empty', 'This link carries no scenario.');
  if (hash.length > LINK_LIMITS.maxData + 64) throw new LinkError('too-large', `The link is ${hash.length} characters long, over the ${LINK_LIMITS.maxData} a scenario link may carry.`);
  const fields = new Map<string, string>();
  for (const part of hash.split('&')) {
    const eq = part.indexOf('=');
    const key = eq < 0 ? part : part.slice(0, eq);
    if (fields.has(key)) throw new LinkError('format', `The link names "${key.slice(0, 16)}" twice.`);
    fields.set(key, eq < 0 ? '' : part.slice(eq + 1));
  }
  const format = fields.has('s2') ? 's2' : 's1';
  const data = fields.get(format);
  if (data === undefined) {
    const other = [...fields.keys()].find((k) => /^s[0-9]{1,3}$/.test(k));
    if (other) throw new LinkError('newer-format', `This link uses scene format ${other}, which this viewer does not know: it was made by a newer openflow3d. Open it in a newer viewer.`);
    throw new LinkError('format', 'This is not an openflow3d scene link (it has no s1 or s2 scenario).');
  }
  for (const k of fields.keys()) if (k !== format && k !== 'v') throw new LinkError('format', `The link has a field this viewer does not know: "${k.slice(0, 16)}".`);
  const version = fields.get('v');
  if (version !== undefined && !VERSION_RE.test(version)) throw new LinkError('format', 'The link names its openflow3d version in a form this viewer does not know.');
  if (!data || !DATA_RE.test(data) || data.length % 4 === 1) throw new LinkError('encoding', 'The link\'s scenario is not valid base64url: it may have been cut short or changed when it was copied.');
  let packed: Uint8Array;
  try {
    packed = fromBase64Url(data);
  } catch {
    throw new LinkError('encoding', "The link's scenario is not valid base64url.");
  }
  let json: Uint8Array;
  try {
    json = await through(packed, new DecompressionStream('deflate-raw'), LINK_LIMITS.maxJson, () => new LinkError('too-large', `The link's scenario unpacks to more than ${LINK_LIMITS.maxJson / 1024} KiB, the most a link may carry.`));
  } catch (e) {
    if (e instanceof LinkError) throw e;
    throw new LinkError('inflate', "The link's scenario could not be unpacked: it may have been cut short or changed when it was copied.");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json), (k, v) => {
      if (k === FORBIDDEN) throw new LinkError('json', `The link's scenario has a "${k}" key, which is never allowed.`);
      return v;
    });
  } catch (e) {
    if (e instanceof LinkError) throw e;
    // Valid JSON nested deeper than the parser's stack.
    if (e instanceof RangeError) throw new LinkError('json', "The link's scenario is nested too deeply to read.");
    throw new LinkError('json', "The link's scenario is not valid JSON.");
  }
  if (!isObj(value)) throw new LinkError('shape', 'The link does not carry a scene (an object with a title and a scenario).');
  for (const k of Object.keys(value)) if (k !== 't' && k !== 's' && !(k === 'o' && format === 's2')) throw new LinkError('shape', `The link's scene has a field this viewer does not know: "${k.slice(0, 16)}".`);
  const t = value.t ?? '';
  if (typeof t !== 'string' || t.length > LINK_LIMITS.maxTitle) throw new LinkError('shape', `The link's title must be text of at most ${LINK_LIMITS.maxTitle} characters.`);
  const s = value.s;
  if (!isObj(s) || !Object.hasOwn(s, 'version') || !Array.isArray(s.nodes)) throw new LinkError('shape', 'The link does not carry a scenario (an object with "version" and a "nodes" list).');
  const o = value.o;
  if (format === 's2' && !isObj(o)) throw new LinkError('shape', 'The link does not carry the operations its format says it has.');
  return { title: t, scenario: s as SceneLink['scenario'], ...(isObj(o) ? { operations: o } : {}), ...(version !== undefined ? { version } : {}) };
}
