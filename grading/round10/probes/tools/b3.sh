B=_grade/brk.sh
$B bin/build-scene.mjs ".replace(/</g, '\\\\u003c')" "" test/embed.test.ts
$B bin/build-scene.mjs "\"default-src 'none'\",
    \`script-src" "\"default-src *\",
    \`script-src" test/embed.test.ts
$B src/ai/proof.ts "if (verdictOf(proof) !== proof.verdict)" "if (false)" test/proof.test.ts test/r8-ai.test.ts test/r9-ai.test.ts test/r7-ai.test.ts
$B src/ai/proof.ts "streams: opts.streams" "streams: opts.streams" test/proof.test.ts | head -1
$B src/ai/proof.ts "const spec: ScenarioSpec = { ...(scenario as ScenarioSpec), streams: s.streams };" "const spec: ScenarioSpec = { ...(scenario as ScenarioSpec) };" test/proof.test.ts test/fairer-defaults.test.ts test/r9-ai.test.ts
$B src/ai/proof.ts "if (comparable(again) !== comparable(proof)) {" "if (false) {" test/proof.test.ts test/r7-ai.test.ts test/r8-ai.test.ts
$B src/ai/proof.ts "const tol = 4 * Math.sqrt(expected / n) + 2;" "const tol = 40 * Math.sqrt(expected / n) + 2;" test/r7-proof-checks-fail.test.ts test/proof.test.ts
$B src/ai/sizing.ts "if (worst.share > maxUtilisation && !why.length)" "if (busiest > maxUtilisation && !why.length)" test/r7-sizing.test.ts test/proof.test.ts test/r9-tools-cli.test.ts
$B src/scenario/static-checks.ts "const missing = dests.filter((d) => !seen.has(d));" "const missing: string[] = [];" test/porting.test.ts test/r3-tools.test.ts test/scenario.test.ts test/r2-tools.test.ts
$B src/scenario/kpicheck.ts "if ((wantStat ? sset : cset).has(name)) return;" "return;" test/kpicheck.test.ts
