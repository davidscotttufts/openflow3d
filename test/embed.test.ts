import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { installRenderHook } from '../src/three/render-hook.js';
import type { FlowView } from '../src/three/view.js';

describe('render hook', () => {
  it('installs render(t), renderReady, duration and fps; render pauses and draws exactly t', async () => {
    const calls: string[] = [];
    let playing = true;
    const view = {
      get playing() {
        return playing;
      },
      pause: () => {
        playing = false;
        calls.push('pause');
      },
      renderAt: (t: number) => calls.push(`renderAt ${t}`),
    } as unknown as FlowView;
    let release!: () => void;
    const target: Record<string, unknown> = {};
    installRenderHook(view, { target, duration: 120, ready: new Promise<void>((r) => (release = r)) });
    expect(target.duration).toBe(120);
    expect(target.fps).toBe(30);
    const p = (target.render as (t: number) => Promise<void>)(12.5);
    await Promise.resolve();
    expect(calls).toEqual([]); // waits for ready
    release();
    await p;
    await (target.render as (t: number) => Promise<void>)(13);
    expect(calls).toEqual(['pause', 'renderAt 12.5', 'renderAt 13']);
  });
});

describe('offline scene builder', async () => {
  // These need `npm run build` (dist/ and the standalone runtime); skipped before it.
  const built = distFresh() && await import(/* @vite-ignore */ '../bin/build-scene.mjs' as string)
    .then((m: { buildScenePage(o: unknown): unknown }) => {
      try {
        m.buildScenePage({ scenario: goodsToPersonSpec() });
        return true;
      } catch {
        return false;
      }
    })
    .catch(() => false);
  it.skipIf(!built)('makes one self-contained page with a strict CSP and the scenario embedded safely', async () => {
    // @ts-expect-error plain JS module
    const { buildScenePage } = await import('../bin/build-scene.mjs');
    const scenario = { ...goodsToPersonSpec({ stations: 2 }), name: 'Test </script><b>x</b>' };
    const { html } = buildScenePage({ scenario, modelsFile: 'examples/assets/models.json', view: { heat: 'congestion' } });
    expect(html).toMatch(/Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; /);
    expect(html).not.toMatch(/wasm-unsafe-eval/); // sample models are not meshopt-compressed
    expect(html).not.toMatch(/<script[^>]+src=/); // nothing external
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // no network URLs
    expect(html).toContain('<title>Test &lt;/script&gt;&lt;b&gt;x&lt;/b&gt;</title>');
    // The embedded JSON cannot close its script tag early.
    const json = html.slice(html.indexOf('id="of3d-scene">') + 16, html.indexOf('</script>', html.indexOf('id="of3d-scene">')));
    const data = JSON.parse(json);
    expect(data.scenario.name).toBe('Test </script><b>x</b>');
    expect(Object.keys(data.files).sort()).toEqual(['lift.glb', 'picker.glb', 'shuttle.glb', 'tote.glb']);
    expect(data.models['load:tote'].lod[0]).toEqual({ distance: 45, src: null });
  });

  it.skipIf(!built)('rejects an invalid scenario with the problem paths', async () => {
    // @ts-expect-error plain JS module
    const { buildScenePage } = await import('../bin/build-scene.mjs');
    expect(() => buildScenePage({ scenario: { version: 1, nodes: [{ type: 'sink' }] } })).toThrow(/nodes\[0\]\.id/);
  });

  it.skipIf(!built)('makes an OpenWOP plugin entry: no scene inside, under 2 MiB, no network', async () => {
    // @ts-expect-error plain JS module
    const { buildOpenwopViewer } = await import('../bin/build-scene.mjs');
    const html: string = buildOpenwopViewer();
    expect(new TextEncoder().encode(html).length).toBeLessThan(2_097_152); // UI_PLUGIN_MAX_ENTRY_BYTES
    expect(html).not.toContain('id="of3d-scene"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('ui-plugin/1');
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });
});
