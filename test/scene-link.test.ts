// Scene links (src/standalone/link.ts): the s1 fragment the MCP server makes and
// the hosted viewer reads. Round trip on every example; every malformed,
// oversized, newer-format or hostile input is refused with its own code.
import { describe, expect, it } from 'vitest';
import { LINK_LIMITS, LinkError, VIEWER_URL, decodeSceneLink, encodeSceneLink, sceneLink } from '../src/standalone/link.js';
import { VERSION } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync } = await mod('node:fs');
const dir = new URL('../examples/scenarios/', import.meta.url).pathname;
const examples: [string, any][] = (readdirSync(dir) as string[]).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(dir + f, 'utf8'))]);

/** base64url of deflate-raw of a string, as the encoder packs it. */
async function pack(text: string): Promise<string> {
  const out = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  let s = '';
  for (const b of new Uint8Array(out)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function code(fragment: string): Promise<string> {
  try {
    await decodeSceneLink(fragment);
  } catch (e) {
    expect(e).toBeInstanceOf(LinkError);
    return (e as LinkError).code;
  }
  return 'ok';
}
const goods = examples.find(([f]) => f === 'goods-to-person.json')![1];

const site = JSON.parse(readFileSync(new URL('../examples/operations/truck-yard.json', import.meta.url).pathname, 'utf8'));
const operations = JSON.parse(readFileSync(new URL('../examples/operations/truck-yard-operations.json', import.meta.url).pathname, 'utf8'));

describe('scene links with an operations file (s2)', () => {
  it('round-trips both files, in a format an older viewer refuses', async () => {
    const frag = await encodeSceneLink({ title: 'Yard', scenario: site, operations }, VERSION);
    expect(frag).toMatch(/^s2=[A-Za-z0-9_-]+&v=1\./);
    expect(await decodeSceneLink(frag)).toEqual({ title: 'Yard', scenario: site, operations, version: VERSION });
  });

  it('refuses operations that are missing, not an object, in an s1 link, or beside one', async () => {
    const s = JSON.stringify(goods);
    expect(await code(`s2=${await pack(`{"t":"","s":${s}}`)}`)).toBe('shape');
    expect(await code(`s2=${await pack(`{"t":"","s":${s},"o":[]}`)}`)).toBe('shape');
    expect(await code(`s1=${await pack(`{"t":"","s":${s},"o":{}}`)}`)).toBe('shape');
    expect(await code(`s1=abcd&s2=abcd`)).toBe('format');
    expect(await code(`s2=${await pack(`{"t":"","s":${s},"o":{"__proto__":{}}}`)}`)).toBe('json');
    await expect(encodeSceneLink({ scenario: goods, operations: [] }, VERSION)).rejects.toMatchObject({ code: 'shape' });
  });

  it('counts the work the operations ask for', async () => {
    const huge = { operations: 1, orders: [{ rate: 1e6, skus: { count: 5 }, area: 'racks' }] };
    await expect(encodeSceneLink({ scenario: site, operations: huge }, VERSION)).rejects.toMatchObject({ code: 'over-budget', message: expect.stringMatching(/arrivals an hour/) });
  });
});

describe('scene links (s1)', () => {
  it('round-trips every example scenario, title and version, within the link limit', async () => {
    expect(examples.length).toBeGreaterThan(5);
    for (const [file, scenario] of examples) {
      const frag = await encodeSceneLink({ title: `${file} <b>`, scenario }, VERSION);
      expect(frag).toMatch(/^s1=[A-Za-z0-9_-]+&v=1\./);
      expect(frag.length).toBeLessThan(LINK_LIMITS.maxData);
      const back = await decodeSceneLink(`#${frag}`);
      expect(back).toEqual({ title: `${file} <b>`, scenario, version: VERSION });
    }
    const link = await sceneLink({ title: 'G', scenario: goods }, VERSION);
    expect(link.startsWith(`${VIEWER_URL}#s1=`)).toBe(true);
    expect((await decodeSceneLink(new URL(link).hash)).scenario).toEqual(goods);
    // A link without the version still reads (the version is only for the notice).
    const noVersion = (await encodeSceneLink({ scenario: goods }, VERSION)).replace(/&v=.*$/, '');
    expect(await decodeSceneLink(noVersion)).toEqual({ title: '', scenario: goods });
  });

  it('refuses malformed links, each with its own reason', async () => {
    const good = await encodeSceneLink({ title: 'G', scenario: goods }, VERSION);
    const data = good.slice(3, good.indexOf('&'));
    const cases: [string, string][] = [
      ['', 'empty'],
      ['#', 'empty'],
      ['hello', 'format'],
      [`s1=${data}&s1=${data}`, 'format'],
      [`s1=${data}&x=1`, 'format'],
      [`s1=${data}&v=<script>`, 'format'],
      ['s1=', 'encoding'],
      ['s1=a', 'encoding'],
      ['s1=ab+/', 'encoding'],
      [`s1=${data.slice(0, data.length >> 1)}`, 'inflate'], // cut short when copied
      ['s1=AAAA', 'inflate'],
      [`s1=${await pack('not json')}`, 'json'],
      [`s1=${await pack('[1,2]')}`, 'shape'],
      [`s1=${await pack('{"t":"x"}')}`, 'shape'],
      [`s1=${await pack('{"t":"x","s":{"version":1}}')}`, 'shape'],
      [`s1=${await pack('{"t":"x","s":{"nodes":[]}}')}`, 'shape'],
      [`s1=${await pack('{"t":1,"s":{"version":1,"nodes":[]}}')}`, 'shape'],
      [`s1=${await pack(`{"t":"${'x'.repeat(LINK_LIMITS.maxTitle + 1)}","s":{"version":1,"nodes":[]}}`)}`, 'shape'],
      [`s1=${await pack('{"t":"x","s":{"version":1,"nodes":[]},"models":{}}')}`, 'shape'],
      // A "__proto__" key anywhere is refused, not merged ("constructor" and "prototype" are plain keys: test/link-budget.test.ts).
      [`s1=${await pack('{"t":"x","s":{"version":1,"nodes":[{"__proto__":{"polluted":true}}]}}')}`, 'json'],
      // Bytes that are not UTF-8.
      [`s1=${btoa(String.fromCharCode(0x63, 0x60, 0x00, 0x00)).replace(/=+$/, '')}`, 'json'],
    ];
    for (const [fragment, want] of cases) expect([fragment.slice(0, 40), await code(fragment)]).toEqual([fragment.slice(0, 40), want]);
    expect(({} as any).polluted).toBeUndefined();
  });

  it('refuses oversized links and deflate bombs, and a link from a newer format', async () => {
    // Data over the cap: refused before anything is unpacked.
    expect(await code(`s1=${'A'.repeat(LINK_LIMITS.maxData + 100)}`)).toBe('too-large');
    // A few KB that unpack to over 1 MiB: stopped at the cap.
    const bomb = await pack(`{"t":"${' '.repeat(LINK_LIMITS.maxJson + 10)}"}`);
    expect(bomb.length).toBeLessThan(4000);
    expect(await code(`s1=${bomb}`)).toBe('too-large');
    // The encoder refuses what the decoder would: a scenario that does not compress.
    const bytes = crypto.getRandomValues(new Uint8Array(30_000));
    let noise = '';
    for (const b of bytes) noise += b.toString(16).padStart(2, '0');
    await expect(encodeSceneLink({ scenario: { ...goods, name: noise } }, VERSION)).rejects.toMatchObject({ code: 'too-large' });
    await expect(encodeSceneLink({ scenario: goods }, 'not a version')).rejects.toMatchObject({ code: 'format' });
    // A newer format: said so, not "malformed".
    expect(await code('s9=abc&v=9.0.0')).toBe('newer-format');
    await expect(decodeSceneLink('s3=abc')).rejects.toThrow(/made by a newer openflow3d/);
  });
});
