// Round 10, tools finding 7: a proof made with rc.8 of a scenario whose results changed since failed to
// verify with messages that read like tampering. They now name the likeliest reason.
import { expect, it } from 'vitest';
import { proofDigest, proveScenario, verifyProof } from '../src/ai/index.js';

const P = (x: number, z: number) => [x, 0.8, z];
const line = {
  version: 1,
  name: 'line',
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['st'] },
    { type: 'station', id: 'st', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
};

it('a reference run that ends elsewhere names a proof made with another version as the likeliest reason', () => {
  const p = JSON.parse(JSON.stringify(proveScenario(line, { seeds: [1, 2], duration: 300, selfTest: false })));
  // What an engine whose results changed would see: the recorded run's state is not this one's.
  const f = p.reference.fingerprint;
  p.reference.fingerprint = f.slice(0, -1) + (f.endsWith('0') ? '1' : '0');
  p.digest = proofDigest(p);
  const v = verifyProof(line, p);
  expect(v.ok).toBe(false);
  // Same version named (round 11): another build of it, not "it names 1.0.0-rc.8; this is 1.0.0-rc.8".
  expect(v.problems.join(' ')).toMatch(/ended in a different state here .*made with another build of openflow3d \S+ \(a build of main between releases keeps the release's version\): make it again with this one/);
  expect(v.problems.join(' ')).not.toMatch(/it names/);
  // Another version named.
  p.engine = '0.9.0';
  p.digest = proofDigest(p);
  const w = verifyProof(line, p);
  expect(w.problems.join(' ')).toMatch(/made with another version of openflow3d \(it names 0\.9\.0; this is .*\): make it again with this one/);
});
