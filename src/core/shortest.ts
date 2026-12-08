/**
 * Shortest-path tree from `a` over `adj` (Dijkstra with a binary heap), never
 * entering `avoid`. Nodes are settled in order of distance, then index, exactly
 * like a scan for the lowest index with the smallest distance, so trees (and the
 * routes and runs built on them) are identical to the simple O(n²) version.
 */
export function shortestTree(n: number, adj: readonly (readonly { to: number; len: number }[])[], a: number, avoid = -1): { dist: Float64Array; prev: Int32Array } {
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  dist[a] = 0;
  // Heap of (distance, node), ordered by distance then node.
  const hd: number[] = [0];
  const hn: number[] = [a];
  const less = (i: number, j: number) => hd[i]! < hd[j]! || (hd[i] === hd[j] && hn[i]! < hn[j]!);
  const swap = (i: number, j: number) => {
    const d = hd[i]!;
    hd[i] = hd[j]!;
    hd[j] = d;
    const m = hn[i]!;
    hn[i] = hn[j]!;
    hn[j] = m;
  };
  const push = (d: number, u: number) => {
    hd.push(d);
    hn.push(u);
    for (let i = hd.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const pop = (): number => {
    const u = hn[0]!;
    const last = hd.length - 1;
    swap(0, last);
    hd.pop();
    hn.pop();
    for (let i = 0; ; ) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < hd.length && less(l, m)) m = l;
      if (r < hd.length && less(r, m)) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
    return u;
  };
  while (hd.length) {
    const d0 = hd[0]!;
    const u = pop();
    if (done[u] || d0 !== dist[u]) continue;
    done[u] = 1;
    for (const e of adj[u]!) {
      if (e.to === avoid) continue;
      const d = dist[u]! + e.len;
      if (d < dist[e.to]!) {
        dist[e.to] = d;
        prev[e.to] = u;
        push(d, e.to);
      }
    }
  }
  return { dist, prev };
}
