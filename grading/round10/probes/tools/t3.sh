cd w; O=../o; R=../..
c() { echo "\$ $*" | cut -c1-200; $O "$@" 2>&1 | head -${H:-6} | cut -c1-220; echo "  [exit ${PIPESTATUS[0]}]"; }
cp $R/examples/operations/*.json .
H=3 c check truck-yard.json --operations truck-yard-operations.json
H=3 c run truck-yard.json --operations truck-yard-operations.json --activities t.csv --states s.csv
c compare truck-yard.json ship-waves.json --operations truck-yard-operations.json,ship-waves-operations.json --seeds 1-3
H=14 c compare $R/examples/scenarios/goods-to-person.json $R/examples/scenarios/goods-to-person-5-stations.json
H=14 c compare $R/examples/scenarios/goods-to-person.json $R/examples/scenarios/goods-to-person-5-stations.json --seeds 1-5 --duration 1800
H=4 c prove truck-yard.json --operations truck-yard-operations.json -o yard-proof.json
c verify truck-yard.json --operations truck-yard-operations.json --proof yard-proof.json
c verify truck-yard.json --proof yard-proof.json
c build truck-yard.json --operations truck-yard-operations.json -o yard.html
c build truck-yard.json --operations truck-yard-operations.json --proof yard-proof.json -o yard2.html
c build truck-yard.json --proof yard-proof.json -o yard3.html
c build $R/examples/cinema/distribution-centre.json --cinema $R/examples/cinema/distribution-centre-film.json -o film.html
H=5 c size --demand 300 --process 40 --page line.html -o line.json --proof line.proof.json
c verify line.json --proof line.proof.json
c equip ../line.json --use "belt=generic.conveyor.belt-transport,pack*=generic.station.manual-pack" -o eq.json
c prove eq.json -o eq.proof.json --seeds 2
c verify eq.json --proof eq.proof.json
c find-problems truck-yard.json --operations truck-yard-operations.json --seed 5
c forecast-trucks truck-yard.json --operations truck-yard-operations.json --now 7200 --seeds 1-5
c why-late truck-yard.json --operations truck-yard-operations.json --seed 5 --no-fixes
c handover truck-yard.json --operations truck-yard-operations.json --now 21600 -o handover.html --seeds 1-3
c work-by-hour forklift-crew.json --operations forklift-crew-operations.json --seeds 1-2
c deliver $R/docs/cookbook/delivery/plan.json --improve -o better.json --csv stops.csv
c deliver $R/docs/cookbook/delivery/plan.csv --access --handle 6 --rehandle 15 --pallet-move 60
