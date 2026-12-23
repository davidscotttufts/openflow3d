// What a hosted viewer (view.js, mcp-app.js, openwop-viewer.js) says of a
// scenario with openflow3d/equipment-extra nodes: they don't fit in its budget,
// so it refuses clearly and points to a page that draws them.
import { extraTypesIn } from '../scenario/kinds.js';

/** Why this viewer can't show `scenario`, or null when it can. */
export function extraRefusal(scenario: unknown): string | null {
  const t = extraTypesIn(scenario);
  return t.length
    ? `This scenario has ${t.join(', ')} nodes (openflow3d/equipment-extra, experimental), which this viewer doesn't draw. Make a page of it with \`openflow3d build\` or the MCP tool build_scene_page: such a page runs scene-extra.js, which does (https://github.com/davidscotttufts/openflow3d/blob/main/docs/equipment-extra.md).`
    : null;
}
