// Live video never leaves the page, through the built library: a page built
// with `openflow3d build --cameras` carries no stream address and no live
// video code, and the camera_coverage MCP tool never repeats a stream.
// These need `npm run build` (skipped before it).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { siteCameras, siteScenario } from './helpers/cameras-site.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { readFileSync } = await mod('node:fs');
const built = distFresh();
const tools: Loose = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : {};
const page: Loose = built ? await mod(new URL('../bin/build-scene.mjs', import.meta.url).pathname) : {};

const STREAM = 'whep:https://gw.example.test/site-cam-path-77/whep';
/** The test site's cameras, each with a stream and one with an alignment. */
function withStreams() {
  const f = siteCameras();
  for (const c of f.list) c.stream = `${STREAM}/${c.id}`;
  f.list[1]!.alignment = { delay: 0.3, error: 0.6, lens: 'spec', at: '2026-12-21T10:00:00Z', points: [{ image: [10, 20], world: [1, 0, 2] }, { image: [30, 20], world: [2, 0, 2] }, { image: [30, 40], world: [2, 0, 3] }, { image: [10, 40], world: [1, 0, 3] }] };
  return f;
}

describe.skipIf(!built)('live video stays in the page (built library)', () => {
  it('a built page drops every stream address and carries no live video code', () => {
    const r = page.buildScenePage({ scenario: siteScenario(), cameras: withStreams(), includeSensitiveCameras: true });
    expect(r.html).not.toContain('site-cam-path-77');
    expect(r.html).not.toContain('"stream"');
    // The alignment (geometry, no video) is kept, so the page's camera views match the real ones.
    expect(r.html).toContain('"alignment"');
    const runtime = readFileSync(new URL('../dist/standalone/scene-cameras.js', import.meta.url), 'utf8');
    for (const s of ['RTCPeerConnection', 'x-mixed-replace', 'application/sdp', 'u_video']) expect(runtime).not.toContain(s);
  });

  it('camera_coverage never repeats a stream', async () => {
    const r = await tools.handlers.camera_coverage({ scenario: siteScenario(), cameras: withStreams() });
    const text = JSON.stringify(r);
    expect(text).not.toContain('site-cam-path-77');
    expect(text).not.toContain('whep');
  });
});
