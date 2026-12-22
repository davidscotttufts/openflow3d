// `openflow3d cosim`: a scenario served as a co-simulation participant over
// stdio (driven by another tool), over local TCP (driven by an openflow3d
// master), the FMI 3.0 XML, and the errors. Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { connectTcp, spawnParticipant } from '../src/cosim/node.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawn } = await mod('node:child_process');

const built = distFresh();
const nodeBin: string = (globalThis as any).process.execPath;
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const cell = new URL('../examples/cosim/curve-cell.json', import.meta.url).pathname;
const model = new URL('../examples/cosim/curve-cell.cosim.json', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-cosim-'));
const cli = async (args: string[], input?: string) => {
  const r = await runNode([bin, ...args], { timeout: 55_000, input });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const rpc = (id: number, method: string, params: object = {}) => JSON.stringify({ jsonrpc: '2.0', id, method, params });

describe.skipIf(!built)('openflow3d cosim', () => {
  it('answers JSON-RPC on stdin and stdout, and nothing else is written there', async () => {
    const input = [rpc(1, 'enterInitializationMode', { startTime: 0 }), rpc(2, 'exitInitializationMode'), rpc(3, 'doStep', { currentTime: 0, stepSize: 30 }), rpc(4, 'getValues', { names: ['curve.entered', 'out.consumed'] }), rpc(5, 'terminate')].join('\n');
    const r = await cli(['cosim', cell, '--model', model], `${input}\n`);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3, 4, 5]);
    expect(lines[2].result).toEqual({ earlyReturn: false, lastSuccessfulTime: 30, eventHandlingNeeded: true, terminateSimulation: false });
    expect(lines[3].result.values['curve.entered']).toBeGreaterThan(5);
  }, 60_000);

  it('works as a spawned participant, and --seed is passed on', async () => {
    const p = await spawnParticipant({ command: nodeBin, args: [bin, 'cosim', cell, '--model', model, '--seed', '4'], name: 'plant', timeout: 30 });
    expect(p.model.capabilities).toEqual({ canGetAndSetState: true, mightReturnEarly: true, fixedInternalStepSize: 0.02 });
    await p.enterInitializationMode(0);
    await p.exitInitializationMode();
    const r = await p.doStep(0, 10, { earlyReturnAllowed: true });
    expect(r.earlyReturn).toBe(true);
    expect(r.lastSuccessfulTime).toBeCloseTo(0.02, 9);
    await p.terminate();
  }, 60_000);

  it('serves on a local TCP port with --port', async () => {
    const child = spawn(nodeBin, [bin, 'cosim', cell, '--model', model, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let err = '';
        child.stderr.setEncoding('utf8').on('data', (d: string) => {
          err += d;
          const m = /127\.0\.0\.1:(\d+)/.exec(err);
          if (m) resolve(Number(m[1]));
        });
        child.on('exit', () => reject(new Error(`exited: ${err}`)));
      });
      const p = await connectTcp({ port, name: 'plant' });
      await p.enterInitializationMode(0);
      await p.exitInitializationMode();
      await p.doStep(0, 5);
      expect((await p.getValues(['infeed.entered']))['infeed.entered']).toBeGreaterThan(0);
      await p.terminate();
    } finally {
      child.kill('SIGKILL');
    }
  }, 60_000);

  it('writes the FMI 3.0 modelDescription.xml with --xml', async () => {
    const out = join(dir, 'modelDescription.xml');
    const r = await cli(['cosim', cell, '--model', model, '--xml', out]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/FMI 3.0 model description of "curve-cell" \(10 variables\)/);
    expect(readFileSync(out, 'utf8')).toMatch(/<fmiModelDescription fmiVersion="3.0" modelName="curve-cell"/);
  }, 60_000);

  it('says what is wrong', async () => {
    expect((await cli(['cosim', cell])).err).toMatch(/give the model description with --model/);
    expect((await cli(['cosim', cell, '--model', cell])).err).toMatch(/\$\.cosim: must be 1/);
    expect((await cli(['cosim', cell, '--model', model, '--port', '1', '--xml', join(dir, 'x.xml')])).err).toMatch(/give one/);
    expect((await cli(['cosim', cell, '--model', model, '--port', 'abc'])).err).toMatch(/--port must be a whole number/);
    expect((await cli(['cosim', cell, '--model', model, '--xml', join(dir, 'x.txt')])).err).toMatch(/--xml must name an .xml file/);
    expect((await cli(['cosim', cell, '--model', model, '--json'])).err).toMatch(/--json does not apply to cosim/);
  }, 60_000);
});
