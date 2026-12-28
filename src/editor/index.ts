// openflow3d/editor (experimental): a layout editor's model, as plain
// TypeScript with no DOM and no three.js, so it runs and is tested in Node.
// The browser editor is in openflow3d/editor/three (mountLayoutEditor) and
// openflow3d/editor/react (<LayoutEditor>). docs/editor.md
// Registers the storage aisle's modules and lift groups on import, so a page that uses only this entry reads every
// scenario the engine does (front lanes, shuttle bands, deep racks, liftGroups).
import '../scenario/index.js';
export * from './exports.js';
