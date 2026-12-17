// Golden KPIs for a built openflow3d tree: wraps the repo's own scripts/kpi-snapshot.mjs.
// Usage: npx tsx golden.mts <worktree>   (run `npm run build` in that worktree first)
import { execFileSync } from 'node:child_process';
const dir = process.argv[2] ?? '.';
process.stdout.write(execFileSync('node', [`${dir}/scripts/kpi-snapshot.mjs`], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 }));
