import type { XRMenuAction } from './logic.js';

/**
 * Text shown or announced in VR and AR, so it can be translated: pass the
 * ones you change as `strings` to `enterXR`; the rest stay English. Kept apart
 * from FlowView's `Strings` so none of it is in the main page script.
 */
export interface XRStrings {
  /** Menu button labels. */
  menu: Record<XRMenuAction, string>;
  /** Menu title. */
  title: string;
  /** The menu's status line: "Playing · 5× · 00:12:30". */
  status: (playing: boolean, speed: number, clock: string) => string;
  /** Hint under the inspector panel. */
  hint: string;
  /** Announced (screen readers) and thrown when there is no WebXR. */
  noXR: string;
  /** The browser has WebXR but not this kind of session. */
  noMode: (mode: 'vr' | 'ar') => string;
  /** The page is not a secure context (https or localhost), where WebXR is off. */
  insecure: string;
  /** The view draws with WebGPU. */
  webgpu: string;
  /** Announced on entering and leaving. */
  entered: (mode: 'vr' | 'ar') => string;
  left: string;
}

/** The English text. */
export const defaultXRStrings: XRStrings = {
  menu: {
    play: 'Play',
    pause: 'Pause',
    slower: 'Slower',
    faster: 'Faster',
    turnLeft: 'Turn left',
    turnRight: 'Turn right',
    lifeSize: 'Life size',
    tabletop: 'Tabletop',
    ride: 'Ride along',
    stopRide: 'Stop riding',
    exit: 'Exit',
  },
  title: 'openflow3d',
  status: (playing, speed, clock) => `${playing ? 'Playing' : 'Paused'} · ${speed}× · ${clock}`,
  hint: 'Trigger: select or teleport · Grip: menu',
  noXR: 'This browser has no WebXR (navigator.xr is missing): open the page in a VR or AR capable browser, over https or on localhost',
  noMode: (mode) => `This browser or device can't start an immersive ${mode === 'vr' ? 'VR' : 'AR'} session`,
  insecure: 'WebXR needs a secure page: open it over https or on localhost',
  webgpu: "This view draws with three's WebGPU renderer, and WebXR in three.js needs the WebGL renderer: make the view with new FlowView(...) or createFlowView({ backend: 'webgl' })",
  entered: (mode) => (mode === 'vr' ? 'Entered VR' : 'Entered AR'),
  left: 'Left VR',
};

/** The default strings with `given` over them, checked. */
export function resolveXRStrings(given: Partial<XRStrings> | undefined, who = 'enterXR'): XRStrings {
  if (given === undefined || given === null) return defaultXRStrings;
  if (typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`${who}: strings must be an object of texts, got ${typeof given}`);
  const out: Record<string, unknown> = { ...defaultXRStrings };
  for (const [k, v] of Object.entries(given)) {
    if (v === undefined) continue;
    if (!Object.hasOwn(defaultXRStrings, k)) throw new RangeError(`${who}: strings.${k} is not a text this module shows (texts: ${Object.keys(defaultXRStrings).join(', ')})`);
    const want = typeof (defaultXRStrings as unknown as Record<string, unknown>)[k];
    if (typeof v !== want) throw new TypeError(`${who}: strings.${k} must be a ${want}, got ${typeof v}`);
    if (k === 'menu') {
      const menu: Record<string, unknown> = { ...defaultXRStrings.menu };
      for (const [a, label] of Object.entries(v as object)) {
        if (!Object.hasOwn(defaultXRStrings.menu, a)) throw new RangeError(`${who}: strings.menu.${a} is not a menu button (buttons: ${Object.keys(defaultXRStrings.menu).join(', ')})`);
        if (typeof label !== 'string') throw new TypeError(`${who}: strings.menu.${a} must be a string, got ${typeof label}`);
        menu[a] = label;
      }
      out.menu = menu;
    } else out[k] = v;
  }
  return out as unknown as XRStrings;
}
