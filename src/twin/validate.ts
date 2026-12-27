// Checks a twin artifact's payload (`{ scenario, title?, view?, models?,
// files?, meshopt?, type? }`) the way openwop-viewer.js reads it, with a path
// to each problem. The scenario is checked by validateScenario, so node kinds
// are those registered in this process: openflow3d/twin registers
// openflow3d/equipment-extra's; this file registers nothing (the viewer
// imports it directly, as it refuses those kinds itself). No three.js.
import { validateScenario } from '../scenario/validate.js';
import { EXTRA_NODE_TYPES } from '../scenario/kinds.js';
import { checkModelOptions } from '../assets/spec.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { BASE64_PATTERN, TWIN_ARTIFACT_TYPES, isTwinArtifactType, type TwinArtifactType } from './types.js';

/** A problem in a twin artifact: the path to the value (`scenario.nodes[2].speed`, `view.heat`) and what is wrong. */
export interface TwinArtifactIssue {
  path: string;
  message: string;
}

/** A model slot of a twin artifact: the model's settings, with `src` (and each `lod` src) naming an entry of `files`. */
export interface TwinArtifactModel {
  src: string;
  lod?: { distance: number; src: string | null }[];
  [setting: string]: unknown;
}

/** The payload of a twin artifact (experimental): what openwop-viewer.js shows. */
export interface TwinArtifact {
  /** The scenario (openflow3d scenario JSON, version 1). */
  scenario: ScenarioSpec;
  /** A title for the view. Default: the scenario's name. */
  title?: string;
  /** View settings at start. */
  view?: {
    lighting?: 'daylight' | 'studio' | 'warehouse' | 'flat';
    heat?: 'congestion' | 'utilisation' | null;
    speed?: number;
    autoplay?: boolean;
    view?: 'orbit' | 'plan' | 'ride' | 'walk';
    dark?: boolean;
    bottlenecks?: boolean;
  };
  /** Model slots; each `src` names an entry of `files`. */
  models?: Record<string, TwinArtifactModel>;
  /** Embedded files, base64, by name. */
  files?: Record<string, string>;
  /** Decode meshopt-compressed models (needs WebAssembly). */
  meshopt?: boolean;
  /** The artifact's type id, when the payload carries it: one of `TWIN_ARTIFACT_TYPES`. */
  type?: TwinArtifactType;
}

