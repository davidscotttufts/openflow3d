#!/usr/bin/env node
// openflow3d command line: validate, run and compare scenario files.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  KpiRecorder,
  Simulation,
  StorageAisle,
  assertScenario,
  buildScenario,
  compareScenarios,
  dxfLayers,
  dxfToLayout,
  layoutToScenario,
  historyCSV,
  liftGroupsOf,
  pairedComparison,
  recordStates,
  stateSummaryCSV,
  statesCSV,
  SCENARIO_LIMITS,
  scenarioJsonSchema,
  staticChecks,
  summary,
  validateKpis,
  validateScenario,
  VERSION,
} from '../dist/core/index.js';
import { OPCUA_CONNECT_FLAGS } from './opcua-cli.mjs';
import { FILE_UNITS, checkModelSlots, formatReport, inspectGltf } from '../dist/assets/index.js';
import { applyEquipment } from '../dist/data/index.js';
import { cinemaWarnings, validateCinema } from '../dist/cinema/script.js';
import { buildOperations, validateOperationsKpis } from '../dist/operations/build.js';
import { activitiesCSV, recordActivities } from '../dist/operations/activities.js';
import { importArrivals } from '../dist/operations/arrivals.js';
import { importOperations } from '../dist/operations/import.js';
import { proveSite, verifySiteProof } from '../dist/operations/proof.js';
import { operationsChecks } from '../dist/operations/checks.js';
import { compareSites } from '../dist/operations/compare-sites.js';
import { handover } from '../dist/operations/handover.js';
import { handoverPage } from '../dist/operations/handover-page.js';
import { planAgainstActual } from '../dist/operations/plan-actual.js';
import { forecastTrucks } from '../dist/operations/truck-forecast.js';
import { tryChanges } from '../dist/operations/try-changes.js';
import { findProblems } from '../dist/operations/find-problems.js';
import { maintenanceCalendar } from '../dist/operations/maintenance.js';
import { whyLate } from '../dist/operations/why-late.js';
import { delayImpact } from '../dist/operations/delay-impact.js';
import { describeChange } from '../dist/operations/change-text.js';
import { workByHour } from '../dist/operations/work-by-hour.js';
import { assertOperations, validateOperations } from '../dist/operations/validate.js';
import { DEFAULT_DELIVERY_TIMING, LoadPlanError, checkDelivery, deliveryCsv, formatClock, improveLoadPlan, loadPlanFromCsv, recheckStacking, roundIssues, simulateDelivery, stackingRulesIssues, suggestRoundOrder, validateLoadPlan, vehicleIssues } from '../dist/delivery/index.js';
import { EnergyModelError, energyCSV, energyOfScenario, energyOptionsFromFile } from '../dist/energy/index.js';
import { describeScenarioSchema } from '../dist/scenario/schema-help.js';
// Stacker cranes, cube-grid storage and tugger trains (experimental): registers their node types.
import '../dist/equipment-extra/index.js';
import { CapacityCurveError, ForecastError, capacityCurve, capacityCurveCsv, capacityCurveFile, capacityCurveJson, capacityPlanCsv, curveWorkers, planCapacity, readCapacityCurve, readDemandForecast } from '../dist/network/index.js';
import { nodeWorker } from '../dist/worker/index.js';
import { fromAas, fromNgsiLd, toAas, toNgsiLd } from '../dist/interop/index.js';
import { ComposeError, composeScenario, mergeScenarios } from '../dist/compose/index.js';
import { SimParticipant, modelDescriptionXml, validateCosimModel } from '../dist/cosim/index.js';
import { serveStdio, serveTcp } from '../dist/cosim/node.js';
import { GENERIC_LIBRARY, recordsFor, recordsIn } from './equipment-library.mjs';
import { FlowMonitor, conservation, conservationLine, proofReport, proveScenario, sanityChecks, sizeLine, verifyProof } from '../dist/ai/index.js';
import { DRACO_PAGE, HEAT_KINDS, LIGHTING_PRESETS, buildBundlePage, buildOpenwopViewer, buildScenePage } from './build-scene.mjs';

const HELP = `openflow3d ${VERSION}

Usage:
  openflow3d --version         print the version
  openflow3d validate <scenario.json>... [--strict] [--operations ops.json]
                               --strict: KPIs that read a counter nothing records are errors, not warnings
  openflow3d run <scenario.json> [--duration s] [--seed n] [--every s] [--csv kpis.csv] [--history loads.csv] [--states states.csv|.json] [--activities tasks.csv|.json] [--json] [--limits] [--strict] [--operations ops.json]
                               --operations: how the site is run, for that one scenario: booked trucks, yards, people picking
                               (schema/operations-v1.json, docs/operations.md; validate and check take it too);
                               sanity warnings (unreachable routes, overloaded or unused stations…) follow the KPIs, on stderr;
                               --every (default 60) sets the --csv interval: at least the scenario's dt;
                               --states: each resource's state over time (busy, blocked, travel, starved, off, idle, down);
                               .json holds segments and summary, .csv the segments (summary beside it in <name>.summary.csv)
                               --limits: what limits each storage aisle (each shuttle's, lift's and front place's time busy, blocked,
                               starved, waiting and down; limitedBy; storages and retrievals per hour per level and per shuttle),
                               as "aisles" in --json; and each lift group's loads given, chosen again and waiting per member
                               and its lift's busy share, as "liftGroups"; without it the output is unchanged
                               the last line says whether loads are conserved (created = left + in the system);
                               --strict exits 1 when they are not, or when a KPI reads a counter nothing records
  openflow3d import-operations <scenario.json> --operations ops.json [--trucks trucks.csv] [--orders orders.csv] -o <new-ops.json> [--start 2026-03-02] [--docks "D1=door-1,D2=door-2"] [--area id] [--json] [--strict]
                               booked trucks and order lines from a warehouse's own CSV exports, in place of those in ops.json;
                               every row that can't be used is listed with its line (--strict: then exit 1 and write nothing)
  openflow3d plan-actual <scenario.json> --operations ops.json [--now t] [--until t] [--seed n] [--seeds 1-20] [--json]
  openflow3d handover <scenario.json> --operations ops.json --now t [--ahead t] [--seed n] [--seeds 1-10] [-o page.html] [--json]
  openflow3d forecast-trucks <scenario.json> --operations ops.json [--now t] [--until t] [--seed n] [--seeds 1-40] [--json]
                               will each booked truck leave on time? When it pulls away and its chance of being late,
                               from many runs on from the moment --now (default 0); times t as seconds (5400), a clock
                               time (1:30) or a duration (90m, 1.5h), as in delay-impact;
                               --arrivals came.csv: the trucks that have really come by then (a row each, with the time;
                               --start "2026-03-02 06:00" is time 0 if it has dates); handover and plan-actual take it too
                               handover without -o writes the page to stdout (for > page.html; a terminal gets a hint)
  openflow3d work-by-hour <scenario.json> [--operations ops.json] [--duration s] [--every 3600] [--seeds 1-8] [--json]
                               people and vehicles needed against possible in each hour, and the work carried to the next
  openflow3d maintenance <scenario.json> --jobs jobs.json [--operations ops.json] [--days 28] [--seeds 1-8] [--json]
                               planned maintenance and daily checks, day by day, with the days that leave too few vehicles for the
                               work or close a dock with a truck booked (docs/operations.md)
  openflow3d find-problems <scenario.json> [--operations ops.json] [--seed n] [--duration s] [--streams shared|separate] [--json]
                               what went wrong in a run, worst first: late trucks, orders left behind, too few people or
                               vehicles, blocked or congested places, idle crews; each with when and where (docs/operations.md)
  openflow3d why-late <scenario.json> --operations ops.json [--truck id] [--seed n] [--seeds 1-10] [--duration s] [--no-fixes] [--json]
                               the steps that made a truck late (default: the latest one) and the trucks before it that did, what
                               waited because of it, and the smallest changes that get it away in time (docs/operations.md)
  openflow3d delay-impact <scenario.json> --operations ops.json --truck id (--delay 30m | --arrives 7:30) [--seeds 1-10] [--duration s] [--no-fixes] [--json]
                               "what if this truck is late?": doors, waits, slipped orders and every later departure, as it is
                               and with the truck late, with the same luck; and the smallest fix tried (docs/operations.md)
  openflow3d try-changes <scenario.json> --changes plans.json [--operations ops.json] [--duration s] [--seeds 1-10] [--json]
                               "what if": one more forklift from 17:00, a shift moved, a truck cancelled; the site as it is
                               against each plan, with the same luck, so the difference is the change (docs/operations.md)
  openflow3d check <scenario.json>... [--duration s] [--seed n] [--json] [--strict] [--operations ops.json]
                               validate, run, then sanity-check: pass / warn / fail per check;
                               exits 1 on a fail (and on a warn with --strict)
  openflow3d compare <a.json> <b.json>... [--operations ops.json|a-ops.json,b-ops.json] [--duration s] [--seed n] [--seeds 1-10|N|1,2,3] [--warmup s] [--streams shared|separate] [--json]
                               --seeds: replications paired by seed; each variant against the first
                               (mean difference ± 95% half-width, * when the interval excludes 0)
                               --streams separate (the default): demand and failures on their own random
                               streams, so variants that differ in structure still see the same arrivals;
                               shared: one stream for everything (run and check take it too)
  openflow3d prove <scenario.json> [--operations ops.json] [-o proof.json] [--seeds 1-5] [--duration s] [--warmup s] [--reference refs.json]
                   [--equipment library] [--ledger runs.ndjson] [--json] [--strict]
                               the evidence for the scenario's figures, as one deterministic file: the scenario's
                               digest, a replayable reference run, the sanity checks on every seed, each KPI with
                               its 95% interval, and checks against figures worked out from the scenario alone.
                               --reference: outside figures to compare KPIs with, [{ kpi, value, tolerance?, source }];
                               --ledger: add one line of JSON for this proof to a file (newline-delimited JSON,
                               which BigQuery, DuckDB, Postgres and Snowflake load as it is);
                               --operations: prove it as run with that file; the proof then holds only with both;
                               exits 1 when the verdict is fail (and on warn with --strict)
  openflow3d verify <scenario.json> --proof proof.json [--operations ops.json] [--equipment library] [--quick]
                               run it again and compare with the proof; --quick repeats only the reference run
  openflow3d size --demand per-hour --process s [-o scenario.json] [--proof proof.json] [--page scene.html]
                  [--max-utilisation 0.85] [--max-stations 24] [--hours 2] [--json]
  openflow3d size <brief.json> ...
                               how many stations a line needs for that demand, with its scenario and proof;
                               a brief file is { demandPerHour, processTime, ... } (processTime may be a distribution)
  openflow3d equip <scenario.json> --use "node=record,node*=record" -o <out.json> [--equipment library]
                               set nodes from OpenEBF equipment records and note which record each took;
                               the library is a JSON file or a folder of records (default: the generic library)
  openflow3d equip --list [--equipment library]
                               the records in the library
  openflow3d live-bridge --map bridge.json [--scenario s.json [--controller-map tags.json] [--mode shadow|mirror] [--seed n]]
                         [--duration s] [--speed x] [-o messages.jsonl] [--modbus host:port] [--mqtt ws://broker] [--replay pubsub.jsonl]
                         [--opcua opc.tcp://host:4840] [OPC UA connection options] [--json]
                               read a PLC's states over Modbus TCP (read-only: function codes 1 to 4), OPC UA PubSub JSON
                               over MQTT, or an OPC UA server (--opcua: read-only client, subscriptions; needs the optional
                               package node-opcua), as the bridge map says (schema/bridge-map-v1.json, docs/live-bridges.md), and turn
                               changes into controller messages; with --scenario, feed them to the model (shadow, the default:
                               alarms where the plant and the model differ; mirror: the model follows) and print the alarms and
                               a summary; -o writes the messages as JSON lines for examples/live/replay.mjs, else without
                               --scenario they are printed; --speed runs the model that much faster than the clock (for a
                               simulated PLC run faster too); --replay plays recorded OPC UA PubSub messages instead of a broker
  openflow3d export-aas [records.json | scenario.json] [-o aas.json] [--equipment library] [--id-base iri]
                               equipment records as an Asset Administration Shell environment (AAS 3.0 JSON): a shell
                               per record with Identification and TechnicalData submodels, units in concept
                               descriptions; a scenario gives the records its equipment notes name (from --equipment,
                               else the generic library); no file: the whole library; --id-base: where the ids start
                               (default https://openflow3d.example/equipment/); without -o the JSON goes to stdout
  openflow3d export-ngsi-ld [records.json | scenario.json] [-o entities.json] [--equipment library] [--scenario-id id]
                               the same as NGSI-LD entities; a scenario gives its nodes, with what each leads into
                               as connectsTo relationships, and the records its notes name (docs/interop.md)
  openflow3d import-aas <aas.json> [-o records.json]
  openflow3d import-ngsi-ld <entities.json> [-o records.json]
                               the equipment records in an AAS environment or NGSI-LD entities, as a library file
                               { "records": [...] } that equip and build take with --equipment
  openflow3d studio [folder] [--port n] [--host 127.0.0.1] [--parallel n]
                               a local web app over a folder (default: this one): list its scenario and operations
                               files, edit a scenario in the layout editor, run it (KPIs, checks, a Gantt chart of the
                               resources' states), see it in 3D with its heat maps, run replications and comparisons
                               in worker threads, and save edits back (the old file kept as <file>.bak); prints the
                               address to open, with this session's token; --port: default a free one (docs/studio.md)
  openflow3d batch <jobs.json> [-o results-folder] [--parallel n] [--json]
                               run a list of jobs, each a scenario (and its operations file) over a list of seeds, on
                               --parallel worker threads (default: the CPUs less one, at most 8), and write
                               results.json, runs.csv, summary.csv (mean and 95% interval) and differences.csv (for a
                               job with a "baseline") to the folder (default: results beside the jobs file); the same
                               seed gives the same figures as run --seed, whatever --parallel (docs/studio.md)
  openflow3d emulate <scenario.json> --map map.json [--controller-map tags.json] [--modbus [host:]port] [--mqtt ws://broker]
                     [--lockstep | --speed x] [--scan s] [--duration s] [--seed n] [--allow addr,addr]
                     [--test cases.json [--junit out.xml] [--timeout s]] [--json]
                               play the plant for a controller under test (virtual commissioning, docs/emulate.md): serve
                               its sensors and take its actuator commands over a Modbus TCP server (127.0.0.1 unless a host
                               is given) and/or OPC UA PubSub JSON over MQTT, as the map's "emulate" section says;
                               --lockstep: the controller advances the clock through the step register; --scan: latch
                               sensors and apply commands every s seconds (a PLC's scan); --test: run the cases (faults at
                               set times, responses within deadlines) and print pass or fail, exit 1 on a fail; --junit
                               writes JUnit XML for CI. A test tool: never point it at a plant's network
  openflow3d usd <scenario.json> --animate -o <film.usdz|film.usda> [--start s] [--end s] [--fps 30]
                  [--include layout,loads,equipment] [--state-colors] [--precision 6|full] [--max-mb 256] [--seed n] [--estimate]
                  [--embed-scenario]
                               an animated OpenUSD stage of the run: the layout once, and every load, vehicle, aisle
                               shuttle and lift with a time sample per frame (frame k is simulation time start + k / fps;
                               default 0 to 60 s at 30 fps); loads are hidden before they enter and after they leave;
                               --state-colors: vehicles, shuttles and lifts coloured by what they are doing; --precision:
                               decimal places (0 to 12) or full; a file over --max-mb MiB is refused; --estimate prints the
                               size it would have and writes nothing; --embed-scenario writes the scenario into the stage,
                               so import-usd rebuilds it (docs/usd-webgpu.md)
  openflow3d opcua-browse opc.tcp://host:4840 [--root nodeId] [--depth n] [--max n] [--standard] [OPC UA connection options] [--json]
                               list an OPC UA server's nodes (from the Objects folder, 3 levels) with each variable's data type,
                               value and node id, for a bridge map's "opcuaNode" points; read-only; needs node-opcua
    OPC UA connection options: --security Basic256Sha256[:Sign|:SignAndEncrypt] (default None), --pki <folder> (the client's
                               certificate and trust lists), --trust-server (accept an unknown server certificate: tests only),
                               --user <name> with the password in --password-file <file> or OPENFLOW3D_OPCUA_PASSWORD (never on
                               the command line), or --user-cert <cert.pem> --user-key <key.pem>
  openflow3d fleet-control <scenario.json> --broker ws://host:port|memory --vehicles allow.json [--live --i-understand-this-moves-real-vehicles]
                           [--simulate] [--duration s] [--seed n] [--speed x] [-o audit.jsonl] [--json]
                               turn the scenario fleet's dispatch decisions into VDA 5050 orders over MQTT, behind safety guards
                               (allow-list, geofence, rate and length limits, watchdog, stop switch; docs/fleet-control.md);
                               a dry run that publishes nothing unless --live, and --live is refused without
                               --i-understand-this-moves-real-vehicles; for test fleet managers and simulators only;
                               --broker memory: all in this process with simulated vehicles; --simulate: simulated vehicles on
                               the ws:// broker too; -o: the audit log (every message sent or not, with the reason) as JSON lines
  openflow3d schema            print the scenario JSON Schema
  openflow3d deliver <plan.json|plan.csv> [--json] [--csv out.csv] [--access | --doors] [--rule above|rests-on]
                     [--timing] [--handle s] [--rehandle s] [--pallet-move s] [--pallet-move-side s] [--tolerance m]
                     [--support-tolerance m] [--rules rules.json] [--vehicle vehicle.json]
                     [--round round.json [--reorder]] [--strict] [--improve [-o improved.json]]
                               unload a multi-stop delivery load plan stop by stop: cases unloaded and
                               rehandled (moved off and put back to reach them) per stop, fill, totals, and a
                               check that every case comes off once (exit 1 if not); --access also counts
                               pallets moved out of the way at the rear door, --doors at each compartment's
                               own door; --rule rests-on: only cases resting on one (default above: every
                               case above); the counts are checked again independently; --timing: a time per
                               stop from invented default times (park, doors, cases, pallets, hand-truck trips),
                               --handle/--rehandle/--pallet-move set those seconds; --tolerance (default 0.001):
                               slack for touching faces; --support-tolerance (default 0.005): largest gap under a
                               case that still holds it up (layer-built pallets); --csv: one row per stop and pallet;
                               --improve: a greedy heuristic (restack, swap floor places), before and after;
                               --rules: stacking rules (maxHeight, maxWeight, supportFraction, per pallet too):
                               findings when loaded and after each stop (hanging cases settled), checked
                               again independently; --vehicle: weight and balance (a rigid truck or a
                               tractor-trailer, every figure yours): axle group loads, gross, centre of
                               the load and findings at departure and after each stop; --pallet-move-side:
                               seconds to move a pallet at a side door (with --doors; default --pallet-move);
                               --round: the round's timeline (arrival, wait, service, departure per stop)
                               against time windows, breaks and duty-hour findings, and its cost, from
                               travel times, limits and rates you give (no map or traffic service);
                               service is the --timing stop time plus the round's fixed time; --reorder:
                               a bounded swap/2-opt heuristic for the stop order, scored by cost, each
                               order's rehandles counted again (needs a travel matrix and cost rates);
                               --strict: exit 1 if there is any stacking, weight and balance, late or
                               missed window or duty-hour finding (see docs/delivery.md)
  openflow3d energy <scenario.json> [--operations ops.json] [--model energy.json] [--seed n] [--duration s] [--every 900]
                    [--carbon g-per-kWh] [--price per-kWh] [--json] [--csv equipment.csv]
                               electricity the run uses and its CO₂: kWh in all, by kind and by equipment, per load and
                               per order line, a power curve (kW every --every s, default 900) with its peak, and the
                               share used while nothing was being done; --model: figures for your own equipment and
                               the grid (docs/energy.md), else generic default figures (assumptions, said so in the
                               output); --carbon and --price: one figure, or 24 comma-separated (one per hour of the
                               day from midnight), over the file's; --csv: one row per piece of equipment, and the
                               curve beside it in <name>.curve.csv
  openflow3d compose <site.json> [-o scenario.json] [--json]
                               one ordinary scenario from a site file: fragment files with named ports
                               (beside the site file), each placed (at, rotate) under its own id prefix
                               ("cell:pack") and joined port to port; ports that don't meet, unknown
                               fragments or ports, ids used twice and fragments in a loop are errors
                               (schema/compose-v1.json, docs/compose.md); without -o the scenario is printed
  openflow3d merge <base.json> <ours.json> <theirs.json> [-o merged.json] [--prefer ours|theirs] [--json]
                               merge two edits of one scenario (by id, field by field); every conflict is
                               listed with its path and both values; with conflicts nothing is written and
                               the exit code is 1, unless --prefer takes one side for each (still listed);
                               a merged scenario that is not valid is written, listed and exits 1
  openflow3d capacity <scenario.json> [--operations ops.json] --volumes 60,110,160 --levels 3,6,9 --target-time s
                      [--staff crew-or-station] [--shifts shifts.json] [--service-level 0.95] [--seeds 1-3] [--duration s]
                      [--warmup s] [--labour-cost per-hour] [--fixed-cost per-hour] [--currency EUR] [--workers n]
                      [-o curve.json] [--csv curve.csv] [--json]
                               the building's capacity curve for network planning: throughput, share done within
                               --target-time, lead time (mean and 95th percentile), the busiest resource, labour hours
                               and cost per unit, at each offered volume per hour × staffing level (× shift pattern),
                               over the seeds with 95% intervals, and the knee of each level (docs/network.md);
                               --staff: the crew (its size) or station (its places) to staff, default the only crew;
                               several: --staff a,b --levels "a=3+b=2,a=6+b=2"; --shifts: [{ name, shifts }];
                               costs are inputs and are marked so; -o and --csv: the facility capacity file
                               (schema/capacity-curve-v1.json) a network-planning tool reads; --workers: run in parallel
  openflow3d plan-capacity <scenario.json> [--operations ops.json] --forecast forecast.csv|json [--hours h]
                           (--curve curve.json | --levels ... --target-time s [the capacity options])
                           [--csv plan.csv] [--json]
                               for each period of a demand forecast (period, volume, hours, mix:<kind> columns), the
                               fewest people that keep up and meet the service level, from the curve (or one run at
                               the forecast's volumes); --hours: operating hours of a period without its own
                               \`hours\` column;
                               a --curve made from another scenario or operations file is refused unless
                               --allow-mismatch (then it is used with a warning)
  openflow3d cosim <scenario.json> --model cosim.json [--seed n] [--port n | --xml modelDescription.xml]
                               serve the scenario as a co-simulation participant (docs/cosim.md): line-delimited
                               JSON-RPC 2.0 on stdin and stdout, or with --port on 127.0.0.1 only (0 picks a free
                               port, printed on stderr); --model: its variables and what each reads or sets
                               (schema/cosim-model-v1.json); --xml: write them as an FMI 3.0 modelDescription.xml
                               instead (the interface only; no binary FMU is built)
  openflow3d stock-scan <scenario.json> --scan scan.csv|.json --map scan-map.json [--operations ops.json] [--book book.csv]
                        [--now s|HH:MM[:SS]] [--seed n] [--min-confidence 0.8] [--adopt [--duration s] [-o start.json]]
                        [--json] [--strict]
                               an inventory scan export (scanning robot, drone, RFID portal or handheld count) against the
                               book stock, place by place: matches, missing, unexpected, wrong item, quantity differs,
                               empty but booked, occupied but booked empty, count again (low confidence), not scanned;
                               location, item and unit accuracy, and the places to look at, most serious first; the map
                               says the columns, the location pattern, dates and confidence (docs/stock-scan.md); the
                               book is the site's stock at --now (default 0; seconds, or a clock time such as 6:00 or
                               06:30:15), or --book, a warehouse system's export;
                               --adopt: run the site from the book and from the scanned stock (a what-if) and compare
                               the KPIs, -o writes that start stock; --strict: exit 1 if any row was not used
  openflow3d build <scenario.json> -o <scene.html> [--models models.json] [--title text] [--strings strings.json]
                   [--lighting daylight|studio|warehouse|flat] [--heat congestion|utilisation]
                   [--speed n] [--plan] [--dark] [--bottlenecks] [--budget KiB] [--strict] [--proof proof.json]
                   [--equipment library] [--cinema film.json [--assets folder]] [--operations ops.json]
                   [--cameras cameras.json [--include-sensitive-cameras]]
                               one self-contained HTML file: no network, window.render(t) for video;
                               --cinema: a cinema script (camera path or tour, sky and weather, trucks at
                               the docks, a cutaway building; schema/cinema-v1.json, docs/cinema.md); its
                               models, logo and pictures are read from --assets, or beside the script;
                               models.json slots that are never drawn (typos, node:<id> not in the
                               scenario) are warnings, errors with --strict; --proof puts the evidence in
                               the page, where a viewer can repeat the reference run in their own browser;
                               the equipment records the scenario names (equip) go in the page too, shown
                               when a node is clicked (from --equipment, else the generic library);
                               --operations: how the site is run (docs/operations.md): door labels, and buttons for
                               everyone's task and for where they went; not with --cinema or --proof;
                               --cameras: the site's cameras (docs/cameras.md): click one to see what it sees;
                               sensitive cameras (security cameras by default) are left out of the page unless
                               --include-sensitive-cameras; not with --cinema or --operations;
                               a page over --budget KiB (default 2048) is still written, and the exit code is 1
  openflow3d build --bundle <bundle.json> --trust <name.pub.json> -o <page.html> [--title text] [--strings strings.json]
                   [--lighting …] [--heat …] [--speed n] [--plan] [--dark] [--bottlenecks] [--budget KiB]
                               a page that holds a signed (and maybe encrypted) bundle: it checks the signature
                               against --trust, asks the viewer for the key or passphrase in a form on the page
                               (never in the address), then runs the model; see openflow3d bundle, docs/bundles.md
  openflow3d build --target openwop-plugin -o entry.html
                               viewer page for an OpenWOP frontend-plugin pack: reads twin artifacts, type
                               community.openflow3d.canvas.twin3d (the legacy canvas.twin3d too); schema/twin-artifact-v1.json
  openflow3d bundle keys -o <name.key.json> [--public <name.pub.json>] [--owner text]
                               a new Ed25519 key pair for signing bundles: the private key file is readable by
                               you only (0600) and never printed; the public one (default <name>.pub.json) is for viewers
  openflow3d bundle create <scenario.json> [--operations ops.json] [--models models.json] --sign <name.key.json>
                   [--encrypt key --key-file <new.key> | --encrypt passphrase --passphrase-file <file>]
                   [--title t] [--author a] [--model-version v] -o <bundle.json>
                               one signed, tamper-evident file of the model (schema/bundle-v1.json); --encrypt key:
                               AES-256-GCM under a new random key, written to --key-file (0600) to send separately;
                               --encrypt passphrase: the key from a passphrase (PBKDF2-SHA256), read from the file or
                               $OPENFLOW3D_PASSPHRASE, never from the command line
  openflow3d bundle verify <bundle.json> --trust <name.pub.json>[,…] [--key-file f | --passphrase-file f] [--json]
                               the signature against the trusted keys; with the key, the files against their digests too;
                               exit 1 when tampered, untrusted, or the key is wrong
  openflow3d bundle open <bundle.json> --trust <name.pub.json>[,…] [--key-file f | --passphrase-file f] -o <folder>
                               verify, decrypt and write the files into the folder (never over a file there)
  openflow3d import <plan.dxf|layout.json> -o <scenario.json> [--scale m-per-unit] [--process s] [--rate per-hour]
                   [--conveyor-layer regex] [--station-layer regex] [--ids stable|index]
                               a runnable scenario from a CAD plan (conveyor centre lines, station blocks);
                               lists the drawing's layers on stderr; --ids stable (default) keeps ids across
                               re-imports (from DXF handles), index numbers them conveyor1, station1…
  openflow3d import <plan.dxf> --list-layers
                               the drawing's layers with entity counts, and which ones the patterns match
  openflow3d import-ifc <building.ifc> -o <layout.json> [--backdrop backdrop.glb] [--max-triangles n]
                   [--origin auto|keep|x,y,z] [--max-mb n] [--max-seconds s]
                               a building model (IFC2x3 or IFC4) as a layout: walls, columns and racks as obstacles,
                               doors (dock doors marked), spaces as named zones, storeys; --backdrop writes the building
                               in 3D; needs the optional package web-ifc (docs/ifc.md)
  openflow3d import-usd <layout.usda|layout.usdz> -o <layout.json> [--scenario scenario.json] [--backdrop backdrop.glb]
                   [--max-triangles n] [--max-mb n]
                               an OpenUSD layout (experimental): the scenario nodes its prims carry (openflow3d:node), walls,
                               columns and racks as obstacles, and every problem with its prim path; --scenario writes the
                               scenario a stage from usd --embed-scenario carries; --backdrop writes the static meshes in 3D.
                               Binary .usdc is not read: convert it with usdcat (docs/usd-webgpu.md)
  openflow3d assets inspect <model.glb>... [--json]
                               size, bounds, units and up-axis guess, base and origin, and the models.json fix
  openflow3d models add <slot> <model.glb> [--models models.json] [--scenario s.json] [--scale n | --units mm|cm|in|m] [--up y|z]
                               inspect the model and write its entry (src, scale, up, offset) into models.json;
                               the guesses are used unless --scale/--units/--up are given
  openflow3d assets optimize <in.glb> <out.glb> [--simplify 0.5] [--ktx2] [--keep-names]
                               (runs gltfpack, which you install separately)

Times are in simulated seconds. Without --duration, a scenario's own "duration" is used (else 3600).
--duration is at most ${SCENARIO_LIMITS.maxDuration} s (30 days); seeds are whole numbers 0 to ${SCENARIO_LIMITS.maxSeed}.
Every flag is checked, and one a command does not read, or one given twice, is an error.
Errors are one line (or a list of scenario problems); --debug adds the stack trace.
openflow3d <command> --help (or -h) prints that command's usage alone.`;

