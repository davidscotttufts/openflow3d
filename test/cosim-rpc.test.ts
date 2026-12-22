// openflow3d/cosim transports: line framing and its limits, JSON-RPC errors,
// a participant served and called over an in-process pair, stdio of a child
// process (a plain-JS participant, and a Python one when python3 is there),
// and a local TCP socket (loopback only, one connection at a time).
import { describe, expect, it } from 'vitest';
import {
  CoSimulation,
  LineDecoder,
  RPC_ERRORS,
  SimParticipant,
  TankParticipant,
  linePair,
  remoteParticipant,
  serveParticipant,
  type CosimModel,
  type LineChannel,
} from '../src/cosim/index.js';
import { connectTcp, serveTcp, spawnParticipant, streamChannel } from '../src/cosim/node.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { fileURLToPath } = await mod('node:url');
const at = (p: string): string => fileURLToPath(new URL(`../${p}`, import.meta.url));
const nodeBin: string = (globalThis as any).process.execPath;
const hasPython = spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0;

/** Send raw lines to a served participant and collect the answers. */
function rawClient(): { ch: LineChannel; answers: any[]; next: () => Promise<any> } {
  const [client, server] = linePair();
  serveParticipant(new TankParticipant('tank'), server);
  const answers: any[] = [];
  const waiters: ((v: any) => void)[] = [];
  client.onLine((l) => {
    const m = JSON.parse(l);
    const w = waiters.shift();
    if (w) w(m);
    else answers.push(m);
  });
  return { ch: client, answers, next: () => (answers.length ? Promise.resolve(answers.shift()) : new Promise((r) => waiters.push(r))) };
}

