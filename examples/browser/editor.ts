// The layout editor (openflow3d/editor, experimental) on one offline page:
// place equipment from the palette, draw and join tracks, set properties,
// export the scenario JSON, and Run it in the same place. `npm run demo`
// builds it into site/editor.html.
import { emptyLayout } from '../../src/editor/index.js';
import { type LayoutEditor, mountLayoutEditor } from '../../src/editor/three.js';
import { distributionCentreSpec } from '../scenarios/distribution-centre.js';
import { goodsToPersonSpec } from '../scenarios/goods-to-person.js';

const starts: Record<string, () => unknown> = { line: () => emptyLayout('A small line'), gtp: () => goodsToPersonSpec(), dc: () => distributionCentreSpec() };
const box = document.getElementById('editor')!;
const pick = document.getElementById('start') as HTMLSelectElement;
let editor: LayoutEditor | null = null;
const open = () => {
  editor?.dispose();
  editor = mountLayoutEditor(box, { scenario: starts[pick.value]!(), grid: 0.5 });
  (window as unknown as { editor: LayoutEditor }).editor = editor;
};
pick.addEventListener('change', open);
open();
