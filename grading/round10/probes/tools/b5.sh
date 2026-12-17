B=_grade/brk.sh
$B docs/cookbook/divert.json '"exits": [' '"exits": ["nowhere", ' $(grep -ln "docs/cookbook" test/*.ts | grep -v delivery)
$B docs/statistics.md "import { replicateScenario } from 'openflow3d';

const line" "import { replicateScenari } from 'openflow3d';

const line" test/validate-schema.test.ts | head -1
python3 - <<'P'
s=open('docs/statistics.md').read();open('docs/statistics.md','w').write(s.replace("r.kpis.map((k, i)","r.kpiz.map((k, i)",1))
P
node scripts/check-doc-snippets.mjs 2>&1 | grep -v "^✓" | head -5; git checkout -- docs/statistics.md
python3 - <<'P'
s=open('src/core/index.ts').read();open('src/core/index.ts','w').write(s.replace("utilisationReport, ","",1))
P
node scripts/api-surface.mjs --check 2>&1 | tail -4 | cut -c1-200; git checkout -- src/core/index.ts
