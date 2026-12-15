// For test/conservation.test.ts: `node --import <this> bin/openflow3d.mjs run ...` loads the built
// conservation module with one load too many counted as created, to show the CLI reports a lost load.
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
