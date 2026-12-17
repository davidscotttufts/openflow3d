cd <scratch>/r10-ops
# file | old | new | tests
b(){ f=src/operations/$1; python3 - "$f" "$2" "$3" <<'P' || { echo "NOEDIT $1 $2"; return; }
import sys
f,a,b=sys.argv[1:];s=open(f).read()
if s.count(a)<1: sys.exit(1)
open(f,'w').write(s.replace(a,b,1))
P
shift; o=$1; shift 2; out=$(nice -n 15 npx vitest run --maxWorkers=1 "$@" 2>&1); echo "### $f: [$o] -> $(echo "$out" | grep -E '^ *Tests ' )"; echo "$out" | grep -E '^ *(×|FAIL)' | sort -u | head -4; git checkout -- $f; }
b yard.ts "return x === y ? 0 : x - y;" "return 0;" test/yard.test.ts
b truck.ts "return never ? [a.at, missing] : [a.at + late, arrive];" "return never ? [a.at, missing] : [a.at, arrive];" test/yard.test.ts test/operations-file.test.ts test/truck-arrivals.test.ts
b dock-door.ts "t + 1e-9 < c.to" "t + 1e-9 < c.to - 600" test/yard.test.ts test/operations-file.test.ts
b pick-area.ts "this.length(b) < this.length(a) - 1e-9 ? b : a" "a" test/pick-area.test.ts
b ship-plan.ts "!d.gone && d.leaveBy >= from" "!d.gone" test/ship-plan.test.ts
b managed-fleet.ts "this.battery!.chargeTime * (1 - x.charge)" "0" test/managed-fleet.test.ts
b managed-fleet.ts "!x.low && this.away(v.index) === null" "!x.low" test/managed-fleet.test.ts test/staffing.test.tsx
b build.ts "if (h.until !== undefined) sim.at(h.until" "if (h.until === -1) sim.at(h.until" test/operations-file.test.ts test/operations-react.test.tsx test/operations-sweep.test.ts $(grep -ls "hold" test/*stock* test/*hold* 2>/dev/null)
b activities.ts "out.push([a.lifted, a.delivered ?? end])" "out.push([a.lifted, end])" test/activities.test.ts
b links.ts "if (t !== undefined) trucks.add(t);" "" test/links.test.ts
b import.ts "t0 = Math.floor(t0 / DAY) * DAY" "t0 = t0" test/operations-import.test.ts
b csv-table.ts "ms - zone * 60_000" "ms + zone * 60_000" test/operations-import.test.ts
b truck-forecast.ts "sim.reseed(streamSeed(seed, 'forecast'));" "" test/truck-forecast.test.ts
b plan-actual.ts "r.promised === b.id" "r.truck === b.id" test/truck-forecast.test.ts $(grep -ls planAgainstActual test/*.ts*)
b work-by-hour.ts "spread(needed, every, j.asked," "spread(needed, every, j.began," $(grep -ls workByHour test/*.ts)
b why-late.ts "shared(from, to, x.called, this.gone(d, x))" "shared(from, to, x.called, x.left ?? this.end)" test/why-late.test.ts
b find-problems.ts "Math.max(0, n - possible[h]!)" "Math.max(0, n - done[h]!)" $(grep -ls findProblems test/*.ts)
b try-changes.ts "ops.crews![n.id]!.away ?? []), ...out.map" "ops.crews![n.id]!.away ?? []), ...[].map" test/staffing.test.tsx $(grep -ls tryChanges test/*.ts)
b maintenance.ts "* (1 - gone / (t.size * (h.to - h.from)))" "* (1 - gone / (h.to - h.from))" test/maintenance.test.ts
b handover.ts "const behind = new Set<string>();" "const behind = new Set<string>(); tasks.reverse();" test/handover.test.ts
b handover.ts "h.short.share <= 0.5" "h.short.share <= 1" test/handover.test.ts
b staffing.ts "shifts: own ?? n.shifts" "shifts: n.shifts" test/staffing.test.tsx
b proof.ts "digest: isObject ? scenarioDigest(operations)" "digest: isObject ? 'x'" test/operations-proof.test.ts
b validate.ts "most) err(\`\${p}.\${k}\`" "most * 2) err(\`\${p}.\${k}\`" test/operations-file.test.ts test/yard.test.ts
b sweep-site.ts "const { operations, ...rest } = both as Record<string, unknown>;" "const { operations: _o, ...rest } = both as Record<string, unknown>; const operations = { operations: 1 };" test/operations-sweep.test.ts
b compare-sites.ts "opts.streams ?? 'separate'" "opts.streams ?? 'shared'" test/operations-compare.test.ts
git status --short
