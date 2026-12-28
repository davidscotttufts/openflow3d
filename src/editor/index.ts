// openflow3d/editor (experimental): a layout editor's model, as plain
// TypeScript with no DOM and no three.js, so it runs and is tested in Node.
// The browser editor is in openflow3d/editor/three (mountLayoutEditor) and
// openflow3d/editor/react (<LayoutEditor>). docs/editor.md
// Registers the storage aisle's modules and lift groups on import, so a page that uses only this entry reads every
// scenario the engine does (front lanes, shuttle bands, deep racks, liftGroups).
import '../scenario/index.js';
export { LayoutModel, TrackDraft, emptyLayout, type LayoutModelOptions, type HistoryEntry, type EditorIssue, type EditorIssueCode, type Connection, type Junction, type Port, type SnapResult, type Hit, type ItemShape } from './model.js';
export { applyEdit, type Edit } from './edits.js';
export { PALETTE_KINDS, template, freshId, usedIds, registerPaletteKind, paletteKinds, extraPaletteKind, type PaletteKind, type ExtraPaletteKind } from './palette.js';
export { fieldsFor, fieldText, parseField, refOptions, type FieldSpec, type FieldKind } from './fields.js';
export { arcThrough, tracePath, footprint, type XZ, type Footprint } from './geometry.js';
export { Viewport } from './viewport.js';
export { defaultEditorStrings, editorStrings, type EditorStrings } from './strings.js';
