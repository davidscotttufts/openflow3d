FC=../examples/scenarios/fulfilment-centre.json
for c in "check $FC --duration 600 --json" "prove $FC --duration 300 --seeds 2 --json" "run $FC --duration 600 --json" "schema"; do ./o $c > o.json 2>/dev/null; a=$(wc -c < o.json); b=$(./o $c 2>/dev/null| (sleep 3; cat) | wc -c); echo "$c: file $a pipe $b"; done
echo "--- missing folders"
./o run line.json --csv nodir/x.csv; echo $?
./o run line.json --states nodir/x.csv; echo $?
./o build line.json -o nodir/p.html; echo $?
./o size --demand 100 --process 20 -o nodir/x.json; echo $?
./o equip line.json --use pack=x -o nodir/z.json; echo $?
echo "--- overwrite"
cp line.json l2.json; ./o prove l2.json -o l2.json; ./o run l2.json --csv ./l2.json; ln -sf l2.json l3.json; ./o run l2.json --history l3.json; 
echo '[{"kpi":"Out/h","value":300,"source":"x"}]' > refs.json; ./o prove l2.json --reference refs.json --ledger refs.json
./o size refs.json --page refs.json;  ./o size --demand 100 --process 20 -o a.json --proof a.json
cmp line.json l2.json && echo intact
