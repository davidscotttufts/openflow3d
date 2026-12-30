// The examples gallery (scripts/build-docs.mjs) and the live pages behind it
// (scripts/build-demo.mjs): every card leads somewhere the site builds, and
// the gallery's storage, lift, plan, weather, brick, rig, extra-equipment and
// import pages say their
// data is invented, link back to the gallery and fetch nothing. The pages
// themselves are checked in a browser by hand (see the PR); this keeps their
// wiring from going stale.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateScenario } from '../src/scenario/index.js';

const root: string = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const demo = read('scripts/build-demo.mjs');
const docs = read('scripts/build-docs.mjs');

// [name, file] pairs of the demo build's page list.
const pages = [...demo.slice(demo.indexOf('const pages = ['), demo.indexOf('];', demo.indexOf('const pages = ['))).matchAll(/\['([\w-]+)', '([\w.-]+\.html)'/g)].map((m) => [m[1]!, m[2]!] as const);
const built = new Set([...pages.map(([, f]) => f), 'film.html', 'scene.html', 'distribution-centre.html']);
const gallery = docs.slice(docs.indexOf('const highlights = '), docs.indexOf('const card = '));
const cards = [...gallery.matchAll(/\['([^']+\.html[^']*)', '([^']+)', '(?:[^'\\]|\\.)*', '(?:[^'\\]|\\.)*'(, 'docs')?\]/g)].map((m) => ({ href: m[1]!, title: m[2]!, docs: !!m[3] }));
const docPages = new Set([...docs.matchAll(/\['docs\/[^']+\.md', '([\w-]+\.html)'/g)].map((m) => `docs/${m[1]}`));

const NEW = ['storage', 'lifts', 'plan2d', 'weather', 'bricks', 'rig', 'equipment-extra', 'import'];

describe('the examples gallery', () => {
  it('reads every card', () => {
    expect(cards.length).toBeGreaterThan(40);
    expect(pages.length).toBeGreaterThan(30);
  });

  it('every live card is a page the site builds, and every docs card a docs page', () => {
    for (const c of cards) {
      const file = c.href.replace(/[?#].*$/, '');
      if (c.docs) expect(docPages, `${c.title}: ${c.href}`).toContain(file);
      else expect(built, `${c.title}: ${c.href}`).toContain(file);
    }
  });

  it('the new pages are built, carded and have their sources', () => {
    for (const name of NEW) {
      expect(pages.map(([n]) => n)).toContain(name);
      expect(cards.map((c) => c.href)).toContain(`${name}.html`);
      expect(existsSync(join(root, `examples/browser/${name}.html`))).toBe(true);
      expect(existsSync(join(root, `examples/browser/${name}.ts`))).toBe(true);
    }
  });

  it.each(NEW)('%s says its data is invented, links back and fetches nothing', (name) => {
    const html = read(`examples/browser/${name}.html`);
    const ts = read(`examples/browser/${name}.ts`);
    expect(html).toContain('/*__DEMO__*/');
    expect(html).toMatch(/<html lang="en">/);
    expect(html).toMatch(/invented data/);
    expect(html).toContain('href="gallery.html"');
    // No network: no fetch, no remote script, style, image or font.
    expect(ts).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|import\(['"]https?:/);
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)="https?:/);
  });
});

describe('the storage page variant made in the page', () => {
  it('buffers in the rack line with telescopic arms validate', () => {
    const s = JSON.parse(read('docs/cookbook/storage-aisle.json'));
    Object.assign(s.nodes[0], { bufferBeside: 0.85, shuttle: { armSpeed: 1 } });
    s.demand[0].rate = 200;
    expect(validateScenario(s)).toEqual([]);
  });

  it('a lift for two totes, fed at the lift, validates', () => {
    const s = JSON.parse(read('docs/cookbook/storage-aisle.json'));
    Object.assign(s.nodes[0], { liftLoads: 2, feedX: -0.8 });
    const track = (id: string) => s.nodes.find((n: { id: string }) => n.id === id);
    track('out').path.start[0] = -4.0;
    track('out').path.segments[0].straight = 2.6;
    track('back').path.segments[0].straight = 3.2;
    s.demand[0].rate = 200;
    expect(validateScenario(s)).toEqual([]);
  });
});
