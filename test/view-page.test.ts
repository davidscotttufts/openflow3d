// @vitest-environment jsdom
// The hosted viewer's runtime (src/standalone/view.ts): plays a scene link,
// notices a version mismatch, and refuses malformed or hostile links with a
// message set as text (never parsed as HTML). The 3D mount is stubbed.
import { describe, expect, it, vi } from 'vitest';
import { VERSION } from '../src/core/index.js';
import { encodeSceneLink } from '../src/standalone/link.js';

const mounted: any[] = [];
vi.mock('../src/standalone/mount.js', () => ({
  mountScene: (data: unknown) => {
    mounted.push(data);
    return { dispose() {} };
  },
}));

const queue = {
  version: 1,
  name: 'Queue',
  nodes: [
    { type: 'source', id: 'in', output: 'servers', interval: { exp: 60 } },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
const boxes = () => [...document.querySelectorAll('[role=alert], [role=status]')].map((e) => [e.getAttribute('role'), e.textContent]);

describe('hosted viewer (view.html runtime)', () => {
  it('plays a link, notices another version, and refuses bad or hostile links as text', async () => {
    // On load with no fragment it says what the page is for.
    document.body.innerHTML = '<main id="view"></main>';
    const { showFromLink } = await import('../src/standalone/view.js');
    await vi.waitFor(() => expect(boxes()).toEqual([['alert', expect.stringMatching(/carried in its link.*This link has none/)]]));
    expect(mounted).toHaveLength(0);
    const fresh = () => (document.body.innerHTML = '<main id="view"></main>');

    // A good link plays, with autoplay and the link's title.
    fresh();
    expect(await showFromLink(`#${await encodeSceneLink({ title: 'Mine', scenario: queue }, VERSION)}`)).toBe('shown');
    expect(mounted.at(-1)).toEqual({ title: 'Mine', scenario: queue, view: { autoplay: true } });
    expect(boxes()).toEqual([]);
    // No title: the scenario's name.
    fresh();
    await showFromLink(`#${await encodeSceneLink({ scenario: queue }, VERSION)}`);
    expect(mounted.at(-1).title).toBe('Queue');

    // With an operations file: both are shown, and one that does not fit is refused.
    fresh();
    const operations = { operations: 1, crews: {} };
    expect(await showFromLink(`#${await encodeSceneLink({ scenario: queue, operations }, VERSION)}`)).toBe('shown');
    expect(mounted.at(-1).operations).toEqual(operations);
    const before = mounted.length;
    fresh();
    expect(await showFromLink(`#${await encodeSceneLink({ scenario: queue, operations: { operations: 1, docks: { nowhere: {} } } }, VERSION)}`)).toBe('error');
    expect(boxes()).toEqual([['alert', expect.stringMatching(/^The operations file in this link is not valid: .*nowhere/)]]);
    expect(mounted).toHaveLength(before);

    // Another engine version: it still plays, with a notice.
    fresh();
    expect(await showFromLink(`#${await encodeSceneLink({ title: 'Old', scenario: queue }, '0.9.0')}`)).toBe('shown');
    expect(boxes()).toEqual([['status', `This link was made by openflow3d 0.9.0; this page runs ${VERSION}. The scenario plays, but its timings and figures may differ from those the server reported.`]]);

    // A hostile title is text: no element is made from it.
    fresh();
    const evil = '<img src=x onerror="globalThis.hit=1">';
    await showFromLink(`#${await encodeSceneLink({ title: evil, scenario: queue }, VERSION)}`);
    expect(mounted.at(-1).title).toBe(evil);

    // A scenario the engine refuses (its limits too) is never mounted; the reasons are text.
    const n = mounted.length;
    const hostile = [
      { ...queue, nodes: [...queue.nodes, { type: 'sink', id: evil }], duration: 1e12 },
      { ...queue, seed: -1 },
      { version: 1, nodes: [{ type: 'station', id: 's', capacity: 1e9, processTime: 1, output: 'nowhere' }] },
    ];
    for (const scenario of hostile) {
      fresh();
      expect(await showFromLink(`#${await encodeSceneLink({ title: 'x', scenario }, VERSION)}`)).toBe('error');
      expect(boxes()).toEqual([['alert', expect.stringMatching(/^The scenario in this link is not valid: /)]]);
    }
    expect(mounted).toHaveLength(n);
    expect(document.querySelector('img')).toBeNull();
    expect((globalThis as any).hit).toBeUndefined();

    // Malformed, oversized and newer-format links: refused with their reason.
    for (const [hash, why] of [
      ['#s1=AAAA', /could not be unpacked/],
      ['#s1=!!', /not valid base64url/],
      [`#s1=${'A'.repeat(40_000)}`, /over the 32768/],
      ['#s9=abc', /made by a newer openflow3d/],
      [`#s1=x&${evil}`, /field this viewer does not know/],
    ] as [string, RegExp][]) {
      fresh();
      expect(await showFromLink(hash)).toBe('error');
      expect(boxes()).toEqual([['alert', expect.stringMatching(why)]]);
    }
    expect(mounted).toHaveLength(n);
    expect(document.querySelector('img')).toBeNull();
  });
});