describe('LineDecoder', () => {
  it('splits lines across chunks and within one, with LF or CRLF', () => {
    const d = new LineDecoder(100);
    expect(d.push('{"a":')).toEqual([]);
    expect(d.pending).toBe(5);
    expect(d.push('1}\n{"b":2}\r\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
    expect(d.push(new TextEncoder().encode(':3}\n'))).toEqual(['{"c":3}']);
    expect(d.pending).toBe(0);
  });

  it('keeps multi-byte characters split across chunks whole', () => {
    const d = new LineDecoder(100);
    const bytes = new TextEncoder().encode('"Grüße – °C"\n');
    expect(d.push(bytes.subarray(0, 4))).toEqual([]);
    expect(d.push(bytes.subarray(4))).toEqual(['"Grüße – °C"']);
  });

  it('refuses a line over the limit, then keeps refusing; and invalid UTF-8', () => {
    const d = new LineDecoder(10);
    expect(d.push('0123456789\n')).toEqual(['0123456789']);
    expect(() => d.push('01234')).not.toThrow();
    expect(() => d.push('567890')).toThrow(/longer than 10 bytes/);
    expect(() => d.push('\n')).toThrow(/longer than 10 bytes/);
    const u = new LineDecoder(10);
    expect(() => u.push(new Uint8Array([0xff, 0x0a]))).toThrow(/not valid UTF-8/);
    expect(() => new LineDecoder(0)).toThrow(/maxLineBytes/);
  });
});

describe('JSON-RPC serving', () => {
  it('answers parse errors, invalid requests, unknown methods and bad params, and stays open', async () => {
    const c = rawClient();
    c.ch.send('not json');
    expect((await c.next()).error.code).toBe(RPC_ERRORS.parse);
    c.ch.send(JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'describe' }));
    expect(await c.next()).toMatchObject({ id: 1, error: { code: RPC_ERRORS.invalidRequest } });
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'fly' }));
    expect(await c.next()).toMatchObject({ id: 2, error: { code: RPC_ERRORS.methodNotFound } });
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'enterInitializationMode', params: { startTime: 'soon' } }));
    expect(await c.next()).toMatchObject({ id: 3, error: { code: RPC_ERRORS.invalidParams, message: /startTime must be a finite number/ } });
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'doStep', params: { currentTime: 0, stepSize: 1 } }));
    expect(await c.next()).toMatchObject({ id: 4, error: { code: RPC_ERRORS.participant, message: /doStep is not allowed/ } });
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'getValues', params: { names: ['level'] } }));
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 5, result: { values: { level: 0 } } });
    // A notification (no id) gets no answer.
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', method: 'enterInitializationMode', params: { startTime: 0 } }));
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'exitInitializationMode' }));
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 6, result: null });
  });

  it('answers in the order the calls came, errors included', async () => {
    const c = rawClient();
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'describe' }));
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'fly' }));
    c.ch.send('not json');
    c.ch.send(JSON.stringify({ jsonrpc: '1.0', id: 3, method: 'describe' }));
    c.ch.send(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'describe' }));
    const ids = [];
    for (let k = 0; k < 5; k++) ids.push((await c.next()).id);
    expect(ids).toEqual([1, 2, null, 3, 4]);
  });

  it('refuses more values in one call than the limit', async () => {
    const [client, server] = linePair();
    serveParticipant(new TankParticipant('tank'), server, { maxValues: 2 });
    const got = new Promise<any>((r) => client.onLine((l) => r(JSON.parse(l))));
    client.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getValues', params: { names: ['level', 'inflow', 'gain'] } }));
    expect(await got).toMatchObject({ error: { code: RPC_ERRORS.invalidParams, message: /more than 2 names/ } });
  });

  it('a remote participant works like the local one, in a master (in-process pair)', async () => {
    const [client, server] = linePair();
    serveParticipant(new TankParticipant('inner', { gain: 2, drain: 0.3 }), server);
    const remote = await remoteParticipant(client, { name: 'remote' });
    expect(remote.model.name).toBe('tank');
    const local = new TankParticipant('local', { gain: 2, drain: 0.3 });
    const results = [];
    for (const p of [remote, local]) {
      const src = new TankParticipant('src', { gain: 1, drain: 0 });
      const co = new CoSimulation({
        participants: [src, p],
        connections: [{ from: 'src.level', to: `${p.name}.inflow` }],
        stepSize: 0.5,
        algorithm: 'jacobi',
        eventAware: true,
        record: [`${p.name}.level`],
      });
      await co.initialize();
      await src.setValues({ inflow: 1 });
      await co.run(5);
      await co.terminate();
      results.push(co.rows.map((r) => Object.values(r.values)[0]));
    }
    expect(results[0]).toEqual(results[1]);
    // States over the wire.
    await expect(remote.getValues(['nope'])).rejects.toThrow(/closed/);
  });

  it('a remote call times out, and fails when the channel closes', async () => {
    const [client, server] = linePair();
    serveParticipant(new TankParticipant('t'), server);
    const r = await remoteParticipant(client, { timeout: 0.05 });
    // Nothing answers on a channel whose other end stopped listening.
    const [c2] = linePair();
    const silent = new (r.constructor as any)(c2, r.model, { timeout: 0.05 });
    await expect(silent.getValues(['level'])).rejects.toThrow(/no answer to getValues within 0.05 s/);
    client.close();
    await expect(r.getValues(['level'])).rejects.toThrow(/closed/);
  });
});

