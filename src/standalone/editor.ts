// openflow3d-editor.js: the layout editor (openflow3d/editor) for pages
// without a bundler. Load it after openflow3d.js, on demand: it uses that
// script's library and three.js (scripts/standalone-tools.mjs, EDITOR_SHARE)
// and holds only the editor, so openflow3d.js does not grow. Gives the global
// `OpenFlow3DEditor`: `OpenFlow3DEditor.mountLayoutEditor(element, { scenario })`.
export * from '../editor/exports.js';
import { registerPaletteKind, type ExtraPaletteKind } from '../editor/palette.js';
export { mountLayoutEditor, type LayoutEditor, type LayoutEditorOptions, type EditorView } from '../editor/three.js';

if (!(globalThis as { OpenFlow3D?: unknown }).OpenFlow3D) throw new Error('openflow3d-editor.js needs openflow3d.js: load <script src="openflow3d.js"> first');
// openflow3d-equipment-extra.js loaded first: its palette items join the palette (loaded after, it adds them itself).
const extra = (globalThis as { OpenFlow3DExtra?: { EXTRA_PALETTE_KINDS?: readonly ExtraPaletteKind[] } }).OpenFlow3DExtra?.EXTRA_PALETTE_KINDS;
if (extra) registerPaletteKind(...extra);