/** Options of `validateTwinArtifact`. */
export interface ValidateTwinArtifactOptions {
  /** The type id the host gave the artifact, checked against `TWIN_ARTIFACT_TYPES` (reported at path `type`). */
  type?: unknown;
  /**
   * Check for the hosted viewer (openwop-viewer.js) itself: nodes of
   * openflow3d/equipment-extra (stacker, cubegrid, tugger), which it does not
   * draw, are errors at `scenario.nodes[i].type`. Default false: they pass,
   * as a page made with `openflow3d build` (scene-extra.js) draws them.
   */
  hostedViewer?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** FlowView's lighting presets (LIGHTING_PRESETS of openflow3d/three, which imports three.js; a test keeps them the same). */
const LIGHTING_PRESETS = ['daylight', 'studio', 'warehouse', 'flat'] as const;
const VIEW_KEYS = ['lighting', 'heat', 'speed', 'autoplay', 'view', 'dark', 'bottlenecks'];
const CAMERA_VIEWS = ['orbit', 'plan', 'ride', 'walk'];
const HEAT = ['congestion', 'utilisation'];
const BASE64 = new RegExp(BASE64_PATTERN);
const typesText = TWIN_ARTIFACT_TYPES.map((t) => `"${t}"`).join(' or ');

/**
 * Check a twin artifact's payload (experimental). Returns every problem, each
 * with a path: `scenario...` for the scenario (validateScenario's paths under
 * `scenario`), `view.heat`, `models.load.src`, `files["a.glb"]`, `type`.
 * With `{ hostedViewer: true }`, empty when openwop-viewer.js can show it.
 * Without it, nodes of openflow3d/equipment-extra pass (a page made with
 * `openflow3d build` draws them) though the hosted viewer refuses them. Other
 * top-level fields are allowed and ignored (a host may add its own). A node
 * type that is neither a core type nor registered in this process
 * (`registerNodeKind`) is an error at `scenario.nodes[i].type`: no node is
 * ever skipped.
 */
export function validateTwinArtifact(payload: unknown, opts: ValidateTwinArtifactOptions = {}): TwinArtifactIssue[] {
  const issues: TwinArtifactIssue[] = [];
  const err = (path: string, message: string) => issues.push({ path, message });
  if (opts.type !== undefined && !isTwinArtifactType(opts.type)) err('type', `the artifact type must be ${typesText}, not ${JSON.stringify(opts.type)}`);
  if (!isObj(payload)) {
    err('$', 'a twin artifact must be a JSON object: { scenario, title?, view?, models?, files? }');
    return issues;
  }
  const p = payload;
  if (p.type !== undefined && !isTwinArtifactType(p.type)) err('type', `must be ${typesText}, not ${JSON.stringify(p.type)}`);
  if (p.scenario === undefined) err('scenario', 'missing: a twin artifact needs a scenario');
  else {
    for (const i of validateScenario(p.scenario)) err(i.path === '$' || i.path === '' ? 'scenario' : `scenario.${i.path.startsWith('$.') ? i.path.slice(2) : i.path}`, i.message);
    const nodes = (p.scenario as { nodes?: unknown } | null)?.nodes;
    if (opts.hostedViewer && Array.isArray(nodes))
      nodes.forEach((n, i) => {
        const t = (n as { type?: unknown } | null)?.type;
        if (typeof t === 'string' && EXTRA_NODE_TYPES.includes(t)) err(`scenario.nodes[${i}].type`, `openwop-viewer.js does not draw "${t}" nodes (openflow3d/equipment-extra): make a page with \`openflow3d build\`, whose scene-extra.js does`);
      });
  }
  if (p.title !== undefined && typeof p.title !== 'string') err('title', 'must be a string');
  if (p.meshopt !== undefined && typeof p.meshopt !== 'boolean') err('meshopt', 'must be true or false');
  if (p.view !== undefined) {
    const v = p.view;
    if (!isObj(v)) err('view', `must be an object: { ${VIEW_KEYS.join('?, ')}? }`);
    else {
      for (const k of Object.keys(v)) if (!VIEW_KEYS.includes(k)) err(`view.${k}`, `unknown field (expected ${VIEW_KEYS.join(', ')})`);
      if (v.lighting !== undefined && !(LIGHTING_PRESETS as readonly unknown[]).includes(v.lighting)) err('view.lighting', `must be one of ${LIGHTING_PRESETS.join(', ')}`);
      if (v.heat !== undefined && v.heat !== null && !HEAT.includes(v.heat as string)) err('view.heat', `must be ${HEAT.join(' or ')}, or null`);
      if (v.speed !== undefined && !(typeof v.speed === 'number' && Number.isFinite(v.speed) && v.speed > 0)) err('view.speed', 'must be a number > 0 (times real time)');
      if (v.view !== undefined && !CAMERA_VIEWS.includes(v.view as string)) err('view.view', `must be one of ${CAMERA_VIEWS.join(', ')}`);
      for (const k of ['autoplay', 'dark', 'bottlenecks']) if (v[k] !== undefined && typeof v[k] !== 'boolean') err(`view.${k}`, 'must be true or false');
    }
  }
  const files = isObj(p.files) ? p.files : undefined;
  if (p.files !== undefined) {
    if (!files) err('files', 'must be an object of base64 strings by file name');
    else for (const [name, b64] of Object.entries(files)) if (typeof b64 !== 'string' || !b64 || !BASE64.test(b64)) err(`files[${JSON.stringify(name)}]`, 'must be the file as a base64 string: not empty, of A-Z a-z 0-9 + / in groups of four, with at most two = at the end');
  }
  if (p.models !== undefined) {
    if (!isObj(p.models)) err('models', 'must be an object of model slots: { "<slot>": { src, ... } }');
    else
      for (const [slot, m] of Object.entries(p.models)) {
        const at = `models.${slot}`;
        const named = (src: unknown, path: string) => {
          if (typeof src !== 'string' || !src) err(path, 'must name an entry of files');
          else if (!files || !Object.hasOwn(files, src)) err(path, `names "${src}", which is not in files`);
        };
        if (!isObj(m)) {
          err(at, 'must be an object: { src, ... }');
          continue;
        }
        named(m.src, `${at}.src`);
        if (m.lod !== undefined) {
          if (!Array.isArray(m.lod)) err(`${at}.lod`, 'must be a list of { distance, src }');
          else
            m.lod.forEach((l, i) => {
              if (!isObj(l)) return err(`${at}.lod[${i}]`, 'must be { distance, src }');
              for (const k of Object.keys(l)) if (k !== 'distance' && k !== 'src') err(`${at}.lod[${i}].${k}`, 'unknown field (expected distance, src)');
              if (!(typeof l.distance === 'number' && Number.isFinite(l.distance) && l.distance >= 0)) err(`${at}.lod[${i}].distance`, 'must be a number of metres, 0 or more');
              if (l.src !== null) named(l.src, `${at}.lod[${i}].src`);
            });
        }
        // The rest of the settings, as the viewer's loadModels checks them (src and lod are checked above, against files).
        const { src: _s, lod: _l, ...rest } = m;
        for (const msg of checkModelOptions(rest)) {
          const k = /^(?:unknown option "([^"]+)"|([\w.[\]]+) must)/.exec(msg);
          err(k ? `${at}.${k[1] ?? k[2]}` : at, msg);
        }
      }
  }
  return issues;
}
