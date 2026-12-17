t() { echo "\$ $*" | cut -c1-170; ./o "$@" 2>&1 | head -${H:-4} | cut -c1-260; echo "  [exit ${PIPESTATUS[0]}]"; }
t build line.json -o p.html --assets nosuchfolder
t build line.json -o p.html --equipment nosuch.json
H=1 t prove line.json --seeds 2 --equipment nosuch.json
t check line.json --duration 0.001
t prove line.json --duration 0.001 --seeds 2
t compare line.json burst.json --duration 0.001
t compare line.json line.json --seeds 1-3 --duration 600
t compare line.json burst.json --seed 4 --duration 600
t size --demand 100 --process 20 --max-stations 2.5
t size --demand 100 --process 20 --hours 100
t verify line.json --proof line.json
t verify line.json --proof nofile.json
t run line.json --duration 1e400
t run line.json --seed -1
t run line.json --duration 600 --csv k.csv --every 0.001
t run line.json --csv k.csv --every 600 --duration 1500
cat k.csv
t run line.json --duration 99.99 
t validate nofile.json
echo '[]' > empty.json; t validate empty.json; t run empty.json; t check empty.json; t prove empty.json; t compare empty.json line.json
echo 'null' > n.json; t validate n.json; t prove n.json; t build n.json -o p.html; t equip n.json --use a=b -o q.json; t import n.json -o q.json; t size n.json
t import lay.json -o q.json --scale 2
echo '{"conveyors":[{"points":[[0,0],[10,0]]}]}' > lay.json; t import lay.json -o q.json; H=3 t check q.json; t import lay.json -o lay.json
t deliver ../docs/cookbook/delivery/plan.json --handle 3 --csv d.csv