const args = process.argv.slice(2);
const cmd = args.shift();
const COMMANDS = ['validate', 'run', 'check', 'compare', 'prove', 'verify', 'size', 'equip', 'schema', 'build', 'import', 'assets', 'models', 'deliver', 'energy', 'compose', 'merge', 'import-operations', 'forecast-trucks', 'plan-actual', 'handover', 'work-by-hour', 'try-changes', 'why-late', 'delay-impact', 'find-problems', 'maintenance', 'live-bridge', 'help', 'export-aas', 'export-ngsi-ld', 'import-aas', 'import-ngsi-ld', 'capacity', 'plan-capacity', 'bundle', 'studio', 'batch', 'usd', 'import-ifc', 'import-usd', 'opcua-browse', 'fleet-control', 'emulate', 'cosim', 'stock-scan'];
if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  if (args.length) fail(`${cmd} takes no arguments (got ${args.join(' ')})`);
  // A clone of main prints the same version as the npm release it follows, but can do more: say which it is.
  console.log(existsSync(new URL('../.git', import.meta.url)) ? `${VERSION} (source checkout; may be newer than the npm release ${VERSION})` : VERSION);
  process.exit(0);
}
if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  // Exit only once the help is written: it is longer than a pipe's 8 KiB buffer, and process.exit()
  // right after console.log cut `openflow3d --help | less` (and a test reading it) at 8 KiB.
  process.stdout.write(`${HELP}\n`, () => process.exit(0));
  await new Promise(() => {});
}
if (!COMMANDS.includes(cmd))
  fail(`unknown command "${cmd}"${cmd.startsWith('-') ? ' (give the command first, then its options)' : ''}; commands: ${COMMANDS.filter((c) => c !== 'help').join(', ')} (see openflow3d --help)`);
// `openflow3d <command> --help` (or -h): that command's lines of the help, each usage line with the
// indented lines under it.
if (args.includes('--help') || args.includes('-h')) {
  const lines = [];
  let mine = false;
  for (const line of HELP.split('\n')) {
    if (/^ {2}openflow3d /.test(line)) mine = line.startsWith(`  openflow3d ${cmd} `) || line === `  openflow3d ${cmd}`;
    else if (!/^ {3,}\S/.test(line)) mine = false;
    if (mine) lines.push(line);
  }
  process.stdout.write(`Usage:\n${lines.join('\n')}\n\nSee openflow3d --help for every command and the notes on times, seeds and flags.\n`, () => process.exit(0));
  await new Promise(() => {});
}
const flags = {};
const BOOL = new Set(['json', 'ktx2', 'keep-names', 'plan', 'dark', 'bottlenecks', 'strict', 'list-layers', 'debug', 'quick', 'list', 'access', 'improve', 'reorder', 'doors', 'timing', 'no-fixes', 'animate', 'state-colors', 'estimate', 'embed-scenario', 'include-sensitive-cameras', 'trust-server', 'standard', 'live', 'i-understand-this-moves-real-vehicles', 'simulate', 'lockstep', 'adopt', 'allow-mismatch', 'limits']);
const files = [];
// A flag given twice is an error (it used to take the last silently: --seed 1 --seed 2 ran seed 2).
const setFlag = (key, value) => {
  if (key in flags) fail(`--${key === 'out' ? 'o' : key} is given twice; give it once`);
  flags[key] = value;
};
const KNOWN = new Set([...BOOL, 'out', 'duration', 'seed', 'every', 'csv', 'history', 'states', 'activities', 'arrivals', 'models', 'title', 'strings', 'lighting', 'heat', 'speed', 'budget', 'target', 'scale', 'process', 'rate', 'conveyor-layer', 'station-layer', 'simplify', 'seeds', 'warmup', 'ids', 'scenario', 'units', 'up', 'streams', 'reference', 'equipment', 'proof', 'demand', 'max-utilisation', 'max-stations', 'hours', 'page', 'use', 'ledger', 'handle', 'rehandle', 'pallet-move', 'pallet-move-side', 'tolerance', 'rule', 'support-tolerance', 'rules', 'vehicle', 'round', 'cinema', 'assets', 'operations', 'trucks', 'orders', 'start', 'docks', 'area', 'now', 'ahead', 'until', 'changes', 'truck', 'delay', 'arrives', 'jobs', 'days', 'model', 'carbon', 'price', 'map', 'controller-map', 'mode', 'replay', 'modbus', 'mqtt', 'prefer', 'id-base', 'scenario-id', 'volumes', 'levels', 'staff', 'shifts', 'target-time', 'service-level', 'labour-cost', 'fixed-cost', 'currency', 'workers', 'forecast', 'curve', 'bundle', 'trust', 'sign', 'encrypt', 'key-file', 'passphrase-file', 'author', 'model-version', 'owner', 'public', 'port', 'host', 'parallel', 'fps', 'end', 'include', 'precision', 'max-mb', 'backdrop', 'max-triangles', 'origin', 'max-seconds', 'cameras', 'opcua', 'security', 'user', 'password-file', 'user-cert', 'user-key', 'pki', 'root', 'depth', 'max', 'broker', 'vehicles', 'scan', 'allow', 'test', 'junit', 'timeout', 'xml', 'book', 'min-confidence']);
// An option's value is the next argument, unless that is another option: `--csv --json` is --csv without
// its value (an error), not a file named "--json".
const valueAfter = (i, name) => (args[i + 1] === undefined || args[i + 1].startsWith('--') ? fail(`${name} needs a value${name === '-o' ? ' (the file to write)' : ''}`) : args[i + 1]);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  // Before anything echoes it: a password on the command line shows in process lists and shell history.
  if (/^--(password|pass|pw)(=|$)/.test(a)) fail(`${a.split('=')[0]} is not accepted: a password on the command line shows in process lists. Put it in a file for --password-file (one line, chmod 600) or in OPENFLOW3D_OPCUA_PASSWORD`);
  if (a === '-o' || a === '--o') setFlag('out', valueAfter(i++, '-o'));
  else if (a.startsWith('--')) {
    const key = a.slice(2);
    if (BOOL.has(key)) setFlag(key, true);
    else if (KNOWN.has(key)) setFlag(key, valueAfter(i++, a));
    else setFlag(key, args[++i]);
  } else files.push(a);
}
for (const k of Object.keys(flags)) {
  if (!KNOWN.has(k)) fail(`unknown option --${k} (see openflow3d --help)`);
  if (!BOOL.has(k) && flags[k] === undefined) fail(`--${k} needs a value`);
}
// The flags each command reads: any other is an error, not silently ignored (--every without
// --csv, --budget on run). --debug goes with every command.
const FOR = {
  validate: ['strict', 'operations'],
  run: ['duration', 'seed', 'every', 'csv', 'history', 'states', 'activities', 'json', 'limits', 'strict', 'streams', 'operations'],
  check: ['duration', 'seed', 'json', 'strict', 'streams', 'operations'],
  'forecast-trucks': ['operations', 'arrivals', 'start', 'now', 'until', 'seed', 'seeds', 'json'],
  handover: ['operations', 'arrivals', 'start', 'now', 'ahead', 'seed', 'seeds', 'out', 'json'],
  'plan-actual': ['operations', 'arrivals', 'start', 'now', 'until', 'seed', 'seeds', 'json'],
  maintenance: ['operations', 'jobs', 'days', 'seeds', 'json'],
  'find-problems': ['operations', 'duration', 'seed', 'streams', 'json'],
  'why-late': ['operations', 'truck', 'duration', 'seed', 'seeds', 'no-fixes', 'json'],
  'try-changes': ['operations', 'changes', 'duration', 'seeds', 'json'],
  'delay-impact': ['operations', 'truck', 'delay', 'arrives', 'duration', 'seeds', 'no-fixes', 'json'],
  'work-by-hour': ['operations', 'duration', 'every', 'seeds', 'json'],
  'import-operations': ['operations', 'trucks', 'orders', 'out', 'start', 'docks', 'area', 'json', 'strict'],
  compare: ['operations', 'duration', 'seed', 'seeds', 'warmup', 'streams', 'json'],
  prove: ['operations', 'out', 'seeds', 'duration', 'warmup', 'reference', 'equipment', 'ledger', 'json', 'strict'],
  verify: ['operations', 'proof', 'equipment', 'quick'],
  size: ['demand', 'process', 'out', 'proof', 'page', 'max-utilisation', 'max-stations', 'hours', 'json'],
  equip: ['use', 'out', 'equipment', 'list'],
  compose: ['out', 'json'],
  merge: ['out', 'prefer', 'json'],
  'export-aas': ['out', 'equipment', 'id-base'],
  'export-ngsi-ld': ['out', 'equipment', 'scenario-id'],
  'import-aas': ['out'],
  'import-ngsi-ld': ['out'],
  energy: ['operations', 'model', 'seed', 'duration', 'streams', 'every', 'carbon', 'price', 'json', 'csv'],
  'stock-scan': ['operations', 'scan', 'map', 'book', 'now', 'seed', 'min-confidence', 'adopt', 'duration', 'out', 'json', 'strict'],
  'live-bridge': ['map', 'controller-map', 'scenario', 'mode', 'seed', 'duration', 'speed', 'out', 'modbus', 'mqtt', 'replay', 'opcua', ...OPCUA_CONNECT_FLAGS, 'json'],
  'opcua-browse': ['root', 'depth', 'max', 'standard', ...OPCUA_CONNECT_FLAGS, 'json'],
  capacity: ['operations', 'volumes', 'levels', 'staff', 'shifts', 'target-time', 'service-level', 'seeds', 'duration', 'warmup', 'streams', 'labour-cost', 'fixed-cost', 'currency', 'workers', 'out', 'csv', 'json'],
  'plan-capacity': ['operations', 'forecast', 'hours', 'curve', 'allow-mismatch', 'levels', 'staff', 'shifts', 'target-time', 'service-level', 'seeds', 'duration', 'warmup', 'streams', 'labour-cost', 'fixed-cost', 'currency', 'workers', 'csv', 'json'],
  cosim: ['model', 'seed', 'port', 'xml'],
  emulate: ['map', 'controller-map', 'modbus', 'mqtt', 'lockstep', 'speed', 'scan', 'duration', 'seed', 'allow', 'test', 'junit', 'timeout', 'json'],
  'fleet-control': ['broker', 'vehicles', 'live', 'i-understand-this-moves-real-vehicles', 'simulate', 'seed', 'duration', 'speed', 'out', 'json'],
  deliver: ['json', 'csv', 'access', 'doors', 'rule', 'timing', 'improve', 'out', 'handle', 'rehandle', 'pallet-move', 'pallet-move-side', 'tolerance', 'support-tolerance', 'rules', 'vehicle', 'round', 'reorder', 'strict'],
  studio: ['port', 'host', 'parallel'],
  batch: ['out', 'parallel', 'json'],
  usd: ['animate', 'out', 'start', 'end', 'fps', 'include', 'state-colors', 'precision', 'max-mb', 'seed', 'estimate', 'embed-scenario'],
  schema: [],
  build: ['operations', 'cinema', 'assets', 'proof', 'equipment', 'out', 'models', 'title', 'strings', 'lighting', 'heat', 'speed', 'plan', 'dark', 'bottlenecks', 'budget', 'strict', 'target', 'cameras', 'include-sensitive-cameras'],
  import: ['out', 'scale', 'process', 'rate', 'conveyor-layer', 'station-layer', 'ids', 'list-layers'],
  'import-ifc': ['out', 'backdrop', 'max-triangles', 'origin', 'max-mb', 'max-seconds'],
  'import-usd': ['out', 'scenario', 'backdrop', 'max-triangles', 'max-mb'],
  'assets inspect': ['json'],
  'assets optimize': ['simplify', 'ktx2', 'keep-names'],
  'models add': ['models', 'scenario', 'scale', 'units', 'up'],
  // A page from a signed bundle: the scenario is in the bundle; no proof, operations or models beside it.
  'build --bundle': ['bundle', 'trust', 'out', 'title', 'strings', 'lighting', 'heat', 'speed', 'plan', 'dark', 'bottlenecks', 'budget'],
  'bundle keys': ['out', 'public', 'owner'],
  'bundle create': ['out', 'operations', 'models', 'sign', 'encrypt', 'key-file', 'passphrase-file', 'title', 'author', 'model-version'],
  'bundle open': ['out', 'trust', 'key-file', 'passphrase-file'],
  'bundle verify': ['trust', 'key-file', 'passphrase-file', 'json'],
  // The viewer entry holds no scene: it takes no proof, no style flags, only where to write it.
  'build --target openwop-plugin': ['target', 'out'],
};
const usedBy = cmd === 'assets' || cmd === 'models' || cmd === 'bundle' ? `${cmd} ${files[0]}` : cmd === 'build' && flags.target === 'openwop-plugin' ? 'build --target openwop-plugin' : cmd === 'build' && flags.bundle !== undefined ? 'build --bundle' : cmd;
if (FOR[usedBy])
  for (const k of Object.keys(flags))
    if (k !== 'debug' && !FOR[usedBy].includes(k)) fail(`--${k === 'out' ? 'o' : k} does not apply to ${usedBy}${k === 'every' ? ' (it sets the --csv interval of run)' : ''} (see openflow3d --help)`);
// Flags that must be > 0 (not just ≥ 0), and upper bounds.
const POSITIVE = new Set(['duration', 'every', 'scale', 'budget', 'speed', 'simplify', 'demand', 'max-utilisation', 'max-stations', 'hours', 'target-time', 'service-level', 'workers', 'max-triangles', 'max-mb', 'max-seconds']);
// --scale is metres per drawing unit (import) or the model's scale (models add): micrometres to 10 km either way.
const MAX = { tolerance: 0.1, 'support-tolerance': 0.1, handle: 86_400, rehandle: 86_400, 'pallet-move': 86_400, 'pallet-move-side': 86_400, duration: SCENARIO_LIMITS.maxDuration, seed: SCENARIO_LIMITS.maxSeed, simplify: 1, rate: SCENARIO_LIMITS.maxRate, scale: 10_000, warmup: SCENARIO_LIMITS.maxDuration, every: SCENARIO_LIMITS.maxDuration, process: SCENARIO_LIMITS.maxDuration, 'target-time': SCENARIO_LIMITS.maxDuration, 'service-level': 1, workers: 64 };
const MIN = { scale: 0.000001 };
/** A plain decimal number ("12", "0.5", "1e3"); not hex, binary, octal, "Infinity" or blank, which Number() would take. */
const DECIMAL = /^[+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const num = (k) => {
  if (flags[k] === undefined) return undefined;
  if (!DECIMAL.test(flags[k])) fail(`--${k} must be a decimal number, not "${flags[k]}"`);
  const v = Number(flags[k]);
  if (k === 'seed') {
    if (!/^\d+$/.test(flags[k].trim()) || !Number.isSafeInteger(v) || v > MAX.seed) fail(`--seed must be a whole number from 0 to ${MAX.seed}, not "${flags[k]}"`);
    return v;
  }
  if (!Number.isFinite(v) || v < 0 || (POSITIVE.has(k) && v === 0)) fail(`--${k} must be ${POSITIVE.has(k) ? 'a number > 0' : 'a non-negative number'}, not "${flags[k]}"`);
  if (MAX[k] !== undefined && v > MAX[k]) fail(`--${k} must be at most ${MAX[k]}${k === 'duration' ? ' s (30 days)' : k === 'rate' ? ' per hour' : ''}, not ${flags[k]}`);
  if (MIN[k] !== undefined && v < MIN[k]) fail(`--${k} must be at least ${MIN[k]}, not ${flags[k]}`);
  return v;
};
/**
 * A time option, the same way in every command: seconds (5400, 5400s), a clock
 * time of simulated time (1:30, past 24 for the next day) or a duration (90m,
 * 90min, 1.5h). `wrong` is the message for anything else.
 */
const timeFlag = (k, wrong = `--${k} must be seconds (5400), a time such as 1:30, or a duration such as 90m or 1.5h, not "${flags[k]}"`) => {
  const v = flags[k];
  if (v === undefined) return undefined;
  const s = String(v).trim();
  const clock = /^(\d+):([0-5]\d)$/.exec(s);
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60;
  if (DECIMAL.test(s)) return Number(s);
  const span = /^(\d+(?:\.\d+)?|\.\d+)(s|m|min|h)$/.exec(s);
  if (span) return Number(span[1]) * ({ m: 60, min: 60, h: 3600 }[span[2]] ?? 1);
  fail(wrong);
};
// Every number given is checked now, whether or not this run reads it.
for (const k of ['duration', 'seed', 'every', 'budget', 'speed', 'scale', 'process', 'rate', 'simplify', 'warmup', 'demand', 'max-utilisation', 'max-stations', 'hours', 'handle', 'rehandle', 'pallet-move', 'pallet-move-side', 'tolerance', 'support-tolerance', 'target-time', 'service-level', 'labour-cost', 'fixed-cost', 'workers', 'max-triangles', 'max-mb', 'max-seconds']) num(k);
if (flags.every !== undefined && flags.csv === undefined && cmd !== 'work-by-hour' && cmd !== 'energy') fail('--every sets how often --csv records the KPIs; give --csv too');
if (flags.target !== undefined && flags.target !== 'openwop-plugin') fail(`--target must be openwop-plugin, not "${flags.target}" (leave it out for a scene page)`);

/** --every: at least the scenario's time step (one row per step at most; a smaller value made the recorder spin). */
const everyFlag = (spec) => {
  const every = num('every') ?? 60;
  const dt = spec.dt ?? 0.02;
  if (every < dt) fail(`--every must be at least the time step (${dt} s): the KPIs are recorded at most once a step, not ${flags.every}`);
  return every;
};

/** --streams: "shared" or "separate" (default: the scenario's own `streams`). */
const streamsFlag = () => {
  if (flags.streams === undefined) return undefined;
  if (flags.streams !== 'shared' && flags.streams !== 'separate') fail(`--streams must be "shared" or "separate", not "${flags.streams}"`);
  return flags.streams;
};
const regex = (k) => {
  if (!flags[k]) return undefined;
  try {
    return new RegExp(flags[k], 'i');
  } catch (e) {
    fail(`--${k}: not a valid regular expression (${e.message})`);
  }
};

function read(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    fail(`${file}: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${file}: not valid JSON (${e.message})`);
  }
}

