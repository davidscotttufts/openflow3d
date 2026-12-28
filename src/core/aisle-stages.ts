// The aisle's front lanes, shuttle bands and deep racks, and lift groups: they register on import. A package entry
// that can check, build or record a scenario imports this (or src/scenario/index.ts, which imports them too), and
// package.json lists it and those entries in "sideEffects", so a bundler keeps them however the entry is imported,
// with `import *` or one name (test/bundle-entries.test.ts).
import './equipment/storage-front.js';
import './equipment/storage-bands.js';
import './equipment/storage-deep.js';
import './lift-groups.js';
