// rc.9 regrade, AI layer: a shareKey that returns no string is refused (it
// would give every decision one cache entry), and misspelt options of
// workerToolRunner, scriptedChat and ReplayCursor are refused as elsewhere.
import { describe, expect, it } from 'vitest';
import { languageModelDecider } from '../src/ai/llm.js';
import { ReplayCursor } from '../src/ai/record.js';
import { scriptedChat } from '../src/assistant/scripted.js';
import { workerToolRunner } from '../src/assistant/worker.js';

const req = (t: number, pickup: string) => ({ id: 1, t, owner: 'f', point: 'assign', view: { pickups: [{ id: pickup, waiting: 1 }], vehicles: [{ index: 0, distance: {} }] } });

describe('languageModelDecider shareKey', () => {
  it('must return a string', async () => {
    const model = { name: 'm', complete: async (p: string) => `{"pickup":"${p.includes('"a"') ? 'a' : 'b'}","vehicle":0}` };
    const bad = languageModelDecider({ model, shareKey: (r) => (r.view as { pickups: { id: string }[] }).pickups.map((p) => ({ id: p.id })) as unknown as string });
    await expect(bad.decide(req(0, 'a') as never)).rejects.toThrow(/languageModelDecider: shareKey must return a string, but returned a list/);
    // A string key shares as before.
    const good = languageModelDecider({ model, shareKey: (r) => (r.view as { pickups: { id: string }[] }).pickups.map((p) => p.id).join(',') });
    await good.decide(req(0, 'a') as never);
    await good.decide(req(1, 'b') as never);
    expect(good.stats).toMatchObject({ calls: 2, cacheHits: 0, invalid: 0 });
  });
});

describe('options are checked for typos', () => {
  it('workerToolRunner, scriptedChat and ReplayCursor', () => {
    expect(() => workerToolRunner(() => ({}) as never, { graceMS: 10 } as never)).toThrow(/workerToolRunner: unknown option "graceMS" \(did you mean "graceMs"\?\)/);
    expect(() => scriptedChat([], { delay: 10 } as never)).toThrow(/scriptedChat: unknown option "delay"; known options: delayMs/);
    expect(() => new ReplayCursor({ version: 1, records: [] }, { warnAtend: false } as never)).toThrow(/ReplayCursor: unknown option "warnAtend" \(did you mean "warnAtEnd"\?\)/);
    expect(() => scriptedChat([], { delayMs: 0 })).not.toThrow();
  });
});