/** The equipment library: --equipment (a JSON file of records, or a folder of record files), else the generic library. */
function equipmentLibrary() {
  const at = flags.equipment ?? GENERIC_LIBRARY;
  if (!existsSync(at)) fail(`${at}: no such file or folder`);
  if (statSync(at).isDirectory()) {
    const out = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (e.isDirectory()) walk(join(dir, e.name));
        else if (e.name.endsWith('.json')) {
          const r = read(join(dir, e.name));
          if (r && typeof r === 'object' && typeof r.openebf === 'string' && r.class !== undefined) out.push(r);
        }
      }
    };
    walk(at);
    if (!out.length) fail(`${at}: no OpenEBF records found in this folder`);
    return out;
  }
  const records = recordsIn(read(at));
  if (!records) fail(`${at}: must be an OpenEBF record, a list of records, or { "records": [...] }`);
  return records;
}

const MAX_SEEDS = 1000;
/** "1-10", "5" (1 to 5) or "1,4,9" -> a list of distinct seeds. */
function seedList(v) {
  let out;
  const count = (n) => (n > MAX_SEEDS ? fail(`--seeds: at most ${MAX_SEEDS} replications, not ${n}`) : n);
  if (/^\d+$/.test(v)) out = Array.from({ length: count(Number(v)) }, (_, i) => i + 1);
  else if (/^\d+-\d+$/.test(v)) {
    const [a, b] = v.split('-').map(Number);
    out = b >= a ? Array.from({ length: count(b - a + 1) }, (_, i) => a + i) : [];
  } else if (/^\d+(,\d+)+$/.test(v)) out = v.split(',').map(Number);
  if (!out || out.length < 2) fail(`--seeds must give two or more seeds, as a count ("10"), a range ("1-10") or a list ("1,2,3"), not "${v}"`);
  const big = out.find((s) => !Number.isSafeInteger(s) || s > SCENARIO_LIMITS.maxSeed);
  if (big !== undefined) fail(`--seeds: seed ${big} is more than ${SCENARIO_LIMITS.maxSeed}`);
  const dup = out.find((s, i) => out.indexOf(s) !== i);
  if (dup !== undefined) fail(`--seeds: seed ${dup} is given twice; replications need distinct seeds (the same seed repeats the same run, so the interval would be falsely narrow)`);
  count(out.length);
  return out;
}

/** The --operations file, read; undefined without the flag. It belongs to one scenario. */
function operationsFlag() {
  if (flags.operations === undefined) return undefined;
  if (files.length > 1) fail(`--operations goes with one scenario file, not ${files.length}`);
  return read(flags.operations);
}
/** The trucks that have really come (--arrivals), read for these operations. Rows not used are named on stderr. */
function arrivalsFlag(operations, scenario) {
  if (flags.arrivals === undefined) return flags.start === undefined ? undefined : fail('--start goes with --arrivals');
  const wrong = validateOperations(operations, scenario);
  if (wrong.length) fail(wrong.map((i) => `${i.path}: ${i.message}`).join('\n'));
  let csv;
  try {
    csv = readFileSync(flags.arrivals, 'utf8');
  } catch (e) {
    fail(`${flags.arrivals}: ${e.message}`);
  }
  const r = importArrivals(operations, csv, { start: flags.start });
  for (const i of r.issues) console.error(`⚠ ${flags.arrivals}, line ${i.line}: ${i.message}; not used`);
  return r.arrivals;
}
const issuesOf = (spec, ops) => (ops === undefined ? validateScenario(spec) : validateOperations(ops, spec));
const buildWith = (sim, spec, ops) => (ops === undefined ? buildScenario(sim, spec) : buildOperations(sim, spec, ops));
const kpiIssuesOf = (sim, built) => (built.operations ? validateOperationsKpis(sim, built) : validateKpis(sim, built));

/** KPI warnings (names nothing records); true when there were any. */
function kpiWarnings(file, sim, built) {
  const issues = kpiIssuesOf(sim, built);
  for (const i of issues) console.error(`${flags.strict ? '✗' : '⚠'} ${file}: ${i.path}: ${i.message}`);
  return issues.length > 0;
}

/** One line: what is missing, then the command's usage. */
/** The round's timeline, findings, cost and variability for `deliver --round`. */
function printRound(t, source, timed, reorder) {
  // To the minute in the table; the JSON has the seconds.
  const clock = (x) => formatClock(Math.round(x / 60) * 60);
  const min = (x) => (x / 60).toFixed(1);
  console.log(`Round (${source}${t.name ? `: ${t.name}` : ''}): leaves ${clock(t.depart)}, back ${clock(t.return.arrival)}; ${(t.totals.dutySeconds / 3600).toFixed(2)} h on duty, ${(t.totals.drivingSeconds / 3600).toFixed(2)} h driving`);
  if (!timed) console.log('  service is the round\'s fixed time only (give --timing or --handle for each stop\'s unload time)');
  const w = Math.max(4, ...t.stops.map((s) => s.stop.length));
  const head = ['drive min', 'arrive', 'window', 'wait min', 'start', 'service min', 'leave', 'late min', 'status'];
  const widths = [9, 6, 11, 8, 6, 11, 6, 8, 9];
  const row = (cells) => cells.map((c, i) => String(c).padStart(widths[i])).join('  ');
  console.log(`  ${'stop'.padEnd(w)}  ${row(head)}`);
  for (const s of t.stops) console.log(`  ${s.stop.padEnd(w)}  ${row([min(s.legSeconds), clock(s.arrival), s.window ? `${clock(s.window[0])}–${clock(s.window[1])}` : '-', min(s.waitSeconds), clock(s.serviceStart), min(s.service.total), clock(s.departure), s.lateMinutes ? s.lateMinutes.toFixed(1) : '0', s.status])}`);
  console.log(`  ${'depot'.padEnd(w)}  ${row([min(t.return.legSeconds), clock(t.return.arrival), '', '', '', '', '', '', ''])}`.trimEnd());
  for (const b of t.breaks) console.log(`  break ${clock(b.start)}–${clock(b.end)} at ${b.at}${b.kind === 'wait' ? ' (a wait for the window, long enough to count)' : ''}`);
  const real = t.findings.filter((f) => f.code !== 'early-wait');
  if (!t.findings.length) console.log('  no round findings ✓');
  for (const f of t.findings) console.log(`  ${f.code}${f.stop ? ` (${f.stop})` : ''}: ${f.message}`);
  if (t.findings.length && !real.length) console.log('  no late or missed windows and no duty-hour findings ✓');
  if (t.cost) {
    const c = t.cost;
    const cur = t.currency ? ` ${t.currency}` : '';
    const money = (x) => x.toFixed(2);
    const parts = [['driver', c.driver], ['overtime', c.overtime], ['distance', c.distance], ['tolls', c.tolls], ['stops', c.stops], ['late', c.latePenalty], ['missed', c.missedPenalty], ['redelivery', c.redelivery]].filter(([, v]) => v);
    console.log(`  cost (your rates)${cur}: ${money(c.total)} = ${parts.map(([k, v]) => `${k} ${money(v)}`).join(' + ') || '0'}; ${c.paidHours.toFixed(2)} h paid (${c.overtimeHours.toFixed(2)} overtime), ${c.km} km`);
  }
  const v = t.variability;
  if (v) {
    console.log(`  ${v.replications} seeded runs (seed ${v.seed}): back at ${clock(v.returnTime.mean)} on average, ${clock(v.returnTime.p95)} at the 95th percentile; duty-hour findings in ${(v.dutyFindingRate * 100).toFixed(1)}% of runs${v.cost ? `; mean cost ${v.cost.total.toFixed(2)}` : ''}`);
    console.log(`    ${'stop'.padEnd(w)}  ${['on time', 'late', 'missed', 'mean late min', 'p95 late min'].map((x) => x.padStart(13)).join('  ')}`);
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    for (const s of v.stops) console.log(`    ${s.stop.padEnd(w)}  ${[pct(s.onTimeRate), pct(s.lateRate), pct(s.missedRate), s.meanLateMinutes.toFixed(1), s.p95LateMinutes.toFixed(1)].map((x) => x.padStart(13)).join('  ')}`);
  }
  if (reorder) {
    const b = reorder.before;
    const a = reorder.after;
    const kind = reorder.exhaustive ? 'every order tried: the optimum' : 'a heuristic, not an optimum';
    if (!reorder.improved) console.log(`  Stop order (${reorder.exhaustive ? 'every order tried' : 'a heuristic'}): no cheaper order found in ${reorder.evaluations} orders tried${reorder.fixed.length ? `; kept in place: ${reorder.fixed.join(', ')}` : ''}`);
    else {
      console.log(`  Stop order (${kind}): ${a.order.join(' → ')}`);
      console.log(`    cost ${b.cost.toFixed(2)} → ${a.cost.toFixed(2)}, rehandles ${b.rehandled} → ${a.rehandled}${b.palletMoves || a.palletMoves ? `, pallet moves ${b.palletMoves} → ${a.palletMoves}` : ''}, late ${b.late} → ${a.late}, missed ${b.missed} → ${a.missed}, back ${clock(b.returnTime)} → ${clock(a.returnTime)}; ${reorder.evaluations} orders tried${reorder.fixed.length ? `; kept in place: ${reorder.fixed.join(', ')}` : ''}`);
    }
  }
}

function usage(what, syntax) {
  fail(`openflow3d ${cmd}: ${what}. Usage: openflow3d ${syntax} (see openflow3d --help)`);
}

/**
 * Where a model's point lands as fitModel draws it, before any offset: turned by `rotation` (degrees,
 * Euler order ZYX) after a Z-up model is stood up, then scaled, then turned by `rotateY` (degrees).
 */
function drawnAt([x, y, z], up, rotation, scale, rotateY) {
  if (up === 'z') [y, z] = [z, -y];
  if (rotation) {
    const [ax, ay, az] = rotation.map((d) => (d * Math.PI) / 180);
    [y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)];
    [x, z] = [x * Math.cos(ay) + z * Math.sin(ay), -x * Math.sin(ay) + z * Math.cos(ay)];
    [x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)];
  }
  const s = Array.isArray(scale) ? scale : [scale, scale, scale];
  [x, y, z] = [x * s[0], y * s[1], z * s[2]];
  const t = ((rotateY ?? 0) * Math.PI) / 180;
  return [x * Math.cos(t) + z * Math.sin(t), y, -x * Math.sin(t) + z * Math.cos(t)];
}

/**
 * Exit with `code` once standard output is written. process.exit() at once cuts a long --json
 * written to a pipe off at the pipe's buffer (64 KiB on macOS).
 */
