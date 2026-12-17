F=""; for i in $(seq 1 60); do F="$F line.json"; done
./o check $F --duration 100 --json > o.json; echo "file $(wc -c < o.json) pipe $(./o check $F --duration 100 --json | (sleep 4; cat) | wc -c)"
python3 - <<'P'
import json
s=json.load(open('line.json'))
s['kpis']=[{"name":f"kpi number {i} with a long name to fill the file","rate":"out.consumed"} for i in range(400)]
json.dump(s,open('many.json','w'))
P
./o prove many.json --seeds 2 --json > o.json; echo "prove: file $(wc -c < o.json) pipe $(./o prove many.json --seeds 2 --json | (sleep 4; cat) | wc -c)"
./o prove many.json --seeds 2 --json | python3 -c "import json,sys; json.load(sys.stdin); print('parsed')"
