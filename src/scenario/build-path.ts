import { vec3 } from '../core/math.js';
import { Path } from '../core/path.js';
import type { PathSpec } from './spec.js';

/** The path a path spec describes (re-exported by build.ts; used by the validator and the assembler). */
export function buildPath(p: PathSpec): Path {
  const b = Path.from(vec3(...p.start), p.heading ?? 0);
  for (const seg of p.segments) {
    if ('straight' in seg) b.straight(seg.straight);
    else if ('arc' in seg) b.arc(seg.arc[0], seg.arc[1], seg.arc[2] ?? 0);
    else if ('climb' in seg) b.climb(seg.climb[0], seg.climb[1]);
    else b.to(vec3(...seg.to));
  }
  return b.build();
}
