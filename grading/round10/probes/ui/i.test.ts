import { it } from 'vitest';
import { CameraPath } from '../src/cinema/index.js';
type L = any;
const orbit = (start: number, end: number, from: number, blend?: number): L => ({ kind: 'orbit', start, end, around: [0, 0, 0], radius: 10, height: 5, from, to: from + 10, ...(blend ? { transition: { blend } } : {}) });
const step = (shots: L[]) => { const p = new CameraPath(shots); let max = 0, at = 0, prev: L = null; for (let i = 0; i < 4000; i++) { const t = i / 100; const q = p.at(t).position; const c = { x: q.x, y: q.y, z: q.z }; if (prev) { const d = Math.hypot(c.x - prev.x, c.y - prev.y, c.z - prev.z); if (d > max) { max = d; at = t; } } prev = c; } return [max.toFixed(3) + ' m', 'at ' + at]; };
it('x', () => {
  console.log('## back to back, blend ends inside the shot:', step([orbit(0, 10, 0), orbit(10, 20, 90, 3), orbit(20, 30, 180, 3)]));
  console.log('## back to back, shot (1 s) shorter than its blend (3 s):', step([orbit(0, 10, 0), orbit(10, 11, 90, 3), orbit(11, 30, 180, 3)]));
  console.log('## overlapping shots, second blend starts in the first:', step([orbit(0, 10, 0), orbit(10, 20, 90, 3), orbit(11, 30, 180, 3)]));
  console.log('## plain cut:', step([orbit(0, 10, 0), orbit(10, 20, 90)]));
});