function exitAfterOutput(code) {
  process.exitCode = code;
  process.stdout.write('', () => process.exit(code));
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/** Whether two paths name the same file: the same resolved path, or (both existing) the same file through a link or a case-insensitive name. */
function sameFile(a, b) {
  if (resolve(a) === resolve(b)) return true;
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/** Refuse an output file whose folder doesn't exist, naming the option. */
function outFolder(option, path) {
  if (path && !existsSync(dirname(resolve(path)))) fail(`${option} ${path}: the folder ${dirname(path)} does not exist`);
}

/**
 * Refuse to write over an input, or to write two outputs to one file. Each is
 * [name, path] (a path left out is skipped); sameFile sees through links.
 */
function noClobber(inputs, outputs) {
  const outs = outputs.filter(([, p]) => p);
  // Before any work: a run of minutes that ends in "no such file or directory" is lost.
  for (const [o, op] of outs) outFolder(o, op);
  for (const [o, op] of outs)
    for (const [i, ip] of inputs) if (ip && sameFile(ip, op)) fail(`${op}: the ${o === '-o' ? '' : `${o} `}output is the input file ${ip} (${i}); write it to another file`);
  outs.forEach(([a, ap], k) => {
    for (const [b, bp] of outs.slice(k + 1)) if (sameFile(ap, bp)) fail(`${ap}: ${a} and ${b} name the same file; give each its own`);
  });
}

/**
 * models add --scenario: warn when a load:<kind> or vehicle:<kind> slot names a
 * kind the scenario never gives (a warning, as code and policies can make
 * other kinds). Kinds: each load, case, pallet and fill load's "kind", the
 * defaults ("load", "tote" for aisle fills, "case", "pallet"), and fleet kinds.
 */
function kindWarning(slot, spec) {
  const [prefix, kind] = slot.split(/:(.*)/s);
  if (prefix !== 'load' && prefix !== 'vehicle') return;
  const kinds = new Set(prefix === 'load' ? ['load', 'tote', 'case', 'pallet'] : []);
  for (const n of spec.nodes ?? []) {
    if (prefix === 'vehicle') {
      if (n.type === 'fleet') kinds.add(n.kind ?? 'amr');
      continue;
    }
    for (const l of [n.load, n.case, n.pallet, n.fill?.load]) if (typeof l?.kind === 'string') kinds.add(l.kind);
  }
  if (!kinds.has(kind)) console.error(`⚠ ${flags.scenario} never makes a ${prefix === 'load' ? 'load' : 'vehicle'} of kind "${kind}" (it has ${[...kinds].map((k) => `"${k}"`).join(', ') || 'none'}): "${slot}" may never be drawn`);
}

/** compare: fail when the baseline has no KPIs or a variant shares none of its KPI names (nothing to compare). */
function noSharedKpis(variants) {
  const names = (v) => (Array.isArray(v.scenario.kpis) ? v.scenario.kpis.map((k) => k.name) : []);
  const base = names(variants[0]);
  if (!base.length) fail(`${variants[0].name}: the baseline has no kpis, so there is nothing to compare; add a "kpis" list`);
  for (const v of variants.slice(1)) {
    const own = names(v);
    if (!own.some((n) => base.includes(n)))
      fail(`${v.name}: no KPI names in common with the baseline ${variants[0].name} (baseline: ${base.map((n) => `"${n}"`).join(', ')}; ${v.name}: ${own.map((n) => `"${n}"`).join(', ') || 'none'}); KPIs are compared by name`);
  }
}

const MARK = { pass: '✓', warn: '⚠', fail: '✗', skip: '-' };

/** Validate, build, run with a FlowMonitor, and sanity-check: every finding as { name, status, detail }. */
function checkScenario(file, spec, ops) {
  const checks = [];
  const issues = issuesOf(spec, ops);
  if (issues.length) {
    checks.push({ name: 'valid', status: 'fail', detail: issues.map((i) => `${i.path}: ${i.message}`).join('; ') });
    return { checks, kpis: {}, seed: undefined, duration: 0 };
  }
  checks.push({ name: 'valid', status: 'pass', detail: 'The scenario is valid.' });
  let sim;
  let built;
  try {
    sim = new Simulation({ seed: num('seed') ?? spec.seed, dt: spec.dt, streams: streamsFlag() ?? spec.streams });
    built = buildWith(sim, spec, ops);
  } catch (e) {
    checks.push({ name: 'builds', status: 'fail', detail: e.message });
    return { checks, kpis: {}, seed: undefined, duration: 0 };
  }
  const kpiIssues = kpiIssuesOf(sim, built);
  checks.push(
    kpiIssues.length
      ? { name: 'KPI names', status: 'warn', detail: kpiIssues.map((i) => `${i.path}: ${i.message}`).join('; ') }
      : { name: 'KPI names', status: 'pass', detail: 'Every KPI reads something the simulation records.' },
  );
  const monitor = new FlowMonitor(sim);
  const duration = num('duration') ?? spec.duration ?? 3600;
  // As run says: a run shorter than half a step checks nothing.
  if (Math.round(duration / sim.dt) < 1) fail(`--duration ${duration} s is less than half a step (dt ${sim.dt} s): nothing would run`);
  sim.run(duration);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  checks.push(...withStatic(spec, sanityChecks(sim, monitor, kpis), ops));
  // Build warnings (settings that are valid but probably wrong, e.g. crew breaks in minutes), as MCP check_scenario gives them.
  for (const w of built.warnings ?? []) checks.push({ name: 'settings', status: 'warn', detail: w });
  return { checks, kpis, seed: sim.seed, duration };
}

const RANK = { pass: 0, skip: 0, warn: 1, fail: 2 };
/**
 * The run's sanity checks with the static ones (reachable destinations, a
 * coarse time step) folded in: a static check with the same name as a run
 * check replaces it when it is worse, else it is added.
 */
function withStatic(spec, checks, ops) {
  const out = [...checks];
  for (const c of ops === undefined ? staticChecks(spec) : operationsChecks(spec, ops)) {
    const i = out.findIndex((x) => x.name === c.name);
    if (i < 0) out.push(c);
    else if (RANK[c.status] > RANK[out[i].status]) out[i] = c;
  }
  return out;
}

const worstOf = (checks) => (checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass');

/** The DXF's layers as lines of text, marking which pattern each matches. */
function layerTable(layers, conv, st) {
  const w = Math.max(5, ...layers.map((l) => l.name.length));
  return layers.map((l) => {
    const role = conv.test(l.name) ? '→ conveyors' : st.test(l.name) ? '→ stations' : '';
    const types = Object.entries(l.types).map(([t, n]) => `${n} ${t}`).join(', ');
    return `  ${l.name.padEnd(w)}  ${String(l.entities).padStart(5)}  ${types}${role ? `  ${role}` : ''}`;
  });
}

function fmt(v) {
  if (!Number.isFinite(v)) return '—';
  return Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US');
}

/** A ready meshopt decoder (from three, when installed), so skinned quantized models get their true size. */
async function meshoptDecoder() {
  try {
    const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js');
    await MeshoptDecoder.ready;
    return MeshoptDecoder;
  } catch {
    return undefined;
  }
}

async function main() {
switch (cmd) {
  case 'import': {
    if (files.length !== 1) usage(`give one drawing or layout file${files.length ? `, not ${files.length}` : ''}`, 'import <plan.dxf|layout.json> -o <scenario.json>');
    if (!flags.out && !flags['list-layers']) usage('give -o <scenario.json> for the scenario, or --list-layers', 'import <plan.dxf|layout.json> -o <scenario.json>');
    if (flags.ids !== undefined && !['stable', 'index'].includes(flags.ids)) fail(`--ids must be stable or index, not "${flags.ids}"`);
    const f = files[0];
    noClobber([['the drawing', f]], [['-o', flags.out]]);
    let layout;
    if (/\.(dxf|dwg)$/i.test(f)) {
      let text;
      try {
        text = readFileSync(f, 'utf8');
      } catch (e) {
        fail(`${f}: ${e.message}`);
      }
      // The same defaults as dxfToLayout.
      const conv = regex('conveyor-layer') ?? /conv|belt|roller/i;
      const st = regex('station-layer') ?? /stat|pick|pack|work/i;
      let layers;
      try {
        layers = dxfLayers(text);
        layout = dxfToLayout(text, { scale: num('scale'), conveyorLayer: conv, stationLayer: st, stableIds: flags.ids !== 'index', onWarning: (m) => console.error(`⚠ ${f}: ${m}`) });
      } catch (e) {
        fail(`${f}: ${e.message}`);
      }
      const table = layerTable(layers, conv, st);
      if (flags['list-layers']) {
        console.log(`${f}: ${layers.length} layer${layers.length === 1 ? '' : 's'} with entities (conveyors: ${conv}, stations: ${st})`);
        for (const l of table) console.log(l);
        break;
      }
      const none = [];
      if (flags['conveyor-layer'] !== undefined && !layers.some((l) => conv.test(l.name))) none.push(`--conveyor-layer ${conv} matches no layer`);
      if (flags['station-layer'] !== undefined && !layers.some((l) => st.test(l.name))) none.push(`--station-layer ${st} matches no layer`);
      if (!none.length && !layout.conveyors.length) none.push(`no conveyor lines found (conveyor layers: ${conv})`);
      if (none.length) fail(`${f}: ${none.join('; ')}. The drawing's layers:\n${table.join('\n')}\nPick them with --conveyor-layer and --station-layer (regular expressions, case-insensitive).`);
      console.error(`${f}: layers (conveyors: ${conv}, stations: ${st}):`);
      for (const l of table) console.error(l);
    } else {
      if (flags['list-layers']) fail('--list-layers reads a DXF drawing');
      // These read a drawing; a JSON layout is already in metres with its own ids, so taking them
      // silently would hide a mistake (a layout in millimetres run 1000 times too big).
      const dxfOnly = ['scale', 'conveyor-layer', 'station-layer', 'ids'].filter((k) => flags[k] !== undefined);
      if (dxfOnly.length) fail(`${f}: ${dxfOnly.map((k) => `--${k}`).join(', ')} ${dxfOnly.length === 1 ? 'reads' : 'read'} a DXF drawing; a JSON layout is in metres, so scale its points and name its pieces in the file`);
      layout = read(f);
      // A layout from import-ifc or import-usd carries the building (and import-usd's the nodes) beside it: the scenario is made from its conveyors and stations.
      if (layout && typeof layout === 'object' && !Array.isArray(layout) && 'building' in layout) {
        const { building, nodes, ...rest } = layout;
        if (!rest.conveyors?.length && !rest.stations?.length) fail(`${f}: no conveyors or stations yet: it holds a building from ${nodes ? 'import-usd' : 'import-ifc'}; add conveyors and stations to it first`);
        layout = rest;
      }
    }
    if (!layout || typeof layout !== 'object' || Array.isArray(layout)) fail(`${f}: a layout must be a JSON object { conveyors: [{ points: [[x, y], ...] }], stations: [{ at: [x, y] }] }`);
    if (!layout.conveyors?.length && !layout.stations?.length) fail(`${f}: no conveyors or stations found (check the layer names: --conveyor-layer, --station-layer)`);
    let spec;
    try {
      spec = layoutToScenario(layout, { name: basename(f).replace(/\.[^.]+$/, ''), processTime: num('process'), rate: num('rate'), onWarning: (m) => console.error(`⚠ ${f}: ${m}`) });
    } catch (e) {
      fail(`${f}: ${e.message}`);
    }
    if (!spec.nodes.some((n) => n.type === 'track' || n.type === 'station')) fail(`${f}: nothing left to import (every conveyor was left out; see the warnings above)`);
    const issues = validateScenario(spec);
    writeFileSync(flags.out, `${JSON.stringify(spec, null, 2)}\n`);
    const count = (t) => spec.nodes.filter((n) => n.type === t).length;
    console.log(`${flags.out}: ${count('track')} conveyors, ${count('station')} stations, ${count('source')} sources`);
    if (issues.length) {
      console.error(`✗ ${flags.out} is not a valid scenario (${issues.length} problem${issues.length > 1 ? 's' : ''}); fix the drawing or the file:`);
      for (const i of issues) console.error(`  ${i.path}: ${i.message}`);
      process.exit(1);
    }
    console.log(`Next: set rates, times and destinations, check it with \`openflow3d check ${flags.out}\`, then \`openflow3d build\` it.`);
    break;
  }
  case 'validate': {
    if (!files.length) usage('give at least one scenario file', 'validate <scenario.json>... [--strict]');
    let bad = 0;
    const ops = operationsFlag();
    for (const f of files) {
      const spec = read(f);
      const issues = issuesOf(spec, ops);
      if (!issues.length) {
        // Valid: also check that every KPI reads something that is recorded.
        let warned = false;
        try {
          const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
          warned = kpiWarnings(f, sim, buildWith(sim, spec, ops));
        } catch (e) {
          bad++;
          console.log(`✗ ${f}`);
          console.log(`  ${e.message}`);
          continue;
        }
        if (warned && flags.strict) {
          bad++;
          console.log(`✗ ${f}`);
        } else console.log(`✓ ${f}${warned ? ' (with warnings)' : ''}`);
      } else {
        bad++;
        console.log(`✗ ${f}`);
        for (const i of issues) console.log(`  ${i.path}: ${i.message}`);
      }
    }
    exitAfterOutput(bad ? 1 : 0);
    break;
  }
  case 'run': {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'run <scenario.json> [--duration s] [--seed n] [--json]');
    // --csv and --history must not replace the scenario they read, or each other.
    if (flags.states !== undefined && !/\.(csv|json)$/i.test(flags.states)) fail(`--states must name a .csv or .json file, not "${flags.states}"`);
    if (flags.activities !== undefined && !/\.(csv|json)$/i.test(flags.activities)) fail(`--activities must name a .csv or .json file, not "${flags.activities}"`);
    const statesSummary = flags.states && /\.csv$/i.test(flags.states) ? flags.states.replace(/\.csv$/i, '.summary.csv') : undefined;
    noClobber([['the scenario', files[0]], ['--operations', flags.operations]], [['--csv', flags.csv], ['--history', flags.history], ['--states', flags.states], ['--states summary', statesSummary], ['--activities', flags.activities]]);
    const spec = read(files[0]);
    const ops = operationsFlag();
    const issues = issuesOf(spec, ops);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    const sim = new Simulation({ seed: num('seed') ?? spec.seed, dt: spec.dt, streams: streamsFlag() ?? spec.streams, recordHistory: !!flags.history });
    const built = buildWith(sim, spec, ops);
    if (kpiWarnings(files[0], sim, built) && flags.strict) process.exit(1);
    const rec = flags.csv ? new KpiRecorder(sim, built.kpis, everyFlag(spec)) : null;
    const monitor = new FlowMonitor(sim);
    const states = flags.states ? recordStates(sim) : null;
    const tasks = flags.activities ? recordActivities(sim) : null;
    const duration = num('duration') ?? spec.duration ?? 3600;
    // Simulation.run rounds to the nearest step: 0.001 s ran no step and said "0.001 s simulated".
    if (Math.round(duration / sim.dt) < 1) fail(`--duration ${duration} s is less than half a step (dt ${sim.dt} s): nothing would run`);
    const t0 = performance.now();
    sim.run(duration);
    const ms = performance.now() - t0;
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    const findings = withStatic(spec, sanityChecks(sim, monitor, kpis), ops).filter((c) => c.status === 'warn' || c.status === 'fail');
    const conserved = conservation(sim);
    if (rec) {
      // End-of-run row: the recorder samples only at multiples of --every, so a run that ends between them would leave out its final figures.
      const tEnd = Math.round(sim.time * 1000) / 1000;
      if ((rec.rows.at(-1)?.t ?? -Infinity) < tEnd) rec.rows.push({ t: tEnd, ...Object.fromEntries(Object.entries(kpis).map(([k, v]) => [k, typeof v === 'number' ? v : NaN])) });
      writeFileSync(flags.csv, rec.toCSV());
    }
    if (flags.history) writeFileSync(flags.history, historyCSV(sim));
    if (states) {
      const log = states.log();
      if (statesSummary) {
        writeFileSync(flags.states, statesCSV(log));
        writeFileSync(statesSummary, stateSummaryCSV(log));
      } else writeFileSync(flags.states, `${JSON.stringify(log, null, 2)}\n`);
      if (log.dropped) console.error(`--states: the oldest ${log.dropped} segments were dropped (over 100,000); the summary still covers the whole run`);
    }
    if (tasks) {
      const rows = tasks.rows();
      writeFileSync(flags.activities, /\.csv$/i.test(flags.activities) ? activitiesCSV(rows) : `${JSON.stringify(rows, null, 2)}\n`);
      if (tasks.dropped) console.error(`--activities: the oldest ${tasks.dropped} tasks were dropped (over 100,000)`);
    }
    // --limits: what limits each storage aisle (docs/equipment.md); without it the output is as before, byte for byte.
    const aisles = flags.limits ? Object.fromEntries(sim.nodes.filter((n) => n instanceof StorageAisle).map((a) => [a.id, a.limits()])) : undefined;
    // And how each lift group shared its loads (only when the scenario has groups).
    const groups = flags.limits && liftGroupsOf(sim).length ? liftGroupsOf(sim).map((g) => g.report()) : undefined;
    if (flags.json) console.log(JSON.stringify({ scenario: spec.name ?? basename(files[0]), kpis, ...summary(sim), checks: findings, conservation: conserved, ...(aisles && { aisles }), ...(groups && { liftGroups: groups }) }, null, 2));
    else {
      console.log(`${spec.name ?? basename(files[0])}: ${Number(sim.time.toFixed(6))} s simulated in ${(ms / 1000).toFixed(2)} s (seed ${sim.seed})`);
      const w = Math.max(...Object.keys(kpis).map((k) => k.length), 4);
      for (const [k, v] of Object.entries(kpis)) console.log(`  ${k.padEnd(w)}  ${fmt(v)}`);
      if (flags.csv) console.log(`KPIs every ${everyFlag(spec)} s → ${flags.csv}`);
      if (flags.history) console.log(`Load history → ${flags.history}`);
      if (flags.states) console.log(`Resource states → ${flags.states}${statesSummary ? ` (summary → ${statesSummary})` : ''}`);
      if (flags.activities) console.log(`Tasks → ${flags.activities}`);
      if (aisles && !Object.keys(aisles).length && !groups) console.log('--limits: no storage aisles in this scenario');
      for (const [id, l] of Object.entries(aisles ?? {})) console.log(`  aisle ${id} limited by ${l.text}; storages + retrievals /h per level ${fmt(l.perLevel.storagesPerHour.mean)} + ${fmt(l.perLevel.retrievalsPerHour.mean)}, per shuttle ${fmt(l.perShuttle.storagesPerHour.mean)} + ${fmt(l.perShuttle.retrievalsPerHour.mean)}${l.levelChanges ? ` (${l.perShuttle.shuttles} shuttles); ${l.levelChanges.count} level changes, lift time moving shuttles ${Math.round(l.levelChanges.liftShare * 100)}% of the run` : ''}${l.shuttleLift ? `, shuttle lift busy ${Math.round(l.shuttleLift.utilisation.max * 100)}%` : ''}`);
      for (const g of groups ?? [])
        console.log(`  lift group ${g.group} (${g.rule}): ${g.assigned} loads given, ${g.reassigned} chosen again, wait for the carriage ${fmt(g.wait.mean)} s; ${g.members.map((m) => `${m.id} ${m.assigned} given, ${m.waiting} waiting, ${Math.round(m.busy * 100)}% busy`).join('; ')}`);
      for (const c of findings) console.error(`${MARK[c.status]} ${c.name}: ${c.detail}`);
      if (findings.length) console.error(`(sanity checks; \`openflow3d check ${files[0]}\` lists them all)`);
      (conserved.ok ? console.log : console.error)(`${conserved.ok ? MARK.pass : MARK.fail} ${conservationLine(conserved)}`);
    }
    // A load lost or counted twice is a modelling or engine bug: --strict makes it an error.
    if (!conserved.ok && flags.strict) exitAfterOutput(1);
    break;
  }
  case 'check': {
    if (!files.length) usage('give at least one scenario file', 'check <scenario.json>... [--duration s] [--seed n] [--json] [--strict]');
    let bad = 0;
    const all = [];
    // Every file is read first: a missing one is an error before any result, not after the first file's.
    const specs = files.map((f) => read(f));
    const ops = operationsFlag();
    for (const [i, f] of files.entries()) {
      const r = checkScenario(f, specs[i], ops);
      const status = worstOf(r.checks);
      if (status === 'fail' || (status === 'warn' && flags.strict)) bad++;
      if (flags.json) {
        all.push({ file: f, status, seed: r.seed, duration: r.duration, checks: r.checks, kpis: r.kpis });
        continue;
      }
      console.log(`${MARK[status]} ${f}: ${status}${r.seed !== undefined ? ` (${r.duration} s, seed ${r.seed})` : ''}`);
      const w = Math.max(...r.checks.map((c) => c.name.length));
      for (const c of r.checks) console.log(`  ${MARK[c.status]} ${c.status.padEnd(4)}  ${c.name.padEnd(w)}  ${c.detail}`);
    }
    if (flags.json) console.log(JSON.stringify(files.length === 1 ? all[0] : all, null, 2));
    exitAfterOutput(bad ? 1 : 0);
    break;
  }
  case 'prove': {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'prove <scenario.json> [-o proof.json] [--seeds 1-5]');
    noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--reference', flags.reference], ['--equipment', flags.equipment ?? GENERIC_LIBRARY]], [['-o', flags.out], ['--ledger', flags.ledger]]);
    // Before anything is written: a ledger in a missing folder failed after the proof was written.
    for (const [flag, f] of [['-o', flags.out], ['--ledger', flags.ledger]]) if (f && !existsSync(dirname(resolve(f)))) fail(`${flag} ${f}: the folder ${dirname(f)} does not exist`);
    const spec = read(files[0]);
    let references;
    if (flags.reference) {
      references = read(flags.reference);
      if (!Array.isArray(references) || references.some((r) => !r || typeof r !== 'object' || typeof r.kpi !== 'string' || typeof r.value !== 'number' || typeof r.source !== 'string' || (r.tolerance !== undefined && typeof r.tolerance !== 'number')))
        fail(`${flags.reference}: must be a list of { "kpi": name, "value": number, "source": where it comes from, "tolerance"?: share as a number (0.05, not "0.05") }`);
    }
    const ops = operationsFlag();
    const proof = (ops === undefined ? proveScenario : (s, o) => proveSite(s, ops, o))(spec, {
      seeds: flags.seeds ? seedList(flags.seeds) : undefined,
      duration: num('duration'),
      warmup: num('warmup'),
      references,
      equipment: flags.equipment || spec?.equipment?.length ? equipmentLibrary() : undefined,
    });
    if (flags.out) writeFileSync(flags.out, `${JSON.stringify(proof, null, 2)}\n`);
    if (flags.ledger) {
      // One flat row per proof: the keys of a run table. The time is the ledger's, not the proof's.
      const row = {
        recordedAt: new Date().toISOString(),
        scenario: proof.scenario.name,
        scenarioDigest: proof.scenario.digest,
        ...(proof.operations && { operationsDigest: proof.operations.digest }),
        proofDigest: proof.digest,
        engine: proof.engine,
        verdict: proof.verdict,
        seeds: proof.settings.seeds,
        duration: proof.settings.duration,
        warmup: proof.settings.warmup,
        referenceFingerprint: proof.reference?.fingerprint ?? null,
        kpis: proof.kpis.map((k) => ({ name: k.name, mean: k.mean, half: k.half, low: k.low, high: k.high, n: k.n })),
        checks: proof.checks.map((c) => ({ name: c.name, kind: c.kind, status: c.status })),
        equipment: proof.equipment.map((e) => ({ node: e.node, id: e.id, version: e.version, confidence: e.confidence })),
      };
      appendFileSync(flags.ledger, `${JSON.stringify(row)}\n`);
    }
    if (flags.json) console.log(JSON.stringify(proof, null, 2));
    else {
      for (const l of proofReport(proof)) console.log(l);
      if (flags.out) console.log(`${flags.out}: anyone with the scenario can check it: openflow3d verify ${files[0]}${flags.operations ? ` --operations ${flags.operations}` : ''} --proof ${flags.out}`);
    }
    exitAfterOutput(proof.verdict === 'fail' || (proof.verdict === 'warn' && flags.strict) ? 1 : 0);
    break;
  }
  case 'verify': {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'verify <scenario.json> --proof proof.json');
    if (!flags.proof) usage('give --proof <proof.json>', 'verify <scenario.json> --proof proof.json');
    const proof = read(flags.proof);
    const ops = operationsFlag();
    const r = (ops === undefined ? verifyProof : (s, p, o) => verifySiteProof(s, ops, p, o))(read(files[0]), proof, { full: !flags.quick, equipment: flags.equipment || proof?.equipment?.length ? equipmentLibrary() : undefined });
    for (const n of r.notes) console.log(`- ${n}`);
    if (r.ok && !r.rerun)
      console.log(
        `✓ ${flags.proof} is consistent with ${files[0]}; not re-run: its digests match and the reference run (seed ${proof.reference.seed}) ends in the state the proof records. Its other seeds, checks, figures and verdict (${proof.verdict}) were not re-run; leave out --quick to re-run them.`,
      );
    else if (r.ok) console.log(`✓ ${flags.proof} holds for ${files[0]}: proving it again gives the same evidence (verdict ${proof.verdict}).`);
    else {
      console.log(`✗ ${flags.proof} does not hold for ${files[0]}:`);
      for (const p of r.problems) console.log(`  ${p}`);
      if (!flags.equipment && r.problems.some((p) => p.startsWith('The records given do not include'))) console.log('  verify loaded the generic library: give the library the proof was made with, with --equipment.');
    }
    exitAfterOutput(r.ok ? 0 : 1);
    break;
  }
  case 'size': {
    noClobber([['the brief', files[0]]], [['-o', flags.out], ['--proof', flags.proof], ['--page', flags.page]]);
    if (files.length > 1) usage(`give one brief file or --demand and --process, not ${files.length} files`, 'size --demand per-hour --process s');
    let brief;
    if (files.length) {
      if (flags.demand !== undefined || flags.process !== undefined) fail('give a brief file or --demand and --process, not both');
      brief = read(files[0]);
    } else {
      if (flags.demand === undefined || flags.process === undefined) usage('give --demand (units per hour) and --process (seconds per unit), or a brief file', 'size --demand per-hour --process s');
      brief = { demandPerHour: num('demand'), processTime: num('process') };
    }
    if (!brief || typeof brief !== 'object' || Array.isArray(brief)) fail(`${files[0]}: a brief must be a JSON object { demandPerHour, processTime }`);
    if (flags['max-utilisation'] !== undefined) brief.maxUtilisation = num('max-utilisation');
    if (flags['max-stations'] !== undefined) brief.maxStations = num('max-stations');
    if (flags.hours !== undefined) brief.hours = num('hours');
    if (flags.page && !/\.html?$/i.test(flags.page)) fail(`${flags.page}: --page must end in .html`);
    // Each station count tried simulates every unit on every seed: a large demand takes minutes, so say so first.
    const units = (typeof brief.demandPerHour === 'number' ? brief.demandPerHour : 0) * (typeof brief.hours === 'number' ? brief.hours : 2) * (Array.isArray(brief.seeds) ? brief.seeds.length : 3);
    if (units > 20_000) console.error(`Each station count tried simulates about ${Math.round(units).toLocaleString('en-US')} units; this can take minutes.`);
    const r = sizeLine(brief);
    if (flags.out) writeFileSync(flags.out, `${JSON.stringify(r.scenario, null, 2)}\n`);
    if (flags.proof) writeFileSync(flags.proof, `${JSON.stringify(r.proof, null, 2)}\n`);
    if (flags.page) writeFileSync(flags.page, buildScenePage({ scenario: r.scenario, proof: r.proof, view: { speed: 50, heat: null } }).html);
    if (flags.json) console.log(JSON.stringify({ stations: r.stations, arithmetic: r.arithmetic, trials: r.trials, answer: r.answer, verdict: r.proof.verdict, proof: r.proof.digest }, null, 2));
    else {
      for (const l of r.answer) console.log(l);
      console.log('');
      for (const t of r.trials) console.log(`  ${String(t.stations).padStart(3)} station${t.stations > 1 ? 's' : ' '}  ${String(t.throughput).padStart(8)} units/h  busiest ${String(Math.round(t.busiest * 100)).padStart(3)}%  ${t.meets ? '✓' : `✗ ${t.reason}`}`);
      for (const [f, what] of [[flags.out, 'the scenario'], [flags.proof, 'its proof'], [flags.page, 'a page to open or send']]) if (f) console.log(`${f}: ${what}`);
    }
    exitAfterOutput(r.stations === null || r.proof.verdict === 'fail' ? 1 : 0);
    break;
  }
  case 'equip': {
    const records = equipmentLibrary();
    if (flags.list) {
      if (files.length || flags.use || flags.out) fail('equip --list takes only --equipment');
      const w = Math.max(...records.map((r) => String(r.id).length));
      for (const r of records) console.log(`${String(r.id).padEnd(w)}  ${String(r.class).padEnd(24)}  ${r.basis?.confidence ?? '?'}  ${r.name}`);
      break;
    }
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'equip <scenario.json> --use "node=record" -o <out.json>');
    if (!flags.use) usage('give --use "node=record,node*=record"', 'equip <scenario.json> --use "node=record" -o <out.json>');
    if (!flags.out) usage('give -o <out.json> for the scenario to write', 'equip <scenario.json> --use "node=record" -o <out.json>');
    noClobber([['the scenario', files[0]], ['--equipment', flags.equipment ?? GENERIC_LIBRARY]], [['-o', flags.out]]);
    const uses = {};
    for (const part of flags.use.split(',')) {
      const m = /^\s*([^=\s]+)\s*=\s*([^=\s]+)\s*$/.exec(part);
      if (!m) fail(`--use: "${part}" is not node=record`);
      if (m[1] in uses) fail(`--use: ${m[1]} is given twice`);
      uses[m[1]] = m[2];
    }
    const spec = read(files[0]);
    let applied;
    try {
      applied = applyEquipment(spec, records, uses);
    } catch (e) {
      fail(`${files[0]}: ${e.message}`);
    }
    writeFileSync(flags.out, `${JSON.stringify(applied.scenario, null, 2)}\n`);
    for (const c of applied.changes) console.log(`  ${c}`);
    console.log(`${flags.out}: ${applied.scenario.equipment.length} node${applied.scenario.equipment.length === 1 ? '' : 's'} set from equipment records (${applied.changes.length} value${applied.changes.length === 1 ? '' : 's'} changed). Prove it: openflow3d prove ${flags.out}`);
    break;
  }
  case 'export-aas':
  case 'export-ngsi-ld': {
    const aas = cmd === 'export-aas';
    const syntax = `${cmd} [records.json | scenario.json] [-o out.json] [--equipment library]${aas ? ' [--id-base iri]' : ' [--scenario-id id]'}`;
    if (files.length > 1) usage(`give at most one file, not ${files.length}`, syntax);
    noClobber([['the input', files[0]], ['--equipment', flags.equipment ?? GENERIC_LIBRARY]], [['-o', flags.out]]);
    const raw = files.length ? read(files[0]) : undefined;
    const scenario = raw && typeof raw === 'object' && Array.isArray(raw.nodes) ? raw : undefined;
    if (raw !== undefined && !scenario && flags.equipment) fail(`--equipment goes with a scenario (or alone, for a whole library); ${files[0]} holds records`);
    if (flags['scenario-id'] !== undefined && !scenario) fail('--scenario-id goes with a scenario file');
    let records;
    if (raw === undefined) records = equipmentLibrary();
    else if (!scenario) {
      records = recordsIn(raw);
      if (!records) fail(`${files[0]}: neither a scenario (no "nodes") nor equipment records (a list, { "records": [...] } or one record)`);
    }
    let out;
    try {
      if (scenario) {
        const named = Array.isArray(scenario.equipment) && scenario.equipment.length > 0;
        const lib = named || flags.equipment ? equipmentLibrary() : undefined;
        const { used, missing } = lib ? recordsFor(scenario, lib) : { used: [], missing: [] };
        if (aas) {
          if (!named) fail(`${files[0]}: the scenario names no equipment records; set nodes from records first (openflow3d equip), or give a records file`);
          if (missing.length) fail(`${files[0]}: equipment records not in ${flags.equipment ?? 'the generic library'}: ${missing.join('; ')}; give their library with --equipment`);
          out = toAas(used, { idBase: flags['id-base'] });
        } else {
          for (const m of missing) console.warn(`openflow3d: ${files[0]}: equipment record ${m} is not in ${flags.equipment ?? 'the generic library'}; its relationship is written, the record is not`);
          out = toNgsiLd(scenario, { ...(used.length && { records: used }), ...(flags['scenario-id'] !== undefined && { scenarioId: flags['scenario-id'] }) });
        }
      } else out = aas ? toAas(records, { idBase: flags['id-base'] }) : toNgsiLd(records);
    } catch (e) {
      fail(`${files[0] ?? flags.equipment ?? 'the generic library'}: ${e.message}`);
    }
    const text = `${JSON.stringify(out, null, 2)}\n`;
    if (!flags.out) {
      process.stdout.write(text, () => process.exit(0));
      await new Promise(() => {});
    }
    writeFileSync(flags.out, text);
    if (aas) console.log(`${flags.out}: ${out.assetAdministrationShells.length} shell${out.assetAdministrationShells.length === 1 ? '' : 's'}, ${out.submodels.length} submodels and ${out.conceptDescriptions.length} concept descriptions (AAS 3.0 JSON)`);
    else {
      const n = (t) => out.filter((e) => e.type === t).length;
      const records = n('EquipmentRecord');
      console.log(`${flags.out}: ${out.length} NGSI-LD entities${scenario ? ` (${scenario.nodes.length} node${scenario.nodes.length === 1 ? '' : 's'}, ${records} equipment record${records === 1 ? '' : 's'})` : ''}`);
    }
    break;
  }
  case 'import-aas':
  case 'import-ngsi-ld': {
    const syntax = `${cmd} <${cmd === 'import-aas' ? 'aas' : 'entities'}.json> [-o records.json]`;
    if (files.length !== 1) usage(`give one file${files.length ? `, not ${files.length}` : ''}`, syntax);
    noClobber([['the input', files[0]]], [['-o', flags.out]]);
    let records;
    try {
      records = (cmd === 'import-aas' ? fromAas : fromNgsiLd)(read(files[0]));
    } catch (e) {
      fail(`${files[0]}: ${e.message}`);
    }
    const text = `${JSON.stringify({ records }, null, 2)}\n`;
    if (!flags.out) {
      process.stdout.write(text, () => process.exit(0));
      await new Promise(() => {});
    }
    writeFileSync(flags.out, text);
    console.log(`${flags.out}: ${records.length} equipment record${records.length === 1 ? '' : 's'} (${records.map((r) => r.id).join(', ')}). Use them: openflow3d equip <scenario.json> --equipment ${flags.out} --use "node=record" -o <out.json>`);
    break;
  }
  case 'compare': {
    if (files.length < 2) usage(`give two or more scenario files (a baseline and at least one variant), not ${files.length}`, 'compare <a.json> <b.json>... [--seeds 1-10]');
    // One operations file for all of them, or one for each, in the same order.
    const opsFiles = flags.operations?.split(',');
    if (opsFiles && opsFiles.length !== 1 && opsFiles.length !== files.length) fail(`--operations: give one file for all scenarios, or one for each (${files.length}), not ${opsFiles.length}`);
    const variants = files.map((f, i) => {
      const s = read(f);
      const operations = opsFiles && read(opsFiles[opsFiles.length === 1 ? 0 : i]);
      try {
        if (opsFiles) assertOperations(operations, s);
        else assertScenario(s);
      } catch (e) {
        fail(`${f}:\n${e.message}`);
      }
      return { name: s.name ?? basename(f, '.json'), scenario: s, ...(opsFiles && { operations }) };
    });
    // Variants are told apart by name: two files with the same "name" (a copy not yet renamed) go by their file names, then a number.
    const seen = new Map();
    for (const v of variants) seen.set(v.name, (seen.get(v.name) ?? 0) + 1);
    const taken = new Set();
    variants.forEach((v, i) => {
      let n = seen.get(v.name) > 1 ? files[i] : v.name;
      for (let k = 2; taken.has(n); k++) n = `${files[i]} (${k})`;
      taken.add(n);
      v.name = n;
    });
    if (flags.seeds !== undefined || opsFiles) {
      if (flags.seeds !== undefined && flags.seed !== undefined) fail('give --seed or --seeds, not both');
      const seeds = flags.seeds === undefined ? [num('seed') ?? variants[0].scenario.seed ?? 1] : seedList(flags.seeds);
      const base = variants[0];
      if (!opsFiles) noSharedKpis(variants);
      let results;
      try {
        const common = { seeds, duration: num('duration'), warmup: num('warmup'), streams: streamsFlag() };
        if (opsFiles) results = compareSites(variants, common).results.map((r) => ({ name: r.name, diffs: r.differences }));
        else results = variants.slice(1).map((v) => ({ name: v.name, diffs: pairedComparison(base.scenario, v.scenario, common) }));
      } catch (e) {
        throw e;
      }
      if (flags.json) {
        console.log(JSON.stringify({ baseline: base.name, seeds, variants: results }, null, 2));
        break;
      }
      const pm = (s) => (Number.isFinite(s.half) ? `${fmt(s.mean)} ± ${fmt(s.half)}` : fmt(s.mean));
      if (seeds.length === 1) console.log(`Baseline ${base.name}; one run of each (seed ${seeds[0]}): give --seeds 1-10 to see what is more than chance`);
      else console.log(`Baseline ${base.name}; ${seeds.length} seeds (${seeds[0]}–${seeds[seeds.length - 1]}), paired by seed; ± is the 95% half-width; * = the difference's interval excludes 0`);
      for (const r of results) {
        console.log(`\n${r.name} vs ${base.name}`);
        const rows = [['KPI', base.name, r.name, 'difference', '']].concat(
          r.diffs.map((d) => [d.kpi, pm(d.base), pm(d.variant), `${d.diff.mean >= 0 ? '+' : ''}${pm(d.diff)} (${Number.isFinite(d.relative) ? `${d.relative >= 0 ? '+' : ''}${(d.relative * 100).toFixed(1)}%` : 'baseline 0'})`, d.significant ? '*' : '']),
        );
        const w = rows[0].map((_, c) => Math.max(...rows.map((x) => x[c].length)));
        for (const [i, row] of rows.entries()) {
          console.log(row.map((x, c) => (c === 0 ? x.padEnd(w[c]) : x.padStart(w[c]))).join('  ').trimEnd());
          if (i === 0) console.log(w.map((n) => '-'.repeat(n)).join('  ').trimEnd());
        }
      }
      break;
    }
    noSharedKpis(variants);
    const cmp = compareScenarios(variants, { duration: num('duration'), seed: num('seed'), warmup: num('warmup'), streams: streamsFlag() });
    if (flags.json) console.log(JSON.stringify({ kpis: cmp.kpis, runs: cmp.runs }, null, 2));
    else console.log(cmp.table());
    break;
  }
  case 'assets': {
    const sub = files.shift();
    if (sub === 'inspect') {
      if (!files.length) usage('give at least one model file', 'assets inspect <model.glb>... [--json]');
      const decoder = await meshoptDecoder();
      // --json: one object for one file, a list for several (as `check` does), so the output is one JSON value.
      const json = [];
      for (const f of files) {
        let report;
        try {
          report = inspectGltf(readFileSync(f), { meshoptDecoder: decoder });
        } catch (e) {
          fail(`${f}: ${e.message}`);
        }
        if (flags.json) json.push({ file: f, ...report });
        else console.log(`${f}\n${formatReport(report)
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n')}`);
      }
      if (flags.json) console.log(JSON.stringify(json.length === 1 ? json[0] : json, null, 2));
    } else if (sub === 'optimize') {
      if (files.length !== 2) fail(`assets optimize needs an input and an output file: openflow3d assets optimize <in.glb> <out.glb>${files.length ? `, got ${files.length} file${files.length === 1 ? '' : 's'}` : ''}`);
      const [input, output] = files;
      // Check what we can before handing over to gltfpack, so its errors are the only ones left.
      if (!existsSync(input)) fail(`${input}: no such file`);
      if (!statSync(input).isFile()) fail(`${input}: not a file`);
      if (!/\.(glb|gltf)$/i.test(input)) fail(`${input}: expected a .glb or .gltf model`);
      if (!/\.(glb|gltf)$/i.test(output)) fail(`${output}: the output must end in .glb or .gltf (gltfpack picks the format from it)`);
      if (resolve(input) === resolve(output) || (existsSync(output) && realpathSync(input) === realpathSync(output)))
        fail(`${output}: the output is the input file; write to another file (gltfpack would overwrite the model it is reading)`);
      if (!existsSync(dirname(resolve(output)))) fail(`${output}: the folder ${dirname(output)} does not exist`);
      // meshopt geometry compression (-cc), quantised attributes; optional simplify and KTX2 textures.
      const args = ['-i', input, '-o', output, '-cc'];
      if (flags.simplify !== undefined) args.push('-si', String(num('simplify')));
      if (flags.ktx2) args.push('-tc');
      if (flags['keep-names']) args.push('-kn', '-km');
      const found = spawnSync('gltfpack', ['-h'], { stdio: 'ignore' });
      if (found.error) {
        console.error('gltfpack is not installed. Install it (npm install -g gltfpack, or a release from');
        console.error('https://github.com/zeux/meshoptimizer/releases), then run again. The command is:');
        console.error(`  gltfpack ${args.join(' ')}`);
        process.exit(1);
      }
      const r = spawnSync('gltfpack', args, { stdio: 'inherit' });
      if (r.status !== 0) {
        console.error(`gltfpack failed${r.status === null ? ` (${r.signal ?? r.error?.message ?? 'no exit code'})` : ` with exit code ${r.status}`}; ${output} was not written`);
        process.exit(r.status || 1);
      }
      if (!existsSync(output)) fail(`gltfpack reported success but did not write ${output}`);
      const a = statSync(input).size;
      const b = statSync(output).size;
      console.log(`${input} ${Math.round(a / 1024)} KB → ${output} ${Math.round(b / 1024)} KB (${Math.round((1 - b / a) * 100)}% smaller)`);
      console.log('Load it with loadModels(): the meshopt decoder is built in.');
    } else usage(sub === undefined ? 'give a subcommand, inspect or optimize' : `unknown subcommand "${sub}"; it is inspect or optimize`, 'assets inspect <model.glb>... | assets optimize <in.glb> <out.glb>');
    break;
  }
  case 'build': {
    if (flags.target === 'openwop-plugin') {
      if (!flags.out) usage('give -o <entry.html>', 'build --target openwop-plugin -o <entry.html>');
      if (files.length) fail(`--target openwop-plugin builds a viewer that reads twin artifacts when it runs; it takes no scenario file (got ${files.join(', ')})`);
      if (!/\.html?$/i.test(flags.out)) fail(`${flags.out}: the output must end in .html (it is a web page)`);
      const html = buildOpenwopViewer();
      writeFileSync(flags.out, html);
      console.log(`${flags.out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB: OpenWOP frontend-plugin entry (surface artifact-viewer, hostApi artifact.read)`);
      break;
    }
    if (flags.bundle !== undefined) {
      const syntax = 'build --bundle <bundle.json> --trust <name.pub.json> -o <page.html>';
      if (files.length) usage(`the scenario is in the bundle; give no scenario file (got ${files.join(' ')})`, syntax);
      if (!flags.out) usage('give -o <page.html> for the page to write', syntax);
      if (!/\.html?$/i.test(flags.out)) fail(`${flags.out}: the output must end in .html (it is a web page)`);
      noClobber([['--bundle', flags.bundle], ['--strings', flags.strings], ...flags.trust?.split(',').map((t) => ['--trust', t.trim()]) ?? []], [['-o', flags.out]]);
      if (flags.lighting !== undefined && !LIGHTING_PRESETS.includes(flags.lighting)) fail(`--lighting must be one of ${LIGHTING_PRESETS.join(', ')}, not "${flags.lighting}"`);
      if (flags.heat !== undefined && !HEAT_KINDS.includes(flags.heat)) fail(`--heat must be one of ${HEAT_KINDS.join(', ')}, not "${flags.heat}"`);
      const { bundleForPage } = await import('./bundle-cli.mjs');
      const { bundle, trust, info } = await bundleForPage({ flags, read, fail });
      let strings;
      let lang;
      if (flags.strings) {
        const raw = read(flags.strings);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${flags.strings}: must be a JSON object of "key": "text" (with an optional "lang")`);
        ({ lang, ...strings } = raw);
      }
      let page;
      try {
        page = buildBundlePage({
          bundle,
          info,
          trust,
          title: flags.title,
          lang,
          strings,
          view: { lighting: flags.lighting, heat: flags.heat ?? null, speed: num('speed'), view: flags.plan ? 'plan' : 'orbit', dark: !!flags.dark, bottlenecks: !!flags.bottlenecks },
        });
      } catch (e) {
        fail(`${flags.bundle}: ${e.message}`);
      }
      writeFileSync(flags.out, page.html);
      const kib = Buffer.byteLength(page.html) / 1024;
      const budget = num('budget') ?? 2048;
      console.log(`${flags.out}: ${kib.toFixed(0)} KiB (budget ${budget} KiB)${kib > budget ? '  OVER BUDGET' : ''}: "${info.meta.title}", signed by trusted key ${info.signer.keyId}, ${info.encrypted ? `encrypted: the page asks for the ${info.keyFrom} in a form` : 'not encrypted: the page checks the signature and opens'}`);
      console.log('Models are drawn as plain shapes (a bundle page embeds no 3D model files). The page needs a browser with Ed25519 in WebCrypto.');
      if (kib > budget) exitAfterOutput(1);
      break;
    }
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'build <scenario.json> -o <scene.html>');
    if (!flags.out) usage('give -o <scene.html> for the page to write', 'build <scenario.json> -o <scene.html>');
    // The page must not replace one of its inputs.
    for (const input of [files[0], flags.operations, flags.models, flags.strings, flags.proof, flags.cinema, flags.cameras, flags.equipment ?? GENERIC_LIBRARY])
      if (input && sameFile(input, flags.out)) fail(`${flags.out}: the output is the input file ${input}; write the page to another file`);
    if (!/\.html?$/i.test(flags.out)) fail(`${flags.out}: the output must end in .html (it is a web page)`);
    outFolder('-o', flags.out);
    if (flags.lighting !== undefined && !LIGHTING_PRESETS.includes(flags.lighting)) fail(`--lighting must be one of ${LIGHTING_PRESETS.join(', ')}, not "${flags.lighting}"`);
    if (flags.heat !== undefined && !HEAT_KINDS.includes(flags.heat)) fail(`--heat must be one of ${HEAT_KINDS.join(', ')}, not "${flags.heat}"`);
    const scenario = read(files[0]);
    const operations = operationsFlag();
    if (operations !== undefined) {
      const issues = validateOperations(operations, scenario);
      if (issues.length) fail(`${flags.operations} with ${files[0]}:\n${issues.map((i) => `  ${i.path || '(root)'}: ${i.message}`).join('\n')}`);
    }
    let proof;
    if (flags.proof) {
      proof = read(flags.proof);
      const r = operations === undefined ? verifyProof(scenario, proof, { full: false }) : verifySiteProof(scenario, operations, proof, { full: false });
      if (!r.ok) fail(`${flags.proof} does not hold for ${files[0]}${operations === undefined ? '' : ` with ${flags.operations}`}: ${r.problems.join(' ')}`);
      console.log(`${flags.proof}: consistent with ${files[0]}, and its reference run repeats; not re-run otherwise (openflow3d verify re-runs every seed). The page shows it as not re-run until a viewer re-runs it.`);
    }
    // The records the scenario's equipment notes name go in the page, shown when a node is clicked.
    let equipment;
    if (scenario?.equipment?.length || flags.equipment) {
      const { used, missing } = recordsFor(scenario, equipmentLibrary());
      for (const m of missing) console.warn(`openflow3d: ${files[0]}: equipment record ${m} is not in ${flags.equipment ?? 'the generic library'}; give its library with --equipment`);
      equipment = used;
    }
    let cinema;
    if (flags.cinema) {
      cinema = read(flags.cinema);
      const issues = validateCinema(cinema, { scenario });
      for (const w of cinemaWarnings(cinema)) console.warn(`openflow3d: ${flags.cinema}: ${w.path || '(root)'}: ${w.message}`);
      if (issues.length) fail(`${flags.cinema}:\n${issues.map((i) => `  ${i.path || '(root)'}: ${i.message}`).join('\n')}`);
    }
    if (flags['include-sensitive-cameras'] && !flags.cameras) fail('--include-sensitive-cameras needs --cameras <cameras.json>');
    let page;
    try {
      page = buildScenePage({
        scenario,
        operations,
        proof,
        cinema,
        cinemaFile: flags.cinema,
        assets: flags.assets,
        ...(flags.cameras ? { cameras: read(flags.cameras), camerasFile: flags.cameras, includeSensitiveCameras: !!flags['include-sensitive-cameras'] } : {}),
        equipment,
        modelsFile: flags.models,
        strict: !!flags.strict,
        title: flags.title,
        ...(flags.strings ? (() => {
          // Anything but an object goes through as it is, for buildScenePage to report against this file.
          const raw = read(flags.strings);
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { strings: raw, stringsFile: flags.strings };
          const { lang, ...strings } = raw;
          return { lang, strings, stringsFile: flags.strings };
        })() : {}),
        view: {
          lighting: flags.lighting,
          heat: flags.heat ?? null,
          speed: num('speed'),
          view: flags.plan ? 'plan' : 'orbit',
          dark: !!flags.dark,
          bottlenecks: !!flags.bottlenecks,
        },
      });
    } catch (e) {
      // Errors that belong to another file (models.json, a model) already name it.
      fail(e.file ? e.message : `${files[0]}:\n${e.message}`);
    }
    for (const w of page.warnings) console.error(`⚠ ${w}`);
    if (page.warnings.some((w) => /model slot/.test(w))) console.error('(these slots are never drawn; --strict makes this an error)');
    writeFileSync(flags.out, page.html);
    const kib = Buffer.byteLength(page.html) / 1024;
    const budget = num('budget') ?? 2048;
    for (const r of page.report) console.log(`  ${r}`);
    console.log(`${flags.out}: ${kib.toFixed(0)} KiB (budget ${budget} KiB)${kib > budget ? '  OVER BUDGET' : ''}`);
    console.log('Open it in a browser, or capture it frame by frame with window.render(t) (add ?capture to hide the controls).');
    if (kib > budget) exitAfterOutput(1);
    break;
  }
  case 'models': {
    const sub = files.shift();
    if (sub !== 'add') usage(sub === undefined ? 'give a subcommand: add' : `unknown subcommand "${sub}"; it is add`, 'models add <slot> <model.glb> [--models models.json]');
    if (files.length !== 2) usage(`give a slot and a model file, not ${files.length} argument${files.length === 1 ? '' : 's'}`, 'models add <slot> <model.glb> [--models models.json]');
    const [slot, model] = files;
    if (flags.up !== undefined && !['y', 'z'].includes(flags.up)) fail(`--up must be y or z, not "${flags.up}"`);
    if (flags.units !== undefined && !(flags.units in FILE_UNITS)) fail(`--units must be one of ${Object.keys(FILE_UNITS).join(', ')}, not "${flags.units}"`);
    if (flags.units !== undefined && flags.scale !== undefined) fail('give --units or --scale, not both');
    const out = flags.models ?? 'models.json';
    // models.json is read and written (that is the point); it must not be the scenario or the model.
    noClobber([['--scenario', flags.scenario], ['the model', model]], [['--models', out]]);
    const ids = flags.scenario ? (() => {
      const spec = read(flags.scenario);
      try {
        assertScenario(spec);
      } catch (e) {
        fail(`${flags.scenario}:\n${e.message}`);
      }
      const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
      buildScenario(sim, spec);
      return [...sim.nodes].map((n) => n.id);
    })() : undefined;
    const issues = checkModelSlots([slot], ids);
    if (issues.length) fail(issues.map((i) => i.message).join('\n'));
    if (flags.scenario) kindWarning(slot, read(flags.scenario));
    let report;
    try {
      report = inspectGltf(readFileSync(model), { meshoptDecoder: await meshoptDecoder() });
    } catch (e) {
      fail(`${model}: ${e.message}`);
    }
    // Fine for loadModels with a dracoDecoderPath, but `build` will refuse it: say so now.
    if (report.extensionsRequired.includes('KHR_draco_mesh_compression'))
      console.error(`warning: ${model}: ${DRACO_PAGE}. openflow3d build refuses it; loadModels needs { dracoDecoderPath } for it.`);
    const p = report.placement;
    // The guess reads the size alone, so a 60 cm tote drawn in centimetres (60 units) looked like 60 m.
    // A load is carried: more than 4 m across in metres is implausible, so take centimetres (or mm).
    if (p && slot.startsWith('load:') && flags.units === undefined && flags.scale === undefined && p.units === 'm') {
      const L = Math.max(...[0, 1, 2].map((k) => report.bounds.max[k] - report.bounds.min[k]));
      if (L > 4) {
        p.units = L <= 400 ? 'cm' : 'mm';
        p.scale = FILE_UNITS[p.units];
        p.unitsReason = `${Number(L.toPrecision(3))} units across is too big for a load in metres; assumed ${p.units === 'cm' ? 'centimetres' : 'millimetres'}; give --units if not`;
      }
    }
    const scale = flags.units !== undefined ? FILE_UNITS[flags.units] : flags.scale !== undefined ? num('scale') : p?.scale ?? 1;
    const up = flags.up ?? p?.up ?? 'y';
    // Real paths, so a symlinked folder (macOS /var -> /private/var) gives a short relative path.
    const real = (p) => {
      try {
        return realpathSync(p);
      } catch {
        return resolve(p);
      }
    };
    const entry = { src: relative(real(dirname(resolve(out))), real(model)).split(sep).join('/') };
    if (scale !== 1) entry.scale = scale;
    if (up === 'z') entry.up = 'z';
    if (!p) console.error(`warning: ${model}: its size is unknown (its positions give no min and max), so units, up axis and placement could not be checked.`);
    // What the slot keeps from before (see below): a turn it has is applied before the offset, so count it.
    const before = existsSync(out) ? read(out) : null;
    const kept = before && typeof before === 'object' && !Array.isArray(before) && before[slot] && typeof before[slot] === 'object' ? before[slot] : {};
    if (p) {
      // Recentre and put the base on the floor, with the units, up axis and turns the model is drawn with
      // (in fitModel's order: rotation and up axis, then scale, then rotateY).
      const b = report.bounds;
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
      const turned = corners.map((c) => drawnAt(c, up, kept.rotation, scale, kept.rotateY));
      const lo = [0, 1, 2].map((k) => Math.min(...turned.map((c) => c[k])));
      const hi = [0, 1, 2].map((k) => Math.max(...turned.map((c) => c[k])));
      const r = (x) => Math.round(x * 1000) / 1000 + 0;
      const off = [r(-(lo[0] + hi[0]) / 2), r(-lo[1]), r(-(lo[2] + hi[2]) / 2)];
      // A slot fitted to a unit box (loads, shuttles, lifts, supports) is recentred when drawn: an offset there would move it off its place.
      const fit = kept.fit ?? (slot === 'load' || slot.startsWith('load:') || ['aisle.shuttle', 'aisle.lift', 'track.support'].includes(slot) ? 'unit' : 'none');
      if (fit !== 'unit' && (Math.abs(off[1]) > 0.01 || Math.hypot(off[0], off[2]) > 0.05)) entry.offset = off;
      // Four significant figures, so a small model (or a big scale-down) doesn't print as 0.
      const size = [0, 1, 2].map((k) => Number((hi[k] - lo[k]).toPrecision(4)) + 0);
      // A model that would draw as nothing, or bigger than any plant, is not written.
      const L = Math.max(...size);
      if (!(L > 0)) fail(`${model}: it has no size (${size.join(' × ')} m): every point is in one place, or a node scales it to 0. It would draw as nothing; ${out} is unchanged.`);
      if (L > SCENARIO_LIMITS.maxExtent) fail(`${model}: ${size.join(' × ')} m (x × height × z) with scale ${scale} is bigger than any plant (${SCENARIO_LIMITS.maxExtent / 1000} km at most). Check the file, or give --units or --scale; ${out} is unchanged.`);
      console.log(`${model}: ${size.join(' × ')} m (x × height × z) with scale ${scale}${flags.units || flags.scale ? '' : ` (${p.unitsReason})`}, ${up === 'z' ? 'Z-up' : 'Y-up'}${flags.up ? '' : ` (${p.upReason})`}`);
    }
    let models = {};
    if (existsSync(out)) {
      models = read(out);
      if (!models || typeof models !== 'object' || Array.isArray(models)) fail(`${out}: must be a JSON object of slot: model`);
      // A scenario is a JSON object too: writing a slot into it breaks it (version and nodes are never slots).
      if ('nodes' in models || 'version' in models) fail(`${out} is a scenario (it has ${'nodes' in models ? 'nodes' : 'version'}), not a models file of slot: model. Give the models file with --models, and the scenario with --scenario; ${out} is unchanged.`);
      // Nor any other JSON (a proof, an operations file): a models file with keys has at least one real slot.
      const keys = Object.keys(models);
      if (keys.length && checkModelSlots(keys).length === keys.length)
        fail(`${out} is not a models file: none of its keys (${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}) is a model slot. Give a models file of slot: model with --models; ${out} is unchanged.`);
    }
    const had = slot in models;
    const prev = typeof models[slot] === 'object' && models[slot] ? models[slot] : {};
    // Keep the slot's other settings (animation, tint, lod...); replace what this command decides.
    const { src: _s, scale: _k, up: _u, offset: _o, ...keep } = prev;
    models[slot] = { ...entry, ...keep };
    writeFileSync(out, `${JSON.stringify(models, null, 2)}\n`);
    console.log(`${out}: ${had ? 'updated' : 'added'} "${slot}": ${JSON.stringify(models[slot])}`);
    console.log('Check the picture: `openflow3d build <scenario.json> -o scene.html --models ' + out + '`.');
    break;
  }
  case 'forecast-trucks': {
    const syntax = 'forecast-trucks <scenario.json> --operations ops.json [--now s] [--seeds 1-40]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file with the booked trucks', syntax);
    let f;
    try {
      const operations = operationsFlag();
      f = forecastTrucks(read(files[0]), operations, { now: timeFlag('now'), arrivals: arrivalsFlag(operations, read(files[0])), until: timeFlag('until'), seed: num('seed'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(f, null, 2));
      break;
    }
    const clock = (t) => (t === undefined ? '-' : `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`);
    const pct = (c) => (c === undefined ? '-' : `${Math.round(c.share * 100)}%${c.low === c.high ? '' : ` (${Math.round(c.low * 100)}-${Math.round(c.high * 100)}%)`}`);
    const short = f.trucks.some((t) => t.short);
    const rows = [['Truck', 'Now', 'Leave by', 'Leaves (early / middle / latest)', 'Late', 'Never comes', ...(short ? ['Without some orders'] : [])]];
    for (const t of f.trucks) rows.push([t.id, t.now === 'at the door' ? `at ${t.door}` : t.now, clock(t.leaveBy), t.now === 'left' ? `left ${clock(t.leaves.middle)}` : [t.leaves.early, t.leaves.middle, t.leaves.latest].map(clock).join(' / '), pct(t.late), pct(t.missing), ...(short ? [pct(t.short)] : [])]);
    console.log(`${f.runs} runs on from ${clock(f.now)}; times are hours and minutes of simulated time. In brackets, the 95% range of each chance.`);
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) console.log(`  ${r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()}`);
    break;
  }
  case 'handover': {
    const syntax = 'handover <scenario.json> --operations ops.json --now 21600 [-o page.html]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file with the booked trucks', syntax);
    if (flags.now === undefined) usage('give --now, the moment of the handover (seconds, or a time such as 6:00)', syntax);
    let h;
    try {
      const operations = operationsFlag();
      h = handover(read(files[0]), operations, { now: timeFlag('now'), arrivals: arrivalsFlag(operations, read(files[0])), ahead: timeFlag('ahead'), seed: num('seed'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    const text = flags.json ? JSON.stringify(h, null, 2) : handoverPage(h);
    if (!flags.out) {
      // Kept on stdout for redirects (> page.html); a terminal gets a hint, on stderr.
      if (!flags.json && process.stdout.isTTY) console.error('handover: writing HTML to the terminal; use -o file.html');
      console.log(text);
    }
    else {
      noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--arrivals', flags.arrivals]], [['-o', flags.out]]);
      writeFileSync(flags.out, text);
      console.error(`wrote ${flags.out}`);
    }
    break;
  }
  case 'plan-actual': {
    const syntax = 'plan-actual <scenario.json> --operations ops.json [--now s] [--seeds 1-20]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file with the booked trucks', syntax);
    let p;
    try {
      const operations = operationsFlag();
      p = planAgainstActual(read(files[0]), operations, { now: timeFlag('now'), arrivals: arrivalsFlag(operations, read(files[0])), until: timeFlag('until'), seed: num('seed'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(p, null, 2));
      break;
    }
    const clock = (t) => `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`;
    const n = Math.round(p.behind);
    console.log(`At ${clock(p.now)}: ${n > 0 ? `${n} load${n === 1 ? '' : 's'} behind the bookings` : n < 0 ? `${-n} load${n === -1 ? '' : 's'} ahead of the bookings` : 'level with the bookings'}. Times are hours and minutes of simulated time.`);
    if (n > 0) console.log(p.level.middle === undefined ? `Not level again by ${clock(p.until)} in most of ${p.runs} runs.` : `Level again about ${clock(p.level.middle)} (${p.runs} runs)${p.level.latest === undefined ? '' : `, by ${clock(p.level.latest)} in 9 of 10`}.`);
    if (p.worst.behind >= 0.5 && p.worst.behind > p.behind + 0.5) console.log(`Furthest behind at ${clock(p.worst.t)}: ${Math.round(p.worst.behind)} loads.`);
    // Every hour is enough to read; --json has every point.
    const rows = [['Time', 'Booked', 'Done', 'Forecast (low / middle / high)']];
    for (const x of p.points) if (x.t % 3600 === 0 || x.t === p.now || x.t === p.until) rows.push([`${clock(x.t)}${x.t === p.now ? ' now' : ''}`, String(Math.round(x.booked)), x.done === undefined ? '-' : String(x.done), x.forecast && x.t > p.now ? [x.forecast.low, x.forecast.middle, x.forecast.high].join(' / ') : '-']);
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) console.log(`  ${r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()}`);
    break;
  }
  case 'maintenance': {
    const syntax = 'maintenance <scenario.json> --jobs jobs.json [--operations ops.json] [--days 28]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.jobs) usage('give --jobs, a file with a list of { what, at, takes, every }', syntax);
    let r;
    try {
      r = maintenanceCalendar(read(files[0]), operationsFlag(), read(flags.jobs), { days: num('days'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    const clock = (t) => `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`;
    const bad = r.days.filter((d) => d.tooFew);
    const tight = r.days.filter((d) => !d.tooFew && d.hours.length);
    const some = (l) => (l.length ? `${l.length} (${l.slice(0, 10).map((d) => d.day).join(', ')}${l.length > 10 ? ', ...' : ''})` : 'none');
    console.log(`${r.days.length} days, from day 0. Days that leave too few: ${some(bad)}. Tight: ${some(tight)}.`);
    for (const d of r.days) {
      if (!d.out.length) continue;
      console.log(`Day ${d.day}${d.tooFew ? ': too few' : d.hours.length ? ': tight' : ''}`);
      for (const o of d.out) console.log(`  ${clock(o.from)}-${clock(o.to)}  ${o.what}${o.reason ? `, ${o.reason}` : ''}`);
      for (const h of d.hours) console.log(`  ${h.level === 'short' ? '!' : '~'} ${clock(h.from)}-${clock(h.to)}  ${h.team}: ${h.needed.toFixed(1)} h of work, ${h.left.toFixed(1)} h left to do it`);
      for (const t of d.trucks) console.log(`  ! ${clock(t.at)}  ${t.truck} is booked at ${t.door}`);
    }
    break;
  }
  case 'find-problems': {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'find-problems <scenario.json> [--operations ops.json] [--seed n]');
    let r;
    try {
      r = findProblems(read(files[0]), operationsFlag(), { duration: num('duration'), seed: num('seed'), streams: streamsFlag() });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    if (!r.problems.length) {
      console.log(`no problems found in this run (seed ${r.seed})`);
      break;
    }
    const clock = (t) => `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`;
    const min = (s) => `${fmt(s / 60)} min`;
    const pct = (x) => `${Math.round(x * 100)}%`;
    const tell = ({ kind, what, seconds, evidence: e }) => {
      if (kind === 'late') return `left ${min(seconds)} late${e.left === undefined ? ' so far' : ''}${e.cameAfterBooked > 60 ? `; it came ${min(e.cameAfterBooked)} after its time` : ''}${e.waitedForDoor > 60 ? `; it waited ${min(e.waitedForDoor)} for a door` : ''}`;
      if (kind === 'left behind') return `${e.orders} orders didn't go on it${e.stillHere ? `; ${e.stillHere} haven't shipped at all` : `; the last shipped ${min(seconds)} after its promised time`}`;
      if (kind === 'short-handed') return `${fmt(e.needed / 3600)} h of work for ${fmt(e.possible / 3600)} h that ${what} could do: at least ${e.more} more needed; work waited up to ${min(e.longestWait)}`;
      if (kind === 'blocked') return `held up for ${min(seconds)} (${pct(e.share)} of its time), ${e.times} times`;
      if (kind === 'congested') return `vehicles waited for each other for ${min(seconds)} (${pct(e.share)} of their work)`;
      return `nothing to do for ${pct(e.share)} of its time`;
    };
    const rows = [['', 'Problem', 'What', 'Worst', 'Where', ''], ...r.problems.map((p, i) => [String(i + 1), p.kind, p.what, `${clock(p.from)}-${clock(p.to)}`, p.place ?? '', tell(p)])];
    const w = rows[0].map((_, c) => Math.max(...rows.map((y) => y[c].length)));
    console.log(`One run (seed ${r.seed}), worst first; times are hours and minutes of simulated time.`);
    for (const y of rows) console.log(`  ${y.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()}`);
    const late = r.problems.find((p) => p.kind === 'late');
    if (late) console.log((streamsFlag() ?? read(files[0]).streams) !== 'shared' ? `\nWhy ${late.what} was late: openflow3d why-late with --truck ${late.what} --seed ${r.seed}` : '\nTo ask why-late about one of these trucks, run this with --streams separate, so that both look at the same run.');
    break;
  }
  case 'why-late': {
    const syntax = 'why-late <scenario.json> --operations ops.json [--truck id] [--seed n]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file with the booked trucks', syntax);
    let w;
    try {
      w = whyLate(read(files[0]), operationsFlag(), { truck: flags.truck, duration: num('duration'), seed: num('seed'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds), fixes: !flags['no-fixes'] });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(w ?? null, null, 2));
      break;
    }
    if (!w) {
      console.log('no truck left late in this run; try another --seed');
      break;
    }
    const clock = (t) => (t === undefined ? '-' : `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`);
    // Whole minutes, as the clock times are; under a minute in seconds.
    const min = (s) => (Math.abs(s) < 60 ? `${Math.round(Math.abs(s))} s` : `${Math.round(Math.abs(s) / 60)} min`);
    const STEP = { arrive: 'came', wait: 'waited for a door', dock: 'backed up', unload: 'was unloaded', load: 'was loaded' };
    const cause = (c) => {
      if (c.what === 'truck') return `${c.truck} was at ${c.door} for ${min(c.seconds)} of it`;
      if (c.what === 'closed') return `${c.door} was closed for ${min(c.seconds)} (${c.reason})`;
      if (c.what === 'down') return `${c.door} had failed for ${min(c.seconds)}`;
      if (c.what === 'full') return `${c.place} was full for ${min(c.seconds)}`;
      if (c.what === 'team') return `work waited up to ${min(c.seconds)} for ${c.team}`;
      return `the last order, ${c.order}: ${['placed', 'released', 'picked', 'staged', 'loaded'].filter((k) => c[k] !== undefined).map((k) => `${k} ${clock(c[k])}`).join(', ')}`;
    };
    w.chain.forEach((t, i) => {
      const when = t.late === undefined ? '' : t.left === undefined ? `, still there ${min(t.late)} after it had to leave (${clock(t.leaveBy)})` : t.late > 0 ? `, left ${clock(t.left)}, ${min(t.late)} late` : `, left ${clock(t.left)}, in time`;
      console.log(`${i ? `\n${t.id}, which was there before it` : t.id}${t.door ? ` at ${t.door}` : ''}${when}`);
      if (t.spare !== undefined) console.log(`  booked ${clock(t.booked)} to ${clock(t.leaveBy)}, with ${t.spare < 0 ? `${min(t.spare)} too little for the work` : `${min(t.spare)} to spare`}`);
      for (const s of t.steps) {
        if (Math.abs(s.lost) < 30) continue;
        console.log(`  ${clock(Math.min(s.from, s.to))}  ${STEP[s.step]} ${min(s.lost)} ${s.step === 'arrive' ? (s.lost > 0 ? 'after' : 'before') + ' its time' : s.lost > 0 ? 'longer than needed' : 'less than usual'}`);
        for (const c of s.because) console.log(`          ${cause(c)}`);
      }
    });
    if (w.heldUp.length) console.log(`\nHeld up by it: ${w.heldUp.map((h) => `${h.truck} for ${min(h.seconds)}${h.late > 0 ? ` (left ${min(h.late)} late)` : ' (left in time)'}`).join(', ')}`);
    if (w.orders && (w.orders.behind || w.orders.late)) console.log(`\nOrders: ${w.orders.behind} left behind, ${w.orders.late} shipped after their promised time`);
    if (flags['no-fixes'] || !(w.chain[0].late > 0)) break;
    if (!w.fixes.length) {
      console.log(`\nNone of the ${w.tried.length} changes tried gets it away in time.`);
      break;
    }
    const pct = (c) => `${Math.round(c.share * 100)}%`;
    console.log(`\nWhat gets it away in time, the smallest of each kind (${w.tried.length} tried; each checked on other days too):`);
    for (const f of w.fixes) {
      const c = f.change;
      const what = 'truck' in c ? `book ${c.truck} for ${clock(c.at)}` : `${c.count} more in ${c.add}, ${clock(c.from)} to ${clock(c.to)}`;
      console.log(`  ${what}: late ${pct(f.before)} -> ${pct(f.after)} of the time; trucks late a run ${fmt(f.trucksLate.before)} -> ${fmt(f.trucksLate.after)}`);
    }
    break;
  }
  case 'delay-impact': {
    const syntax = 'delay-impact <scenario.json> --operations ops.json --truck id --delay 30m';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file with the booked trucks', syntax);
    if (!flags.truck) usage('give --truck, the booked truck that is late', syntax);
    if ((flags.delay === undefined) === (flags.arrives === undefined)) usage('give --delay (such as 30m, 1h or 1800 seconds) or --arrives (such as 7:30), one of them', syntax);
    // The same time forms as every command (timeFlag).
    const r = delayImpact(read(files[0]), operationsFlag(), {
      truck: flags.truck,
      ...(flags.delay !== undefined
        ? { delay: timeFlag('delay', `--delay must be seconds or a time such as 30m or 1h, not "${flags.delay}"`) }
        : { arrives: timeFlag('arrives', `--arrives must be a time such as 7:30, or seconds, not "${flags.arrives}"`) }),
      duration: num('duration'),
      seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds),
      fixes: !flags['no-fixes'],
    });
    if (flags.json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    const clock = (t) => (t === undefined ? '-' : `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`);
    const mins = (s) => `${s >= 0 ? '+' : '-'}${Math.round(Math.abs(s) / 60)} min`;
    const pct = (c) => `${Math.round(c.share * 100)}%`;
    const table = (rows) => {
      const w = rows[0].map((_, c) => Math.max(...rows.map((y) => y[c].length)));
      for (const y of rows) console.log(`  ${y.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd()}`);
    };
    const n = r.seeds.length;
    // With --arrives the truck may come early: say when it comes, not that it is late.
    const changed = 'arrives' in r.change && r.change.arrives !== undefined ? `with ${r.truck} coming at ${clock(r.change.arrives)}${r.change.arrives < r.delayed.booked ? ` (early: booked ${clock(r.delayed.booked)})` : ''}` : `with ${r.truck} late`;
    console.log(`${n} pairs of runs with the same luck, as it is and ${changed}; times are hours and minutes of simulated time.\n`);
    for (const line of r.summary) console.log(line);
    console.log('\nDoors');
    table([['', 'Truck at it (min)', 'With the delay', 'Difference', `${r.truck} there`], ...r.doors.map((d) => [d.door, String(Math.round(d.busy.base.mean / 60)), String(Math.round(d.busy.variant.mean / 60)), `${mins(d.busy.diff.mean)}${d.busy.significant ? ' *' : ''}`, `${d.delayed.before} -> ${d.delayed.after} of ${n}`])]);
    if (r.waited.length) {
      console.log('\nWaited for a door a minute or more');
      table([['', 'Door', 'Runs', 'Mean wait (min)', 'Only with the delay'], ...r.waited.map((w) => [w.truck, w.door ?? '-', `${w.before.runs} -> ${w.after.runs}`, `${Math.round(w.before.mean / 60)} -> ${Math.round(w.after.mean / 60)}`, w.new ? `${w.new} run${w.new === 1 ? '' : 's'}` : ''])]);
    }
    if (r.teams.length) {
      console.log('\nWork waits for (mean seconds a task)');
      table([['', 'As it is', 'With the delay', 'Difference'], ...r.teams.map((t) => [t.team, fmt(t.wait.base.mean), fmt(t.wait.variant.mean), `${t.wait.diff.mean >= 0 ? '+' : ''}${fmt(t.wait.diff.mean)}${t.wait.significant ? ' *' : ''}`])]);
    }
    if (r.orders) {
      console.log(`\nOrders late a run: ${fmt(r.orders.late.base.mean)} -> ${fmt(r.orders.late.variant.mean)} (lines ${fmt(r.orders.lines.base.mean)} -> ${fmt(r.orders.lines.variant.mean)}); not on their truck: ${fmt(r.orders.missed.base.mean)} -> ${fmt(r.orders.missed.variant.mean)}`);
      if (r.orders.slipped.length) table([['Order', 'Lines', 'Truck', 'Ship by', 'Late (runs)', 'Not on it (runs)', 'Goes on'], ...r.orders.slipped.slice(0, 12).map((o) => [o.order, String(o.lines), o.promised, clock(o.shipBy), `${o.late.before} -> ${o.late.after}`, `${o.missed.before} -> ${o.missed.after}`, o.truck ?? 'no truck'])]);
      if (r.orders.slipped.length > 12) console.log(`  and ${r.orders.slipped.length - 12} more (--json lists them all)`);
    }
    console.log('\nNext loading schedule');
    const d = r.delayed;
    const row = (id, x, leaveBy, late) => [id, clock(leaveBy), clock(x.before.mean), clock(x.after.mean), `${mins(x.diff.mean)} ± ${Math.round((Number.isFinite(x.diff.half) ? x.diff.half : 0) / 60)}`, `${pct(late.before)} -> ${pct(late.after)}`];
    table([['', 'Leave by', 'Leaves', 'With the delay', 'Difference', 'Late'], row(`${d.truck} (late)`, d.left, d.leaveBy, d.late), ...r.departures.map((x) => row(x.truck, x.left, x.leaveBy, x.late))]);
    if (r.chain.length) console.log(`\nKnock-on: ${r.chain.map((c) => `${c.by} held up ${c.truck} at ${c.door} (${c.runs} of ${n} runs, ${Math.round(c.later / 60)} min)`).join('; ')}`);
    if (r.fixes.length) {
      console.log(`\nChanges that help, the smallest of each kind (${r.tried.length} tried; each checked on every seed). Other trucks late a run:`);
      for (const f of r.fixes) console.log(`  ${describeChange(f.change)}: ${fmt(f.othersLate.before)} as it is, ${fmt(f.othersLate.delayed)} with the delay, ${fmt(f.othersLate.after)} with this${f.back ? '' : ' (not back)'}`);
    }
    break;
  }
  case 'try-changes': {
    const syntax = 'try-changes <scenario.json> --changes plans.json [--operations ops.json] [--seeds 1-10]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.changes) usage('give --changes, a file with a list of { name, changes }', syntax);
    let r;
    try {
      r = tryChanges(read(files[0]), operationsFlag(), read(flags.changes), { duration: num('duration'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    const pm = (s) => (Number.isFinite(s.half) ? `${fmt(s.mean)} ± ${fmt(s.half)}` : fmt(s.mean));
    console.log(`${r.seeds.length} pairs of runs with the same luck; ± is the 95% half-width; * = more than chance`);
    for (const x of r.results) {
      const rows = [['', 'As it is', 'Changed', 'Difference', ''], ...x.differences.map((d) => [d.kpi, fmt(d.base.mean), fmt(d.variant.mean), `${d.diff.mean >= 0 ? '+' : ''}${pm(d.diff)}`, d.significant ? '*' : ''])];
      const w = rows[0].map((_, c) => Math.max(...rows.map((y) => y[c].length)));
      console.log(`\n${x.name}`);
      for (const y of rows) console.log(`  ${y.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd()}`);
    }
    break;
  }
  case 'work-by-hour': {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, 'work-by-hour <scenario.json> [--operations ops.json] [--every 3600] [--seeds 1-8]');
    let w;
    try {
      w = workByHour(read(files[0]), operationsFlag(), { duration: num('duration'), every: num('every'), seeds: flags.seeds === undefined ? undefined : seedList(flags.seeds) });
    } catch (e) {
      throw e;
    }
    if (flags.json) {
      console.log(JSON.stringify(w, null, 2));
      break;
    }
    const clock = (t) => `${Math.floor(Math.round(t / 60) / 60)}:${String(Math.round(t / 60) % 60).padStart(2, '0')}`;
    console.log(`Hours of work, the mean of ${w.runs} runs`);
    for (const t of w.teams) {
      console.log(`${t.id}: ${t.size} ${t.kind === 'crew' ? (t.size === 1 ? 'person' : 'people') : `vehicle${t.size === 1 ? '' : 's'}`}`);
      const rows = [['From', 'Needed', 'Possible', 'Done', 'Carried on', 'Needed more than possible'], ...t.hours.map((h) => [clock(h.from), ...[h.needed, h.possible, h.done, h.carried].map((x) => x.toFixed(1)), h.short.share ? `in ${Math.round(h.short.share * w.runs)} of ${w.runs} runs` : ''])];
      const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
      for (const r of rows) console.log(`  ${r.map((c, i) => (i && i < 5 ? c.padStart(wide[i]) : c.padEnd(wide[i]))).join('  ').trimEnd()}`);
    }
    break;
  }
  case 'import-operations': {
    const syntax = 'import-operations <scenario.json> --operations ops.json [--trucks trucks.csv] [--orders orders.csv] -o new-ops.json';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.operations) usage('give --operations, the file that says how the site is run', syntax);
    if (!flags.trucks && !flags.orders) usage('give --trucks, --orders or both', syntax);
    if (!flags.out) usage('give -o for the new operations file', syntax);
    noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--trucks', flags.trucks], ['--orders', flags.orders]], [['-o', flags.out]]);
    const text = (f) => {
      if (f === undefined) return undefined;
      try {
        return readFileSync(f, 'utf8');
      } catch (e) {
        return fail(`${f}: ${e.message}`);
      }
    };
    const doors = flags.docks === undefined ? undefined : Object.fromEntries(flags.docks.split(',').map((p) => {
      const [a, b, more] = p.split('=').map((x) => x.trim());
      if (!a || !b || more !== undefined) fail(`--docks takes pairs such as "D1=door-1,D2=door-2", not "${p}"`);
      return [a, b];
    }));
    let r;
    try {
      r = importOperations(read(files[0]), operationsFlag(), { trucks: text(flags.trucks), orders: text(flags.orders), start: flags.start, doors, area: flags.area });
    } catch (e) {
      throw e;
    }
    const left = r.issues.filter((i) => !i.used).length;
    const refuse = r.problems.length > 0 || (flags.strict && r.issues.length > 0);
    if (!refuse) writeFileSync(flags.out, `${JSON.stringify(r.operations, null, 2)}\n`);
    if (flags.json) {
      const { operations: _, ...report } = r;
      console.log(JSON.stringify({ ...report, written: refuse ? null : flags.out }, null, 2));
    } else {
      if (flags.trucks) console.log(`Trucks: ${r.trucks.used} of ${r.trucks.rows} rows used`);
      if (flags.orders) console.log(`Orders: ${r.orders.used} of ${r.orders.rows} rows used, ${r.orders.orders} orders`);
      if (r.start) console.log(`Time 0 is ${r.start}`);
      for (const k of ['trucks', 'orders']) if (r.ignored[k].length) console.log(`Not read from ${flags[k]}: ${r.ignored[k].join(', ')}`);
      for (const i of r.issues) console.error(`${MARK.warn} ${flags[i.file]}:${i.line}: ${i.message}${i.used ? '' : ' (left out)'}`);
      for (const p of r.problems) console.error(`${MARK.fail} ${p.path}: ${p.message}`);
      if (refuse) console.error(`Nothing written${r.problems.length ? ': the operations would not run' : ` (--strict): ${r.issues.length} rows to look at`}`);
      else console.log(`Operations → ${flags.out}${left ? ` (${left} rows left out)` : ''}`);
    }
    if (refuse) exitAfterOutput(1);
    break;
  }
  case 'cosim': {
    const syntax = 'cosim <scenario.json> --model cosim.json [--seed n] [--port n | --xml modelDescription.xml]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (flags.model === undefined) usage('give the model description with --model (schema/cosim-model-v1.json)', syntax);
    if (flags.port !== undefined && flags.xml !== undefined) fail('--port serves the participant and --xml writes its description; give one');
    noClobber([['the scenario', files[0]], ['--model', flags.model]], [['--xml', flags.xml]]);
    const spec = read(files[0]);
    const issues = validateScenario(spec);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    const model = read(flags.model);
    const modelIssues = validateCosimModel(model);
    if (modelIssues.length) fail(`${flags.model}: ${modelIssues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
    const seed = num('seed');
    const make = () => new SimParticipant({ name: 'openflow3d', model, scenario: spec, seed });
    let participant;
    try {
      participant = make();
    } catch (e) {
      fail(`${flags.model}: ${e.message}`);
    }
    if (flags.xml !== undefined) {
      if (!/\.xml$/i.test(flags.xml)) fail(`--xml must name an .xml file, not "${flags.xml}"`);
      outFolder('--xml', flags.xml);
      writeFileSync(flags.xml, modelDescriptionXml(participant.model));
      console.log(`FMI 3.0 model description of "${model.name}" (${model.variables.length} variables) → ${flags.xml}`);
      break;
    }
    if (flags.port !== undefined) {
      if (!/^\d+$/.test(flags.port) || Number(flags.port) > 65535) fail(`--port must be a whole number from 0 to 65535, not "${flags.port}"`);
      const server = await serveTcp(make, { port: Number(flags.port) });
      console.error(`openflow3d cosim: "${model.name}" on 127.0.0.1:${server.port} (line-delimited JSON-RPC, docs/cosim.md); Ctrl-C to stop`);
      await new Promise(() => {});
    }
    // stdio: stdout carries only the answers.
    const channel = serveStdio(participant);
    await new Promise((done) => channel.onClose(done));
    process.exit(0);
  }
  case 'energy': {
    const syntax = 'energy <scenario.json> [--operations ops.json] [--model energy.json] [--seed n] [--duration s] [--json] [--csv equipment.csv]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (flags.csv !== undefined && !/\.csv$/i.test(flags.csv)) fail(`--csv must name a .csv file, not "${flags.csv}"`);
    const curveCsv = flags.csv ? flags.csv.replace(/\.csv$/i, '.curve.csv') : undefined;
    noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--model', flags.model]], [['--csv', flags.csv], ['--csv curve', curveCsv]]);
    const spec = read(files[0]);
    const ops = operationsFlag();
    const issues = issuesOf(spec, ops);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    // One figure, or 24 by hour of day: "300" or "420,410,…".
    const hourlyFlag = (k) => {
      if (flags[k] === undefined) return undefined;
      const parts = flags[k].split(',').map((x) => x.trim());
      if (!parts.every((x) => DECIMAL.test(x))) fail(`--${k} must be a number, or 24 comma-separated numbers (one per hour of the day from midnight), not "${flags[k]}"`);
      if (parts.length !== 1 && parts.length !== 24) fail(`--${k} must have 1 or 24 figures, not ${parts.length}`);
      const v = parts.map(Number);
      if (!v.every(Number.isFinite)) fail(`--${k} must be finite numbers, not "${flags[k]}"`);
      return v.length === 1 ? v[0] : v;
    };
    let energy = {};
    if (flags.model !== undefined) {
      try {
        energy = energyOptionsFromFile(read(flags.model));
      } catch (e) {
        if (e instanceof EnergyModelError) fail(`${flags.model}: ${e.issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
        throw e;
      }
    }
    const every = num('every');
    if (every !== undefined && every < (spec.dt ?? 0.02)) fail(`--every must be at least the time step (${spec.dt ?? 0.02} s), not ${flags.every}`);
    const duration = num('duration') ?? spec.duration ?? 3600;
    if (Math.round(duration / (spec.dt ?? 0.02)) < 1) fail(`--duration ${duration} s is less than half a step (dt ${spec.dt ?? 0.02} s): nothing would run`);
    const carbon = hourlyFlag('carbon');
    const price = hourlyFlag('price');
    let r;
    try {
      r = energyOfScenario(spec, {
        ...energy,
        ...(ops !== undefined && { operations: ops }),
        seed: num('seed'),
        duration,
        streams: streamsFlag(),
        ...(every !== undefined && { interval: every }),
        ...(carbon !== undefined && { carbon }),
        ...(price !== undefined && { price }),
      });
    } catch (e) {
      if (e instanceof EnergyModelError) fail(`${flags.model ?? 'energy'}: ${e.issues.map((i) => `${i.path.replace(/^\$\.model/, '$')}: ${i.message}`).join('\n')}`);
      throw e;
    }
    const rep = r.report;
    if (flags.csv) {
      writeFileSync(flags.csv, energyCSV(rep));
      writeFileSync(curveCsv, energyCSV(rep, 'curve'));
    }
    if (flags.json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    const k = (x) => (Math.abs(x) >= 100 ? x.toFixed(1) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(3));
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    console.log(`${r.scenario ?? basename(files[0])}: ${Number(rep.to.toFixed(6))} s simulated (seed ${r.seed}): ${k(rep.kWh)} kWh from the grid`);
    if (rep.peak) console.log(`  peak ${k(rep.peak.kW)} kW (${rep.peak.from}–${Number(rep.peak.to.toFixed(6))} s); mean ${k(rep.to > rep.from ? rep.kWh / ((rep.to - rep.from) / 3600) : 0)} kW; used while nothing was being done: ${pct(rep.standbyShare)}`);
    if (rep.kWhPerLoad !== null) console.log(`  per load: ${k(rep.kWhPerLoad)} kWh (${rep.loads} loads left)`);
    if (rep.kWhPerLine !== null) console.log(`  per order line: ${k(rep.kWhPerLine)} kWh (${rep.lines} lines)`);
    if (rep.co2) console.log(`  CO₂: ${k(rep.co2.kg)} kg (${k(rep.co2.gPerKWh)} g/kWh on average)`);
    if (rep.cost) console.log(`  cost: ${k(rep.cost.total)}${rep.cost.currency ? ` ${rep.cost.currency}` : ''} (${k(rep.cost.perKWh)} a kWh on average)`);
    console.log('  by kind:');
    const kinds = Object.entries(rep.byKind);
    const wk = Math.max(...kinds.map(([n]) => n.length));
    for (const [n, v] of kinds) console.log(`    ${n.padEnd(wk)}  ${k(v).padStart(9)} kWh  ${pct(rep.kWh > 0 ? v / rep.kWh : 0).padStart(6)}`);
    const top = [...rep.equipment].sort((a, b) => b.kWh - a.kWh || (a.id < b.id ? -1 : 1)).slice(0, 10);
    if (top.length) {
      console.log(`  most energy (${top.length} of ${rep.equipment.length}):`);
      const wi = Math.max(...top.map((e) => e.id.length));
      for (const e of top) console.log(`    ${e.id.padEnd(wi)}  ${e.kind.padEnd(11)} ${k(e.kWh).padStart(9)} kWh${e.fromBatteryKWh !== undefined ? `  (charging; ${k(e.fromBatteryKWh)} kWh used from its battery)` : ''}`);
    }
    console.log(`  power, kW every ${rep.interval} s: ${rep.curve.map((p) => k(p.kW)).join(' ')}`);
    for (const w of rep.warnings) console.error(`${MARK.warn} ${w}`);
    if (rep.defaults.length) console.log(`  default figures (assumptions) for: ${rep.defaults.join(', ')}; give your own with --model (docs/energy.md)`);
    if (flags.csv) console.log(`Equipment → ${flags.csv}; power curve → ${curveCsv}`);
    break;
  }
  case 'capacity':
  case 'plan-capacity': {
    const plan = cmd === 'plan-capacity';
    const syntax = plan
      ? 'plan-capacity <scenario.json> [--operations ops.json] --forecast forecast.csv (--curve curve.json | --levels 3,6,9 --target-time s)'
      : 'capacity <scenario.json> [--operations ops.json] --volumes 60,110,160 --levels 3,6,9 --target-time s';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (flags.csv !== undefined && !/\.csv$/i.test(flags.csv)) fail(`--csv must name a .csv file, not "${flags.csv}"`);
    noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--shifts', flags.shifts], ['--forecast', flags.forecast], ['--curve', flags.curve]], [['-o', flags.out], ['--csv', flags.csv]]);
    const spec = read(files[0]);
    const ops = operationsFlag();
    const issues = issuesOf(spec, ops);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    const site = ops === undefined ? spec : { scenario: spec, operations: ops };
    const list = (k) => {
      const parts = flags[k].split(',').map((x) => x.trim());
      if (!parts.every((x) => DECIMAL.test(x))) fail(`--${k} must be comma-separated numbers, not "${flags[k]}"`);
      return parts.map(Number);
    };
    // The options of a curve, from the flags; undefined when none are given.
    const curveFlags = () => {
      if (flags.levels === undefined) usage('give --levels: the people to try, e.g. 3,6,9', syntax);
      if (flags['target-time'] === undefined) usage('give --target-time: the seconds an order or load should be done within', syntax);
      const staff = flags.staff === undefined ? undefined : flags.staff.split(',').map((x) => x.trim());
      if (staff?.some((x) => !x)) fail(`--staff must be ids separated by commas, not "${flags.staff}"`);
      let levels;
      if (/=/.test(flags.levels)) {
        levels = flags.levels.split(',').map((l) =>
          Object.fromEntries(
            l.split('+').map((part) => {
              const m = /^\s*([^=]+?)\s*=\s*(\d+)\s*$/.exec(part);
              if (!m) fail(`--levels: "${l}" must be id=people joined by +, e.g. "pickers=6+pack=2"`);
              return [m[1], Number(m[2])];
            }),
          ),
        );
      } else levels = list('levels');
      if (flags['fixed-cost'] !== undefined && flags['labour-cost'] === undefined) fail('--fixed-cost goes with --labour-cost');
      if (flags.currency !== undefined && flags['labour-cost'] === undefined) fail('--currency goes with --labour-cost');
      const seeds = flags.seeds === undefined ? undefined : seedList(flags.seeds);
      const opts = {
        staffing: { ...(staff && { target: staff.length === 1 ? staff[0] : staff }), levels },
        targetTime: num('target-time'),
        ...(flags.shifts !== undefined && { shifts: read(flags.shifts) }),
        ...(flags['service-level'] !== undefined && { serviceLevel: num('service-level') }),
        ...(seeds && { seeds }),
        ...(flags.duration !== undefined && { duration: num('duration') }),
        ...(flags.warmup !== undefined && { warmup: num('warmup') }),
        ...(streamsFlag() && { streams: streamsFlag() }),
        ...(flags['labour-cost'] !== undefined && {
          costs: { labourPerHour: num('labour-cost'), ...(flags['fixed-cost'] !== undefined && { fixedPerHour: num('fixed-cost') }), ...(flags.currency !== undefined && { currency: flags.currency }) },
        }),
      };
      return opts;
    };
    let pool;
    const workers = num('workers');
    if (workers !== undefined) {
      if (!Number.isInteger(workers)) fail(`--workers must be a whole number, not ${flags.workers}`);
      pool = curveWorkers(nodeWorker(new URL('../dist/network/worker-extra.js', import.meta.url)), workers);
    }
    const fmtNum = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : x.toFixed(d));
    try {
      if (!plan) {
        if (flags.volumes === undefined) usage('give --volumes: the offered volumes per hour to try, e.g. 60,110,160', syntax);
        const curve = await capacityCurve(site, { ...curveFlags(), volumes: list('volumes'), ...(pool && { run: pool.run }) });
        const file = capacityCurveFile(curve);
        if (flags.out) writeFileSync(flags.out, capacityCurveJson(file));
        if (flags.csv) writeFileSync(flags.csv, capacityCurveCsv(file));
        if (flags.json) {
          console.log(JSON.stringify(file, null, 2));
          break;
        }
        const m = file.metadata;
        const money = m.costs ? ` ${m.costs.currency ?? ''}`.trimEnd() : '';
        console.log(`${m.name ?? basename(files[0])}: capacity over ${m.seeds.length} seeds, ${m.duration - m.warmup} s measured each; unit: ${m.unit}; service: ${m.serviceLevel * 100}% within ${m.targetTime} s`);
        const head = ['option', 'volume/h', 'done/h', '± 95%', 'service', 'lead s', 'p95 s', 'busiest', 'labour h/h', ...(m.costs ? [`cost/${m.unit}${money}`] : []), 'ok'];
        const rows = file.rows.map((r) => [
          r.option,
          String(r.volume),
          fmtNum(r.throughput),
          r.throughputHigh === null ? '–' : fmtNum(r.throughputHigh - r.throughput),
          `${(r.serviceLevel * 100).toFixed(1)}%`,
          fmtNum(r.leadTimeMean, 0),
          fmtNum(r.leadTimeP95, 0),
          r.bindingResource ? `${r.bindingResource} ${(r.bindingUtilisation * 100).toFixed(0)}%` : '–',
          fmtNum(r.labourHoursPerHour, 2),
          ...(m.costs ? [fmtNum(r.costPerUnit, 2)] : []),
          `${r.feasible ? MARK.pass : MARK.fail}${r.envelope ? ' *' : ''}`,
        ]);
        const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
        console.log(`  ${head.map((h, i) => (i ? h.padStart(w[i]) : h.padEnd(w[i]))).join('  ')}`);
        for (const r of rows) console.log(`  ${r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ')}`);
        console.log(`  ${MARK.pass} keeps up and meets service; * the fewest people that do at that volume`);
        for (const o of curve.options) console.log(`  ${o.option}: knee ${o.knee ?? 'none'} per hour, at most ${fmtNum(o.capacity)} done per hour${o.binding ? `; then bound by ${o.binding}` : ''}`);
        if (m.costs) console.log(`  costs are inputs: ${m.costs.labourPerHour} per paid hour${m.costs.fixedPerHour ? ` and ${m.costs.fixedPerHour} per hour fixed` : ''}`);
        if (flags.out || flags.csv) console.log(`Facility capacity file → ${[flags.out, flags.csv].filter(Boolean).join(' and ')}`);
        break;
      }
      if (flags.forecast === undefined) usage('give --forecast: the demand forecast (CSV or JSON)', syntax);
      if (flags.volumes !== undefined) fail('--volumes does not apply to plan-capacity: the forecast gives the volumes');
      let text;
      try {
        text = readFileSync(flags.forecast, 'utf8');
      } catch (e) {
        fail(`${flags.forecast}: ${e.message}`);
      }
      let forecast;
      try {
        forecast = readDemandForecast(text, { ...(flags.hours !== undefined && { hours: num('hours') }) });
      } catch (e) {
        if (e instanceof ForecastError) fail(`${flags.forecast}: ${e.issues.join('\n')}`);
        throw e;
      }
      let opts;
      if (flags.curve !== undefined) {
        for (const k of ['levels', 'staff', 'shifts', 'target-time', 'service-level', 'seeds', 'duration', 'warmup', 'streams', 'labour-cost', 'fixed-cost', 'currency', 'workers'])
          if (flags[k] !== undefined) fail(`--${k} makes a curve; with --curve the curve is made already`);
        let curveText;
        try {
          curveText = readFileSync(flags.curve, 'utf8');
        } catch (e) {
          fail(`${flags.curve}: ${e.message}`);
        }
        try {
          opts = { curve: readCapacityCurve(curveText), ...(flags['allow-mismatch'] && { allowMismatch: true }) };
        } catch (e) {
          if (e instanceof CapacityCurveError) fail(`${flags.curve}: ${e.issues.join('\n')}`);
          throw e;
        }
      } else {
        if (flags['allow-mismatch']) fail('--allow-mismatch is for a curve given with --curve; without one the curve is made from this site');
        opts = { ...curveFlags(), ...(pool && { run: pool.run }) };
      }
      let r;
      try {
        r = await planCapacity(site, forecast, opts);
      } catch (e) {
        if (flags.curve !== undefined && /^planCapacity: the curve was made/.test(e?.message)) fail(`${flags.curve}: ${e.message.replace(/^planCapacity: /, '').replace('pass allowMismatch: true', 'give --allow-mismatch')}`);
        throw e;
      }
      for (const w of r.warnings ?? []) console.error(`Warning: ${flags.curve}: ${w}`);
      if (flags.csv) writeFileSync(flags.csv, capacityPlanCsv(r));
      if (flags.json) {
        console.log(JSON.stringify(r, null, 2));
        break;
      }
      const unit = r.curve.metadata.unit;
      console.log(`${r.curve.metadata.name ?? basename(files[0])}: staffing for ${forecast.periods.length} periods (service: ${r.curve.metadata.serviceLevel * 100}% within ${r.curve.metadata.targetTime} s)`);
      for (const p of r.periods)
        console.log(
          `  ${p.period}: ${p.volume} ${unit}s in ${p.hours} h (${fmtNum(p.perHour)}/h) → ${p.option === null ? (p.headcount === 0 ? 'nobody' : 'none feasible') : `${p.option}, ${fmtNum(p.labourHours)} paid hours${p.cost === null ? '' : `, cost ${fmtNum(p.cost, 0)}`}`}${p.note ? ` (${p.note})` : ''}`,
        );
      if (r.periods.some((p) => p.option === null && p.headcount !== 0)) process.exitCode = 1;
      if (flags.csv) console.log(`Plan → ${flags.csv}`);
    } finally {
      pool?.close();
    }
    break;
  }
  case 'deliver': {
    const syntax = 'deliver <plan.json|plan.csv> [--json] [--csv out.csv] [--access] [--rules rules.json] [--improve [-o improved.json]]';
    if (files.length !== 1) usage(`give one load plan file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (flags.out && !flags.improve) fail('-o writes the improved plan: give --improve too');
    if (flags.rules === true) fail('--rules needs a file: --rules rules.json');
    if (flags.vehicle === true) fail('--vehicle needs a file: --vehicle vehicle.json');
    if (flags.round === true) fail('--round needs a file: --round round.json');
    if (flags.reorder && flags.round === undefined) fail('--reorder suggests a stop order for the round: give --round round.json too');
    noClobber([['the plan', files[0]], ['--rules', flags.rules], ['--vehicle', flags.vehicle], ['--round', flags.round]], [['--csv', flags.csv], ['-o', flags.out]]);
    const isCsv = /\.csv$/i.test(files[0]);
    let plan;
    if (isCsv) {
      let text;
      try {
        text = readFileSync(files[0], 'utf8');
      } catch (e) {
        fail(`${files[0]}: ${e.message}`);
      }
      try {
        plan = loadPlanFromCsv(text, basename(files[0]));
      } catch (e) {
        fail(`${files[0]}: ${e.message}`);
      }
    } else plan = read(files[0]);
    const tolerance = num('tolerance');
    const supportTolerance = num('support-tolerance');
    if (flags.access && flags.doors) fail('give --access (one rear door) or --doors (a door per compartment), not both');
    if (flags.rule !== undefined && flags.rule !== 'rests-on' && flags.rule !== 'above') fail(`--rule must be above or rests-on, not "${flags.rule}"`);
    const opts = { access: flags.doors ? 'doors' : !!flags.access, ...(flags.rule ? { rule: flags.rule } : {}), ...(tolerance === undefined ? {} : { tolerance }), ...(supportTolerance === undefined ? {} : { supportTolerance }) };
    // A CSV's cases[i] is its data row i + 1, on line i + 2.
    const where = (path) => (isCsv ? path.replace(/^cases\[(\d+)\]/, (m, i) => `${m} (line ${Number(i) + 2})`) : path);
    const issues = validateLoadPlan(plan, opts);
    if (issues.length) fail(`${files[0]}: not a valid load plan:\n${issues.map((i) => `  ${where(i.path)}: ${i.message}`).join('\n')}`);
    if (flags.strict && flags.rules === undefined && flags.vehicle === undefined && plan.vehicle === undefined && flags.round === undefined && plan.round === undefined) fail('--strict fails the run on stacking, weight and balance or round findings: give --rules, --vehicle or --round too');
    const round = flags.round === undefined ? undefined : read(flags.round);
    if (round !== undefined) {
      const bad = roundIssues(round, plan);
      if (bad.length) fail(`${flags.round}: not a valid delivery round for this plan:\n${bad.map((i) => `  ${i}`).join('\n')}`);
    }
    const vehicle = flags.vehicle === undefined ? undefined : read(flags.vehicle);
    if (vehicle !== undefined) {
      const bad = vehicleIssues(vehicle, plan);
      if (bad.length) fail(`${flags.vehicle}: not a valid vehicle for this plan:\n${bad.map((i) => `  ${i}`).join('\n')}`);
    }
    const rules = flags.rules === undefined ? undefined : read(flags.rules);
    if (rules !== undefined) {
      const bad = stackingRulesIssues(rules, plan);
      if (bad.length) fail(`${flags.rules}: not valid stacking rules:\n${bad.map((i) => `  ${i}`).join('\n')}`);
    }
    const times = ['handle', 'rehandle', 'pallet-move'].filter((k) => flags[k] !== undefined);
    if (flags['pallet-move'] !== undefined && !opts.access) fail('--pallet-move is the time to move a pallet out of the way: give --access or --doors too');
    if (flags['pallet-move-side'] !== undefined && opts.access !== 'doors') fail('--pallet-move-side is the time to move a pallet at a side door: give --doors too');
    if (flags['pallet-move-side'] !== undefined) times.push('pallet-move-side');
    const given = { ...(flags.handle !== undefined ? { handle: num('handle') } : {}), ...(flags.rehandle !== undefined ? { rehandle: num('rehandle') } : {}), ...(flags['pallet-move'] !== undefined ? { palletMove: num('pallet-move') } : {}), ...(flags['pallet-move-side'] !== undefined ? { palletMoveSide: num('pallet-move-side') } : {}) };
    const timing = flags.timing ? { ...DEFAULT_DELIVERY_TIMING, ...given } : times.length ? given : undefined;
    let r;
    try {
      r = simulateDelivery(plan, { ...opts, ...(timing ? { timing } : {}), ...(rules ? { stacking: rules } : {}), ...(vehicle ? { vehicle } : {}), ...(round ? { round } : {}) });
    } catch (e) {
      if (e instanceof LoadPlanError) fail(`${files[0]}: ${e.message}`);
      throw e;
    }
    const check = checkDelivery(plan, r, opts);
    if (!check.ok) process.exitCode = 1;
    // The stacking report found again by the plain count, with the unload's tolerances unless the rules set their own.
    const stackCheck = r.stacking ? recheckStacking(plan, r.stacking, { tolerance: r.options.tolerance, supportTolerance: r.options.supportTolerance, ...rules }) : null;
    if (stackCheck && !stackCheck.ok) process.exitCode = 1;
    if (flags.strict && r.stacking && (!r.stacking.ok || r.stops.some((s) => !s.stacking.ok))) process.exitCode = 1;
    if (flags.strict && r.balance && (!r.balance.ok || r.stops.some((s) => !s.balance.ok))) process.exitCode = 1;
    if (flags.strict && r.round && !r.round.ok) process.exitCode = 1;
    let reorder = null;
    if (flags.reorder) {
      try {
        reorder = suggestRoundOrder(plan, { ...opts, ...(timing ? { timing } : {}), round: round ?? plan.round });
      } catch (e) {
        fail(`--reorder: ${e.message.replace(/^suggestRoundOrder: /, '')}`);
      }
    }
    const imp = flags.improve ? improveLoadPlan(plan, { ...(tolerance === undefined ? {} : { tolerance }), ...(supportTolerance === undefined ? {} : { supportTolerance }), ...(flags.rule ? { rule: flags.rule } : {}), access: flags.doors ? 'doors' : 'rear' }) : null;
    if (flags.csv) writeFileSync(flags.csv, deliveryCsv(r));
    if (imp && flags.out) writeFileSync(flags.out, `${JSON.stringify(imp.plan, null, 1)}\n`);
    if (flags.json) {
      const out = { plan: plan.name ?? basename(files[0]), ...r, check, ...(stackCheck ? { stackingCheck: stackCheck } : {}) };
      if (imp) out.improvement = { heuristic: imp.heuristic, before: imp.before, after: imp.after, restacked: imp.restacked, palletsMoved: imp.palletsMoved };
      if (reorder) out.reorder = reorder;
      console.log(JSON.stringify(out, null, 2));
    } else {
      const pct = (v) => `${(v * 100).toFixed(1)}%`;
      const comps = r.totals.compartments.map((c) => c.compartment);
      console.log(`${plan.name ?? basename(files[0])}: ${r.stops.length} stops, ${r.pallets.length} pallets in ${comps.length} compartment${comps.length > 1 ? 's' : ''} (${comps.join(', ')}), ${r.totals.cases} cases; loaded fill ${pct(r.totals.fill)}`);
      const w = Math.max(4, ...r.stops.map((s) => s.stop.length));
      const cols = [['unloaded', (s) => s.unloaded], ['rehandled', (s) => s.rehandled], ['spread', (s) => s.spread], ...(r.options.access ? [['pallet moves', (s) => s.palletMoves], ['touched', (s) => s.palletsTouched]] : []), ...(timing?.trips ? [['trips', (s) => s.trips]] : []), ...(timing ? [['time s', (s) => s.time.toFixed(0)]] : []), ['fill before → after', (s) => `${pct(s.fillBefore)} → ${pct(s.fillAfter)}`], ['running rehandled', (s) => s.running.rehandled]];
      console.log(`  ${'stop'.padEnd(w)}  ${cols.map(([h]) => h.padStart(Math.max(h.length, 9))).join('  ')}`);
      for (const s of r.stops) console.log(`  ${s.stop.padEnd(w)}  ${cols.map(([h, f]) => String(f(s)).padStart(Math.max(h.length, 9))).join('  ')}`);
      const t = r.totals;
      console.log(`  ${'total'.padEnd(w)}  ${[t.unloaded, t.rehandled, '', ...(r.options.access ? [t.palletMoves, ''] : []), ...(timing?.trips ? [r.stops.reduce((n, s) => n + s.trips, 0)] : []), ...(timing ? [t.time.toFixed(0)] : [])].map((v, i) => String(v).padStart(Math.max(cols[i][0].length, 9))).join('  ')}`.trimEnd());
      console.log(`Rehandles per 100 cases: ${((t.rehandled / t.cases) * 100).toFixed(1)}`);
      for (const c of t.compartments) console.log(`  ${c.compartment}: ${c.cases} cases, ${c.rehandled} rehandled`);
      const cons = r.conservation;
      if (cons.ok) console.log(`Conservation: all ${cons.planned} cases unloaded once, each at its own stop; nothing left on board ✓`);
      else console.log(`Conservation FAILED: ${cons.unloaded} unloads for ${cons.planned} cases; twice: ${cons.unloadedTwice.join(', ') || '-'}; never: ${cons.neverUnloaded.join(', ') || '-'}; wrong stop: ${cons.wrongStop.join(', ') || '-'} ✗`);
      if (check.ok) console.log('Independent check: every count found again ✓');
      else console.log(`Independent check FAILED ✗\n${check.mismatches.map((m) => `  ${m}`).join('\n')}`);
      if (r.stacking) {
        const st = r.stacking;
        const list = (fs, most) => {
          for (const f of fs.slice(0, most)) console.log(`    ${f.code}: ${f.message}`);
          if (fs.length > most) console.log(`    … and ${fs.length - most} more (--json lists them all)`);
        };
        const counted = Object.entries(st.counts).filter(([, n]) => n).map(([c, n]) => `${n} ${c}`).join(', ');
        console.log(`Stacking (${flags.rules}), loaded: ${st.ok ? 'no findings ✓' : `${st.findings.length} finding${st.findings.length === 1 ? '' : 's'} (${counted})`}`);
        list(st.findings, 20);
        for (const s of r.stops) {
          if (!s.stacking.appeared.length) continue;
          console.log(`  after ${s.stop}: ${s.stacking.appeared.length} new finding${s.stacking.appeared.length === 1 ? '' : 's'} (rehandled cases put back, hanging cases settled)`);
          list(s.stacking.appeared, 5);
        }
        if (stackCheck.ok) console.log('Stacking check: loads, support and findings found again ✓');
        else console.log(`Stacking check FAILED ✗\n${stackCheck.mismatches.map((m) => `  ${m}`).join('\n')}`);
      }
      if (r.balance) {
        const states = [r.balance, ...r.stops.map((s) => s.balance)];
        const v = vehicle ?? plan.vehicle;
        const groups = r.balance.axles.map((a) => a.group);
        const kg = (x) => x.toFixed(0);
        const m = (x) => (x === null ? '-' : x.toFixed(2));
        const cols = [['payload kg', (s) => kg(s.payload)], ['gross kg', (s) => kg(s.gross)], ...groups.map((g) => [`${g} kg`, (s) => kg(s.axles.find((a) => a.group === g).load)]), ['steer %', (s) => (s.axles[0].share * 100).toFixed(1)], ['centre m', (s) => m(s.centre)], ['lateral m', (s) => m(s.lateral)], ['findings', (s) => String(s.findings.length)]];
        const aw = Math.max(5, ...states.map((s) => s.at.length + 6));
        const label = (s) => (s.index < 0 ? 'depot' : `after ${s.at}`);
        console.log(`Weight and balance (${flags.vehicle ?? 'the plan\'s vehicle'}${v.name ? `: ${v.name}` : ''}), ${v.kind}:`);
        console.log(`  ${'at'.padEnd(aw)}  ${cols.map(([h]) => h.padStart(Math.max(h.length, 8))).join('  ')}`);
        for (const s of states) console.log(`  ${label(s).padEnd(aw)}  ${cols.map(([h, f]) => f(s).padStart(Math.max(h.length, 8))).join('  ')}`);
        const limits = r.balance.axles.filter((a) => a.limit !== undefined).map((a) => `${a.group} ${a.limit}`);
        if (limits.length || v.grossLimit !== undefined) console.log(`  limits (yours), kg: ${[...limits, ...(v.grossLimit !== undefined ? [`gross ${v.grossLimit}`] : [])].join(', ')}`);
        if (groups.includes('kingpin')) console.log('  the kingpin load is part of the steer and drive loads');
        const found = states.filter((s) => s.findings.length);
        if (!found.length) console.log('  no weight and balance findings ✓');
        for (const s of found) for (const f of s.findings) console.log(`  ${label(s)}: ${f.code}: ${f.message}`);
        const unweighed = plan.cases.filter((c) => c.weight === undefined).length;
        if (unweighed) console.log(`  ${unweighed} case${unweighed === 1 ? '' : 's'} without a weight counted as 0 kg`);
      }
      if (r.round) printRound(r.round, flags.round ?? "the plan's round", !!timing, reorder);
      if (imp) {
        console.log(`Improvement (a greedy heuristic, not an optimum): rehandles ${imp.before.rehandled} → ${imp.after.rehandled}, pallet moves (counted with ${flags.doors ? '--doors' : '--access'}) ${imp.before.palletMoves} → ${imp.after.palletMoves}`);
        console.log(`  restacked ${imp.restacked.length} pallet${imp.restacked.length === 1 ? '' : 's'}${imp.restacked.length ? ` (${imp.restacked.map((p) => p.pallet).join(', ')})` : ''}; moved ${imp.palletsMoved.length} pallet${imp.palletsMoved.length === 1 ? '' : 's'} in the trailer${imp.palletsMoved.length ? ` (${imp.palletsMoved.join(', ')})` : ''}`);
        if (flags.out) console.log(`${flags.out}: the improved plan`);
      }
      if (flags.csv) console.log(`Per stop and pallet → ${flags.csv}`);
    }
    // Not process.exit: that can cut off a long --json written to a pipe.
    if (!r.conservation.ok) process.exitCode = 1;
    break;
  }
  case 'compose': {
    if (files.length !== 1) usage(`give one site file${files.length ? `, not ${files.length}` : ''}`, 'compose <site.json> [-o scenario.json] [--json]');
    const site = read(files[0]);
    const dir = dirname(files[0]);
    const used = [];
    // Fragment files are read beside the site file (a path from there, or an absolute one).
    const load = (ref) => {
      const at = resolve(dir, ref);
      if (!existsSync(at)) throw new Error(`no such file ${at}`);
      used.push(at);
      return read(at);
    };
    noClobber([['the site', files[0]]], [['-o', flags.out]]);
    let scenario;
    try {
      scenario = composeScenario(site, { load });
    } catch (e) {
      if (e instanceof ComposeError) fail(`${files[0]}:\n${e.issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
      throw e;
    }
    for (const f of used) if (flags.out && sameFile(f, flags.out)) fail(`${flags.out}: the output is the fragment file ${f}; write it to another file`);
    const text = `${JSON.stringify(scenario, null, 2)}\n`;
    if (flags.out) {
      writeFileSync(flags.out, text);
      if (flags.json) console.log(JSON.stringify({ out: flags.out, nodes: scenario.nodes.length, fragments: used.length }));
      else console.error(`${basename(files[0])}: ${scenario.nodes.length} nodes → ${flags.out}`);
    } else process.stdout.write(text);
    break;
  }
  case 'merge': {
    const syntax = 'merge <base.json> <ours.json> <theirs.json> [-o merged.json] [--prefer ours|theirs] [--json]';
    if (files.length !== 3) usage(`give three scenario files, the common ancestor, ours and theirs${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (flags.prefer !== undefined && flags.prefer !== 'ours' && flags.prefer !== 'theirs') fail(`--prefer must be "ours" or "theirs", not "${flags.prefer}"`);
    noClobber([['base', files[0]], ['ours', files[1]], ['theirs', files[2]]], [['-o', flags.out]]);
    const r = mergeScenarios(read(files[0]), read(files[1]), read(files[2]), { prefer: flags.prefer });
    if (r.merged && flags.out) writeFileSync(flags.out, `${JSON.stringify(r.merged, null, 2)}\n`);
    if (flags.json) console.log(JSON.stringify(r, null, 2));
    else {
      const show = (v) => (v === undefined ? '(removed)' : JSON.stringify(v));
      for (const c of r.conflicts) console.error(`${MARK.fail} ${c.path}: ${c.kind}; ours ${show(c.ours)}, theirs ${show(c.theirs)}, base ${show(c.base)}${c.resolved ? ` (took ${c.resolved})` : ''}`);
      for (const i of r.issues) console.error(`${MARK.warn} merged ${i.path}: ${i.message}`);
      if (!r.merged) console.error(`${r.conflicts.length} conflict${r.conflicts.length === 1 ? '' : 's'}: nothing written (--prefer ours or theirs takes one side for each)`);
      else if (!flags.out) process.stdout.write(`${JSON.stringify(r.merged, null, 2)}\n`);
      else console.error(`${r.clean ? 'Merged cleanly' : `Merged, ${r.conflicts.length} conflict${r.conflicts.length === 1 ? '' : 's'} settled by --prefer ${flags.prefer}`} → ${flags.out}${r.issues.length ? `; the merged scenario has ${r.issues.length} problem${r.issues.length === 1 ? '' : 's'}` : ''}`);
    }
    if (!r.merged || r.issues.length) exitAfterOutput(1);
    break;
  }
  case 'stock-scan': {
    const syntax = 'stock-scan <scenario.json> --scan scan.csv --map scan-map.json [--operations ops.json] [--book book.csv] [--now s|HH:MM[:SS]] [--json]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.scan) usage('give the scan export with --scan', syntax);
    noClobber([['the scenario', files[0]], ['--operations', flags.operations], ['--scan', flags.scan], ['--map', flags.map], ['--book', flags.book]], [['-o', flags.out]]);
    const { stockScan } = await import('./stock-scan.mjs');
    stockScan({ flags, files, read, fail, num, exit: exitAfterOutput });
    break;
  }
  case 'import-ifc': {
    const syntax = 'import-ifc <building.ifc> -o <layout.json> [--backdrop backdrop.glb]';
    if (files.length !== 1) usage(`give one IFC file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.out) usage('give -o <layout.json> for the layout', syntax);
    if (!/\.ifc$/i.test(files[0])) usage(`${files[0]} is not an .ifc file${/\.ifczip$/i.test(files[0]) ? ' (unzip the .ifczip first)' : /\.ifcxml$/i.test(files[0]) ? ' (IFC-XML is not read: export IFC, the .ifc text form)' : ''}`, syntax);
    if (flags.backdrop !== undefined && !/\.glb$/i.test(flags.backdrop)) fail(`--backdrop writes a binary glTF: give a .glb file, not ${flags.backdrop}`);
    noClobber([['the IFC file', files[0]]], [['-o', flags.out], ['--backdrop', flags.backdrop]]);
    const { importIfcCommand } = await import('./import-ifc.mjs');
    await importIfcCommand({ file: files[0], flags, fail, num });
    break;
  }
  case 'import-usd': {
    const syntax = 'import-usd <layout.usda|layout.usdz> -o <layout.json> [--scenario scenario.json] [--backdrop backdrop.glb]';
    if (files.length !== 1) usage(`give one USD file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.out) usage('give -o <layout.json> for the layout', syntax);
    if (!/\.usd[az]?$/i.test(files[0]) && !/\.usdc$/i.test(files[0])) usage(`${files[0]} is not a .usda, .usdz or .usd file`, syntax);
    if (flags.backdrop !== undefined && !/\.glb$/i.test(flags.backdrop)) fail(`--backdrop writes a binary glTF: give a .glb file, not ${flags.backdrop}`);
    if (flags.scenario !== undefined && !/\.json$/i.test(flags.scenario)) fail(`--scenario writes a scenario: give a .json file, not ${flags.scenario}`);
    noClobber([['the USD file', files[0]]], [['-o', flags.out], ['--backdrop', flags.backdrop], ['--scenario', flags.scenario]]);
    const { importUsdCommand } = await import('./import-usd.mjs');
    importUsdCommand({ file: files[0], flags, fail, num });
    break;
  }
  case 'live-bridge': {
    const syntax = 'live-bridge --map bridge.json [--scenario s.json [--controller-map tags.json] [--mode shadow|mirror]] [--duration s] [-o messages.jsonl]';
    if (files.length) usage(`takes no file arguments (got ${files.join(' ')}); give the bridge map with --map`, syntax);
    if (!flags.map) usage('give the bridge map with --map', syntax);
    noClobber(
      [['--map', flags.map], ['--scenario', flags.scenario], ['--controller-map', flags['controller-map']], ['--replay', flags.replay]],
      [['-o', flags.out]],
    );
    const { liveBridge } = await import('./live-bridge.mjs');
    await liveBridge({ flags, read, fail, num });
    break;
  }
  case 'bundle': {
    const { bundleCommand } = await import('./bundle-cli.mjs');
    await bundleCommand({ files, flags, read, fail, usage, noClobber });
    break;
  }
  case 'studio': {
    const { studioCommand } = await import('./studio.mjs');
    await studioCommand({ files, flags, fail });
    break;
  }
  case 'batch': {
    const { batchCommand } = await import('./batch.mjs');
    await batchCommand({ files, flags, fail });
    break;
  }
  case 'emulate': {
    const syntax = 'emulate <scenario.json> --map map.json [--controller-map tags.json] [--modbus [host:]port] [--mqtt ws://broker] [--lockstep] [--test cases.json [--junit out.xml]]';
    if (files.length !== 1) usage(files.length ? `takes one scenario file (got ${files.join(' ')})` : 'give the scenario file', syntax);
    if (!flags.map) usage('give the map (a bridge map with an "emulate" section) with --map', syntax);
    noClobber(
      [['the scenario', files[0]], ['--map', flags.map], ['--controller-map', flags['controller-map']], ['--test', flags.test]],
      [['--junit', flags.junit]],
    );
    const { emulate } = await import('./emulate.mjs');
    await emulate({ file: files[0], flags, read, fail, num });
    break;
  }
  case 'fleet-control': {
    const syntax = 'fleet-control <scenario.json> --broker ws://host:port|memory --vehicles allow.json [--live --i-understand-this-moves-real-vehicles]';
    if (files.length !== 1) usage(files.length ? `takes one scenario file (got ${files.join(' ')})` : 'give the scenario file', syntax);
    noClobber([['scenario', files[0]], ['--vehicles', flags.vehicles]], [['-o', flags.out]]);
    const { fleetControl } = await import('./fleet-control.mjs');
    await fleetControl({ flags, scenarioFile: files[0], read, fail, num });
    break;
  }
  case 'opcua-browse': {
    const syntax = 'opcua-browse opc.tcp://host:4840 [--root nodeId] [--depth n] [--json]';
    if (files.length !== 1) usage(files.length ? `takes one endpoint (got ${files.join(' ')})` : 'give the server\'s endpoint', syntax);
    const { opcuaBrowseCmd } = await import('./opcua-cli.mjs');
    await opcuaBrowseCmd({ endpoint: files[0], flags, fail });
    break;
  }
  case 'usd': {
    const syntax = 'usd <scenario.json> --animate -o <film.usdz|film.usda> [--start s] [--end s] [--fps 30] [--include layout,loads,equipment] [--state-colors] [--precision 6|full] [--max-mb 256] [--estimate] [--embed-scenario]';
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    // The still layout is exportUSDZ(view.scene) in a page (it needs the drawn scene); here it is the animated stage.
    if (!flags.animate) usage('give --animate: from the command line the export is the animated stage (for a still snapshot of a page, use exportUSDZ(view.scene))', syntax);
    if (flags.estimate && flags.out) fail('--estimate writes nothing; leave out -o, or leave out --estimate');
    if (!flags.estimate && !flags.out) usage('give the file to write with -o (.usdz or .usda)', syntax);
    if (flags.out && !/\.usd[az]$/i.test(flags.out)) fail(`-o must name a .usdz or .usda file, not "${flags.out}"`);
    noClobber([['the scenario', files[0]]], [['-o', flags.out]]);
    const spec = read(files[0]);
    const issues = issuesOf(spec);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    const seconds = (k) => {
      if (flags[k] === undefined) return undefined;
      if (!DECIMAL.test(flags[k])) fail(`--${k} must be a time in seconds (a decimal number), not "${flags[k]}"`);
      const v = Number(flags[k]);
      if (!Number.isFinite(v) || v > SCENARIO_LIMITS.maxDuration) fail(`--${k} must be at most ${SCENARIO_LIMITS.maxDuration} s (30 days), not ${flags[k]}`);
      return v;
    };
    const start = seconds('start');
    const end = seconds('end');
    if (end !== undefined && end <= (start ?? 0)) fail(`--end (${end} s) must be after --start (${start ?? 0} s)`);
    let fps;
    if (flags.fps !== undefined) {
      fps = Number(flags.fps);
      if (!DECIMAL.test(flags.fps) || !(fps >= 1 && fps <= 240)) fail(`--fps must be a number from 1 to 240, not "${flags.fps}"`);
    }
    let include;
    if (flags.include !== undefined) {
      include = flags.include.split(',').map((x) => x.trim()).filter(Boolean);
      const bad = include.filter((x) => !['layout', 'loads', 'equipment'].includes(x));
      if (!include.length || bad.length) fail(`--include must be a comma-separated list of layout, loads and equipment, not "${flags.include}"`);
    }
    let precision;
    if (flags.precision !== undefined) {
      precision = flags.precision === 'full' ? 'full' : Number(flags.precision);
      if (precision !== 'full' && !(/^\d+$/.test(flags.precision) && precision <= 12)) fail(`--precision must be a whole number of decimal places from 0 to 12, or full, not "${flags.precision}"`);
    }
    let maxBytes;
    if (flags['max-mb'] !== undefined) {
      const v = Number(flags['max-mb']);
      if (!DECIMAL.test(flags['max-mb']) || !(v > 0)) fail(`--max-mb must be a number of MiB > 0, not "${flags['max-mb']}"`);
      maxBytes = v * 1024 * 1024;
    }
    const opts = { start, end, fps, include, precision, maxBytes, seed: num('seed'), states: !!flags['state-colors'], scenario: flags['embed-scenario'] ? true : undefined };
    for (const k of Object.keys(opts)) if (opts[k] === undefined) delete opts[k];
    // Loaded here: it needs three.js, which the other commands don't (without it, an install hint).
    const { importNeedingThree } = await import('./need-three.mjs');
    const usd = await importNeedingThree('openflow3d usd', () => import('../dist/usd/index.js'), fail);
    const mib = (b) => `${(b / 1024 / 1024).toFixed(1)} MiB`;
    if (flags.estimate) {
      const e = usd.estimateAnimatedUSD(spec, opts);
      console.log(`${spec.name ?? basename(files[0])}: about ${mib(e.bytes)} for ${e.frames} frames (${e.loads} loads, ${e.moving} moving parts, ${e.still} still parts)`);
      if (e.overLimit) {
        console.error(`${MARK.fail} over the limit of ${mib(e.maxBytes)}: the export would be refused (raise --max-mb, or lower --fps, shorten --start..--end, or use --include)`);
        process.exitCode = 1;
      }
      break;
    }
    const r = usd.exportAnimatedUSD(spec, opts);
    const bytes = /\.usdz$/i.test(flags.out) ? usd.packUSDZ([['scene.usda', r.usda]]) : r.usda;
    writeFileSync(flags.out, bytes);
    console.log(`${flags.out}: ${r.frames} frames at ${r.fps} fps (${Number(r.start.toFixed(6))} to ${Number(r.end.toFixed(6))} s), ${r.loads} loads, ${r.moving} moving parts, ${r.still} still parts, ${mib(typeof bytes === 'string' ? r.bytes : bytes.length)}`);
    break;
  }
  case 'schema':
    if (files.length) fail(`schema takes no arguments (got ${files.join(' ')}); it prints the scenario JSON Schema`);
    console.log(JSON.stringify(describeScenarioSchema(scenarioJsonSchema), null, 2));
    break;
  default:
    // Unknown commands are refused before the switch; this is `help`.
    console.log(HELP);
}
}

// A library error is a message, not a stack trace (unless --debug).
main().catch((e) => {
  if (flags.debug) console.error(e);
  // Without the library function's name ("compareScenarios: …"): the command is named already.
  // Nor the command's own name ("handover: …").
  else console.error(`openflow3d ${cmd}: ${(e instanceof Error ? e.message : String(e)).replace(/^[a-z]+[A-Z]\w*: /, '').replace(new RegExp(`^${cmd}: `), '')}`);
  process.exit(1);
});
