// What a WorkerTimeline carries of the openflow3d/equipment-extra nodes from the
// worker to the nodes the main thread draws: the crane's carriage, the robots'
// cells and the trains' places on their route (src/worker/live-equipment.ts
// asks each registered node type through `live`).
import type { FlowNode } from '../core/load.js';
import type { NodeKindLive } from '../scenario/kinds.js';
import { CubeGrid } from './cubegrid.js';
import { StackerCrane } from './stacker.js';
import { TuggerTrain } from './tugger.js';

const mix = (a: Float64Array | null, b: Float64Array, i: number, t: number): number => (a ? a[i]! + (b[i]! - a[i]!) * t : b[i]!);

/** The carriage: x along the aisle and y up. */
export function stackerLive(node: FlowNode): NodeKindLive | null {
  if (!(node instanceof StackerCrane)) return null;
  return {
    size: 2,
    write(n, f, o) {
      const p = (n as StackerCrane).carriage();
      f[o] = p.x;
      f[o + 1] = p.y;
    },
    bind(n) {
      const p = { ...(n as StackerCrane).carriage(0) };
      (n as StackerCrane).carriage = () => ({ x: p.x, y: p.y });
      return (a, b, o, t) => {
        p.x = mix(a, b, o, t);
        p.y = mix(a, b, o + 1, t);
      };
    },
  };
}

/** Each robot's cell (fractional while it drives). */
export function cubeGridLive(node: FlowNode): NodeKindLive | null {
  if (!(node instanceof CubeGrid)) return null;
  const n = node.robots.length;
  return {
    size: 2 * n,
    write(g, f, o) {
      for (let i = 0; i < n; i++) {
        const [x, z] = (g as CubeGrid).robotCell(i);
        f[o + 2 * i] = x;
        f[o + 2 * i + 1] = z;
      }
    },
    bind(g) {
      const cells = Array.from({ length: n }, (_, i) => (g as CubeGrid).robotCell(i, 0));
      (g as CubeGrid).robotCell = (i: number) => [cells[i]![0], cells[i]![1]];
      return (a, b, o, t) => {
        for (let i = 0; i < n; i++) cells[i] = [mix(a, b, o + 2 * i, t), mix(a, b, o + 2 * i + 1, t)];
      };
    },
  };
}

/** Each train's tug, in metres along the route. */
export function tuggerLive(node: FlowNode): NodeKindLive | null {
  if (!(node instanceof TuggerTrain)) return null;
  const n = node.trains.length;
  const L = node.length;
  return {
    size: n,
    write(tg, f, o) {
      for (let i = 0; i < n; i++) f[o + i] = (tg as TuggerTrain).trainAt(i);
    },
    bind(tg) {
      const s = Array.from({ length: n }, (_, i) => (tg as TuggerTrain).trainAt(i, 0));
      (tg as TuggerTrain).trainAt = (i: number) => s[i]!;
      return (a, b, o, t) => {
        for (let i = 0; i < n; i++) {
          if (!a) s[i] = b[o + i]!;
          else {
            // Forward round the loop, past the depot if need be (a round ends at L, the next starts at 0).
            const d = (((b[o + i]! - a[o + i]!) % L) + L) % L;
            s[i] = a[o + i]! + d * t;
          }
        }
      };
    },
  };
}
