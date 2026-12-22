// Server-run mode (examples/server-run/server.mjs): the model stays on the
// server. Frames need the token, carry positions and KPIs only, never the
// scenario; viewers and run length are capped; no token, no public address.
import { afterAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const built = distFresh();
const scenario = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
const TOKEN = 'a-long-enough-test-token-123';
const servers: { close(): Promise<void> }[] = [];
afterAll(async () => {
  for (const s of servers) await s.close();
});

/** Read a stream's text until `enough(text)` or `ms` pass, then stop. */
async function readStream(res: Response, enough: (t: string) => boolean, ms = 8000): Promise<string> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  const stop = Date.now() + ms;
  while (Date.now() < stop && !enough(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text;
}
const events = (text: string) => [...text.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) }));

describe.skipIf(!built)('server-run mode', async () => {
  const { startModelServer } = built ? await mod('../examples/server-run/server.mjs') : { startModelServer: null };
  const start = async (o: Record<string, unknown> = {}) => {
    const s = await startModelServer({ scenario, port: 0, fps: 20, speed: 60, ...o });
    servers.push(s);
    return s;
  };

  it('refuses frames without the token, or with a wrong one', async () => {
    const s = await start({ token: TOKEN });
    expect((await fetch(`${s.url}frames`)).status).toBe(401);
    expect((await fetch(`${s.url}frames`, { headers: { Authorization: 'Bearer not-the-token-at-all-0000' } })).status).toBe(401);
    expect((await fetch(`${s.url}frames?token=${TOKEN}`)).status).toBe(401);
    expect(s.clients()).toBe(0);
  });

  it('sends positions and KPIs only: never the scenario, its nodes or their settings', async () => {
    const s = await start({ token: TOKEN, kpis: ['Lines picked / h', 'Orders completed'] });
    const res = await fetch(`${s.url}frames`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const text = await readStream(res, (t) => (t.match(/event: frame/g) ?? []).length >= 15);
    const ev = events(text);
    expect(ev[0]).toEqual({ event: 'hello', data: { title: 'Simulation', kpis: ['Lines picked / h', 'Orders completed'], fps: 20, speed: 60, maxRunSeconds: 28800 } });
    const frames = ev.filter((e) => e.event === 'frame');
    expect(frames.length).toBeGreaterThanOrEqual(15);
    const last = frames.at(-1)!.data;
    expect(Object.keys(last).sort()).toEqual(['kpis', 'loads', 't']);
    expect(last.loads.length % 2).toBe(0);
    expect(last.loads.length).toBeGreaterThan(0);
    expect(last.kpis.map((k: [string, number]) => k[0])).toEqual(['Lines picked / h', 'Orders completed']);
    // Nothing of the model: no node id, no type, no scenario name, no parameter names.
    for (const n of scenario.nodes) expect(text).not.toContain(n.id);
    for (const word of ['nodes', 'type', 'rate', 'speed":', scenario.name, 'conveyor', 'aisle', 'seed']) expect(text.replace(/"speed":60/, '')).not.toContain(word);
    expect(text).not.toContain(JSON.stringify(scenario).slice(0, 40));
    // The page holds no model either.
    const html = await (await fetch(s.url)).text();
    expect(html).toContain('Access token');
    for (const n of scenario.nodes) expect(html).not.toContain(`"${n.id}"`);
    expect((await fetch(`${s.url}scenario.json`)).status).toBe(404);
    expect((await fetch(`${s.url}frames`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(405);
  });

  it('every viewer sees the same run (deterministic)', async () => {
    const s = await start({ kpis: [] });
    const take = async () => {
      const t = await readStream(await fetch(`${s.url}frames`), (x) => (x.match(/event: frame/g) ?? []).length >= 5);
      return events(t).filter((e) => e.event === 'frame').slice(0, 5).map((e) => e.data);
    };
    const [a, b] = await Promise.all([take(), take()]);
    expect(a).toHaveLength(5);
    expect(b).toEqual(a);
  });

  it('caps viewers at once, and ends a run at its length', async () => {
    const s = await start({ maxClients: 1, maxRunSeconds: 6, speed: 120 });
    const first = await fetch(`${s.url}frames`);
    expect(first.status).toBe(200);
    const second = await fetch(`${s.url}frames`);
    expect(second.status).toBe(503);
    expect(await second.text()).toMatch(/1 viewers are watching/);
    const text = await readStream(first, (t) => t.includes('event: end'));
    const end = events(text).find((e) => e.event === 'end');
    expect(end?.data).toEqual({ reason: 'run-length limit', t: 6 });
    await new Promise((r) => setTimeout(r, 50));
    expect(s.clients()).toBe(0);
    expect((await fetch(`${s.url}frames`)).status).toBe(200);
  });

  it('ends a stream at the wall-clock limit', async () => {
    const s = await start({ maxWallSeconds: 1, speed: 1 });
    const text = await readStream(await fetch(`${s.url}frames`), (t) => t.includes('event: end'), 5000);
    expect(events(text).find((e) => e.event === 'end')?.data.reason).toBe('wall-clock limit');
  });

  it('will not listen on a public address without a token, and checks its options', async () => {
    await expect(startModelServer({ scenario, host: '0.0.0.0', port: 0 })).rejects.toThrow(/give a token/);
    await expect(startModelServer({ scenario, token: 'short' })).rejects.toThrow(/16 to 1024/);
    await expect(startModelServer({ scenario, maxClients: 0 })).rejects.toThrow(/maxClients/);
    await expect(startModelServer({ scenario, colour: 'red' })).rejects.toThrow(/unknown option "colour"/);
    await expect(startModelServer({ scenario: { nodes: 1 } })).rejects.toThrow(/scenario is not valid/);
  });
});
