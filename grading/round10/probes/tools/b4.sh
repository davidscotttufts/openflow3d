B=_grade/brk.sh
T="test/r8-tools-fix.test.ts test/conservation.test.ts test/equipment-records.test.ts test/operations-proof.test.ts test/r7-tools-fix.test.ts test/r9-tools.test.ts test/proof.test.ts test/evidence.test.ts test/r7-proof-checks-fail.test.ts"
$B src/ai/proof.ts "if (verdictOf(proof) !== proof.verdict)" "if (false)" test/r8-tools-fix.test.ts
$B src/ai/proof.ts "const spec: ScenarioSpec = { ...(scenario as ScenarioSpec), streams: s.streams };" "const spec: ScenarioSpec = { ...(scenario as ScenarioSpec) };" $T
$B src/ai/proof.ts "conservation: conserves, streams: s.streams }, site)" "conservation: conserves }, site)" $T
