// The tracks_summary and area_status tools: their answers in the library, and the MCP handlers (built library).
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';
import { tracksSummaryAnswer, type TracksRecording } from '../src/tracks/index.js';
import { areaStatusAnswer, type AreasFile } from '../src/areas/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const built = distFresh();
const { handlers: h } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose };
afterEach(breathe);

// Two tags: a picker walks 10 m in 10 s then stands 10 s; a forklift stands, then has a 30 s gap.
const rec: TracksRecording = {
  tracks: 1,
  tagMap: { tagMap: 1, tags: { p: { kind: 'person', name: 'Picker' }, f: { kind: 'forklift' } } },
  points: {
    p: [[0, 0, 0], [10, 10, 0], [20, 10, 0]],
    f: [[0, 20, 0], [10, 20, 0], [40, 20, 0]],
  },
};
const areas: AreasFile = { areas: 1, list: [{ id: 'west', name: 'West', polygon: [[-1, -1], [5, -1], [5, 1], [-1, 1]], figures: { oee: { label: 'OEE', unit: '%', good: 85, bad: 65, staleAfter: 60 } } }, { id: 'east', polygon: [[15, -1], [25, -1], [25, 1], [15, 1]] }] };

describe('tracksSummaryAnswer', () => {
  it('gives metres and minutes per tag and kind, the gaps, and the time in each area', () => {
    const r = tracksSummaryAnswer({}, { recording: rec, areas });
    expect(r.window).toEqual({ from: 0, to: 40, recording: { from: 0, to: 40 } });
    expect(r.mostMoved[0]).toMatchObject({ tag: 'p', name: 'Picker', kind: 'person', metres: 10, movingMin: 0.2, stillMin: 0.2 });
    expect(r.byKind).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'person', tags: 1, metres: 10, movingShare: 0.5 }), expect.objectContaining({ kind: 'forklift', tags: 1, metres: 0, movingShare: 0 })]));
    expect(r.issues).toEqual([expect.objectContaining({ kind: 'gap', tag: 'f', t: 10 })]);
    // West: the picker for its first 5 m (5 s). East: the forklift's 10 s seen (its 30 s gap is not counted).
    expect(r.areas).toEqual([{ area: 'west', name: 'West', tagMinutes: 0.1, entries: 1, tags: 1 }, { area: 'east', name: 'east', tagMinutes: 0.2, entries: 1, tags: 1 }]);
  });

  it('filters by kind and window, and names bad arguments and bad files', () => {
    const r = tracksSummaryAnswer({ kind: 'forklift', from: 15, to: 40 }, { recording: rec });
    expect(r.tags).toBe(1);
    expect(r.areas).toBeUndefined();
    expect(r.issues.length).toBe(1);
    expect(() => tracksSummaryAnswer({ to: 0, from: 5 }, { recording: rec })).toThrow(/to must be after from/);
    expect(() => tracksSummaryAnswer({ kind: 'cat' }, { recording: rec })).toThrow(/kind must be one of/);
    expect(() => tracksSummaryAnswer({ seed: 1 }, { recording: rec })).toThrow(/unknown argument "seed"/);
    expect(() => tracksSummaryAnswer({}, { recording: { tracks: 2 } })).toThrow(/tracks recording has problems/);
  });
});

describe('areaStatusAnswer', () => {
  const msg = (seq: number, t: number, value: number) => ({ areaFigures: 1, source: 'mes', seq, values: [{ area: 'west', figure: 'oee', t, value }] });
  it('applies the messages and gives each area its worst status and figures, counting refusals', () => {
    const r = areaStatusAnswer({}, { areas, messages: [msg(1, 0, 90), msg(2, 30, 70), msg(2, 30, 70), { nope: 1 }] });
    expect(r.now).toBe(30);
    expect(r.valuesApplied).toBe(2);
    expect(r.refused?.map((x) => x.count)).toEqual([1, 1]);
    expect(r.areas[0]).toEqual({ area: 'west', name: 'West', status: 'warning', figures: [{ figure: 'oee', label: 'OEE', unit: '%', value: 70, status: 'warning', ageSeconds: 0 }] });
    expect(r.areas[1]).toEqual({ area: 'east', status: 'none', figures: [] });
    // Later than staleAfter: out of date, so the area has no status.
    const later = areaStatusAnswer({ now: 200, area: 'west' }, { areas, messages: [msg(1, 0, 90)] });
    expect(later.areas).toEqual([{ area: 'west', name: 'West', status: 'none', figures: [expect.objectContaining({ status: 'out of date', ageSeconds: 200 })] }]);
    expect(() => areaStatusAnswer({ area: 'north' }, { areas })).toThrow(/no area "north"/);
  });
});

describe.skipIf(!built)('the MCP handlers', () => {
  it('tracks_summary and area_status answer, with the files hashed in provenance, and check their arguments', async () => {
    const t = await h.tracks_summary({ recording: rec, areas, top: 1 });
    expect(t.mostMoved).toHaveLength(1);
    expect(t.tagsLeftOut).toBe(1);
    expect(t.provenance).toMatchObject({ tool: 'tracks_summary', recordingHash: expect.stringMatching(/^[0-9a-f]{8}$/), areasHash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    await expect(h.tracks_summary({})).rejects.toThrow(/Give `recording`/);
    await expect(h.tracks_summary({ recording: rec, recordingPath: 'x.json' })).rejects.toThrow(/not both/);
    const a = await h.area_status({ areas, messages: [msg2()] });
    expect(a.areas[0].status).toBe('good');
    expect(a.provenance).toMatchObject({ tool: 'area_status', areasHash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    await expect(h.area_status({ messages: [] })).rejects.toThrow(/Give `areas`/);
  });
});
function msg2() {
  return { areaFigures: 1, source: 'mes', values: [{ area: 'west', figure: 'oee', t: 5, value: 92 }] };
}
