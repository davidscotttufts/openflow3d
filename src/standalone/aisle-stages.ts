// The storage aisle's stages 2 to 5 for the no-bundler scripts: front lanes at several heights, shuttles that serve
// several levels (climbing, several per band, a lift for shuttles only) and racks more than two deep, and lifts that
// share traffic (a scenario's `liftGroups`). Each module registers itself on import (as the Node entry,
// src/scenario/index.ts, does); the worker scripts and the page runtime (mount.ts) import this file, and openflow3d.js
// has them through the scenario index.
import '../core/equipment/storage-front.js';
import '../core/equipment/storage-bands.js';
import '../core/equipment/storage-deep.js';
import '../core/lift-groups.js';
