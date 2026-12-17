B=_grade/brk.sh
$B docs/cookbook/divert.json '"version": 1' '"version": 2' test/porting.test.ts test/porting-cli.test.ts test/r2-tools.test.ts test/r4-tools.test.ts test/r5-tools.test.ts test/load-overlaps.test.ts
$B src/worker/pool.ts "this.workers.length" "this.workers.length" test/pool-node.test.ts | head -1
