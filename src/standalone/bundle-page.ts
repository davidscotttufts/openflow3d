// Runtime of pages built from a bundle (`openflow3d build --bundle`): the lock
// screen. Once the viewer's key opens the bundle, it starts the scene runtime
// the page carries. No network. See bundle-unlock.ts and docs/bundles.md.
import { unlockPage } from './bundle-unlock.js';

void unlockPage();
