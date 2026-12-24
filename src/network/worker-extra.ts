// openflow3d/network/worker-extra (experimental): the capacity-curve worker
// script with openflow3d/equipment-extra's node types registered (stacker
// cranes, cube-grid storage, tugger trains). Use it in place of
// openflow3d/network/worker when a scenario has those nodes; the command line's
// `capacity --workers` and `plan-capacity --workers` always do.
import '../equipment-extra/index.js';
import './worker.js';
