t() { echo "\$ $*" | cut -c1-200; ./o "$@" 2>&1 | head -${H:-5} | cut -c1-230; echo "  [exit ${PIPESTATUS[0]}]"; }
E=../examples/operations
t maintenance $E/forklift-crew.json --operations $E/forklift-crew-operations.json --jobs $E/forklift-crew-maintenance.json --days 7 --seeds 1-2
t maintenance $E/forklift-crew.json --jobs $E/forklift-crew-maintenance.json --days 2.5
t try-changes $E/forklift-crew.json --operations $E/forklift-crew-operations.json --changes $E/forklift-crew-changes.json --seeds 1-3
t forecast-trucks $E/truck-yard.json --operations $E/truck-yard-operations.json --now 1e9 --seeds 1-2
t forecast-trucks $E/truck-yard.json --operations $E/truck-yard-operations.json --now 7200 --until 100 --seeds 1-2
t handover $E/truck-yard.json --operations $E/truck-yard-operations.json --now 7200 --json -o h.html --seeds 1-2
t compare $E/truck-yard.json $E/truck-yard.json --operations $E/truck-yard-operations.json --seeds 1-2
t compare $E/truck-yard.json $E/truck-yard.json --operations $E/truck-yard-operations.json --seed 3
t build ../examples/cinema/distribution-centre.json --cinema ../examples/cinema/distribution-centre-film.json --assets ../examples/assets --budget 12000 -o film.html
t build ../examples/cinema/distribution-centre.json --cinema ../examples/cinema/distribution-centre-film.json --assets ../examples/assets -o film.html --plan --heat congestion
t work-by-hour line.json --every 100 --duration 600 --seeds 1-2
t find-problems line.json
t run $E/truck-yard.json --operations $E/truck-yard-operations.json --json --duration 600