describe('stdio of a child process', () => {
  /** The tank in another process, fed a constant inflow; compared with the closed form. */
  async function check(command: string, args: string[]) {
    const remote = await spawnParticipant({ command, args, name: 'ext', timeout: 20 });
    expect(remote.model.variables.map((v) => v.name)).toEqual(['inflow', 'level', 'gain', 'drain']);
    await remote.enterInitializationMode(0);
    await remote.setValues({ gain: 2, drain: 0.25 });
    await remote.exitInitializationMode();
    await remote.setValues({ inflow: 3 });
    let level = 0;
    let t = 0;
    for (let k = 0; k < 10; k++) {
      await remote.doStep(t, 0.5);
      t += 0.5;
      level = TankParticipant.next(level, 3, 0.5, 2, 0.25);
      expect((await remote.getValues(['level'])).level as number).toBeCloseTo(level, 12);
    }
    const s = await remote.getState();
    await remote.doStep(t, 1);
    await remote.setState(s);
    expect((await remote.getValues(['level'])).level as number).toBeCloseTo(level, 12);
    await expect(remote.setValues({ level: 1 })).rejects.toThrow(/"level" is an output/);
    await remote.terminate();
  }

  it('a plain-JS participant (no openflow3d import) joins over stdio', async () => {
    await check(nodeBin, [at('examples/cosim/tank-participant.mjs')]);
  }, 30_000);

  it.skipIf(!hasPython)('a Python participant (standard library, python3 -I) joins over stdio', async () => {
    await check('python3', ['-I', at('examples/cosim/tank.py')]);
  }, 30_000);

  it('a child that dies says why, with its stderr', async () => {
    await expect(spawnParticipant({ command: nodeBin, args: ['-e', 'console.error("boom: no model"); process.exit(3)'], timeout: 10 })).rejects.toThrow(/exit code 3.*boom: no model/);
    await expect(spawnParticipant({ command: 'definitely-not-a-program-of3d' })).rejects.toThrow(/could not start/);
  }, 30_000);

  it('a child that writes a line over the limit is cut off', async () => {
    const big = 'process.stdin.on("data",()=>process.stdout.write("x".repeat(5000)+"\\n"))';
    await expect(spawnParticipant({ command: nodeBin, args: ['-e', big], maxLineBytes: 1000, timeout: 10 })).rejects.toThrow(/longer than 1000 bytes/);
  }, 30_000);
});

describe('local TCP', () => {
  const plantModel: CosimModel = {
    cosim: 1,
    name: 'belt',
    variables: [{ name: 'entered', type: 'Int64', causality: 'output', bind: { track: 'belt', field: 'entered' } }],
  };
  const belt = {
    version: 1,
    name: 'belt',
    seed: 3,
    nodes: [
      { type: 'source', id: 'src', output: 'belt', interval: 2.5 },
      { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1, exits: ['out'] },
      { type: 'sink', id: 'out' },
    ],
  };

  it('serves openflow3d to another tool on 127.0.0.1 only, one connection at a time', async () => {
    await expect(serveTcp(() => new TankParticipant(), { host: '0.0.0.0' })).rejects.toThrow(/local only/);
    await expect(serveTcp(() => new TankParticipant(), { host: '192.168.1.2' })).rejects.toThrow(/local only/);
    await expect(connectTcp({ port: 1, host: 'example.org' })).rejects.toThrow(/local only/);
    const server = await serveTcp(() => new SimParticipant({ name: 'plant', model: plantModel, scenario: belt }));
    try {
      const remote = await connectTcp({ port: server.port, name: 'plant' });
      // A second connection is refused while the first is open.
      const second = connectTcp({ port: server.port, timeout: 5 });
      await expect(second).rejects.toThrow();
      expect(server.refused).toBe(1);
      await remote.enterInitializationMode(0);
      await remote.exitInitializationMode();
      let t = 0;
      for (let k = 0; k < 6; k++) {
        await remote.doStep(t, 1);
        t += 1;
      }
      expect((await remote.getValues(['entered'])).entered).toBe(3);
      await remote.terminate();
    } finally {
      await server.close();
    }
  }, 30_000);

  it('a line over the limit closes the connection', async () => {
    const server = await serveTcp(() => new TankParticipant(), { maxLineBytes: 200 });
    try {
      const net = await mod('node:net');
      const sock = net.connect({ host: '127.0.0.1', port: server.port });
      const closed = new Promise<void>((r) => sock.on('close', () => r()));
      sock.on('error', () => undefined);
      sock.write(`${'x'.repeat(500)}\n`);
      await closed;
    } finally {
      await server.close();
    }
  }, 30_000);

  it('streamChannel refuses a line with a newline in it', () => {
    const noop = { on: () => undefined, write: () => true, end: () => undefined };
    const ch = streamChannel(noop as never, noop as never);
    expect(() => ch.send('a\nb')).toThrow(/newline/);
  });
});
