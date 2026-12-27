// Viewer for an OpenWOP `kind:"frontend-plugin"` pack (surface "artifact-viewer"):
// runs in the host's sandboxed iframe, reads the artifact over ui-plugin/1
// postMessage RPC (`artifact.read`), and shows it. The artifact payload is a
// twin artifact (type community.openflow3d.canvas.twin3d, or the legacy
// canvas.twin3d): { scenario, title?, view?, models?, files? }, checked by
// validateTwinArtifact (openflow3d/twin; schema/twin-artifact-v1.json).
import { validateTwinArtifact } from '../twin/validate.js';
import { loadModels } from '../three/models.js';
import { extraRefusal } from './extra-refusal.js';
import { mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';

const PROTO = 'ui-plugin/1';
let nextId = 1;
const pending = new Map<number, (msg: { ok: boolean; result?: { payload?: unknown }; error?: { code: string; message?: string } }) => void>();

function callHost(method: string, params: unknown) {
  return new Promise<Parameters<NonNullable<ReturnType<typeof pending.get>>>[0]>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    parent.postMessage({ openwop: PROTO, id, type: 'request', method, params }, '*');
  });
}

function fail(message: string): void {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:absolute;inset:auto 16px 16px 16px;padding:12px 14px;border-radius:8px;background:#b4232318;color:#b42323;font:13px system-ui';
  box.textContent = message;
  document.body.append(box);
}

let mounted = false;
window.addEventListener('message', async (ev) => {
  const msg = ev.data as { openwop?: string; type?: string; event?: string; id?: number; data?: { artifactId?: string } };
  if (ev.source !== parent || !msg || msg.openwop !== PROTO) return;
  if (msg.type === 'response' && typeof msg.id === 'number') {
    pending.get(msg.id)?.(msg as never);
    pending.delete(msg.id);
    return;
  }
  if (msg.type === 'event' && msg.event === 'host.init' && !mounted) {
    // Set before the read: a host.init repeated while it is pending mounted the scene twice.
    mounted = true;
    const res = await callHost('artifact.read', { artifactId: msg.data?.artifactId ?? '' });
    if (!res.ok) {
      mounted = false; // a later host.init may try the read again
      return fail(`Could not read the artifact (${res.error?.code ?? 'error'}).`);
    }
    const payload = res.result?.payload as Partial<SceneData> | undefined;
    if (!payload || typeof payload !== 'object' || !payload.scenario) return fail('This artifact has no scenario to show.');
    const extra = extraRefusal(payload.scenario);
    if (extra) return fail(extra);
    const issues = validateTwinArtifact(payload, { hostedViewer: true });
    if (issues.length) return fail(`The artifact is not valid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    try {
      mountScene({ title: payload.title ?? payload.scenario.name ?? 'Simulation', scenario: payload.scenario, models: payload.models, files: payload.files, meshopt: payload.meshopt, view: payload.view }, { loadModels });
    } catch (e) {
      // The payload passed validateTwinArtifact; what it cannot see (no WebGL, say) throws here: say so in the frame.
      fail(`The scenario could not be shown: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
});
parent.postMessage({ openwop: PROTO, type: 'event', event: 'plugin.ready' }, '*');
