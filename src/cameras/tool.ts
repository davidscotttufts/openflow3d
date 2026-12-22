// The camera_coverage tool, shared by the MCP server (bin/mcp-tools.mjs) and
// an in-page assistant: one definition and one answer, so both say the same.
// Sensitive cameras are left out unless the host allows them. No DOM and no
// three.js.
import { Simulation } from '../core/simulation.js';
import { buildScenario } from '../scenario/build.js';
import { ScenarioError } from '../scenario/error.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BlindSpot, type ZoneCoverage, cameraCoverage, camerasSeeing, everySeenBy, visibilityMatrix } from './coverage.js';
import type { CameraKind, CamerasFile } from './spec.js';
import { validateCameras } from './validate.js';

/** Equipment groups the tool can check. */
export const COVERAGE_GROUPS = ['lift', 'shuttle', 'vehicle', 'node'] as const;

/** The tool's arguments, besides the scenario and cameras file. */
export interface CameraCoverageArgs {
  /** A piece of equipment to ask about: "which cameras see it". */
  equipment?: string;
  /** A group to check: is every one seen by `atLeast` cameras. */
  group?: (typeof COVERAGE_GROUPS)[number];
  /** Cameras each piece of the group must be seen by. Default 2. */
  atLeast?: number;
  /** Floor cell, metres. Default 0.5. */
  cell?: number;
  /** Height above the floor that counts as seen, metres. Default 0. */
  height?: number;
  /** Most blind spots and equipment rows listed. Default 10. */
  top?: number;
}

/** The tool as a model is given it (the in-page assistant's `AssistantTool` shape: name, description, parameters). */
export const CAMERA_COVERAGE_TOOL = {
  name: 'camera_coverage',
  description:
    "What the site's cameras see, from the cameras file beside the scenario: the share of each zone's open floor seen by at least one camera and by two, the largest blind spots (where, how big), the floor area each camera sees, which cameras see a given piece of equipment (`equipment`, e.g. an aisle lift \"A1/lift/0\" or a vehicle \"amr/2\"), and whether every lift, shuttle, vehicle or other node is seen by at least `atLeast` cameras (`group`). Racks (treated as solid), conveyor beds, tables and the file's walls and boxes block the view; loads, people and moving vehicles do not. Sensitive cameras (security cameras by default) are left out unless the host allows them; `sensitiveLeftOut` says how many. The figures come from the files, not from a real site.",
  parameters: {
    type: 'object' as const,
    properties: {
      equipment: { type: 'string', description: 'Id of a piece of equipment: a node id, <aisle>/lift/<n>, <aisle>/shuttle/<level> or <fleet>/<vehicle>. The answer lists the cameras that see it.' },
      group: { type: 'string', enum: [...COVERAGE_GROUPS], description: 'Check that every lift, shuttle, vehicle or node is seen by at least `atLeast` cameras.' },
      atLeast: { type: 'integer', minimum: 1, maximum: 50, description: 'Cameras each piece of `group` must be seen by. Default 2.' },
      cell: { type: 'number', description: 'Size of a floor cell in metres (0.1 to 5). Default 0.5.' },
      height: { type: 'number', description: 'Height above the floor that counts as seen, metres (0 to 5). Default 0, the floor.' },
      top: { type: 'integer', minimum: 1, maximum: 100, description: 'Most blind spots and equipment rows listed. Default 10.' },
    },
  },
};

const KEYS = ['equipment', 'group', 'atLeast', 'cell', 'height', 'top'];

/** Check the tool's arguments; throws an Error naming the argument. */
export function checkCoverageArgs(args: unknown): CameraCoverageArgs {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('camera_coverage: arguments must be an object');
  const a = args as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!KEYS.includes(k)) throw new RangeError(`camera_coverage: unknown argument "${k}" (it takes ${KEYS.join(', ')})`);
  if (a.equipment !== undefined && (typeof a.equipment !== 'string' || !a.equipment)) throw new TypeError('camera_coverage: equipment must be an equipment id');
  if (a.group !== undefined && !COVERAGE_GROUPS.includes(a.group as never)) throw new RangeError(`camera_coverage: group must be one of ${COVERAGE_GROUPS.join(', ')}`);
  const int = (k: string, lo: number, hi: number) => {
    if (a[k] !== undefined && !(Number.isInteger(a[k]) && (a[k] as number) >= lo && (a[k] as number) <= hi)) throw new RangeError(`camera_coverage: ${k} must be a whole number from ${lo} to ${hi}`);
  };
  int('atLeast', 1, 50);
  int('top', 1, 100);
  if (a.cell !== undefined && !(typeof a.cell === 'number' && a.cell >= 0.1 && a.cell <= 5)) throw new RangeError('camera_coverage: cell must be metres from 0.1 to 5');
  if (a.height !== undefined && !(typeof a.height === 'number' && a.height >= 0 && a.height <= 5)) throw new RangeError('camera_coverage: height must be metres from 0 to 5');
  return a as CameraCoverageArgs;
}

/** Where the scenario and cameras come from, and whether sensitive cameras may be counted (the host decides). */
export interface CameraCoverageContext {
  scenario: unknown;
  cameras: unknown;
  /** Count and name sensitive cameras. Default false. */
  includeSensitive?: boolean;
}

/** What `camera_coverage` answers (plain JSON). */
export interface CameraCoverageAnswer {
  /** How it was worked out, in words. */
  method: string;
  cell: number;
  height: number;
  /** Sensitive cameras left out of the answer (0 when the host allowed them). */
  sensitiveLeftOut: number;
  /** The cameras counted, with the floor area each sees (m²). */
  cameras: { id: string; name: string; kind: CameraKind; floorSeen: number }[];
  zones: ZoneCoverage[];
  /** The largest blind spots, at most `top`. */
  blindSpots: BlindSpot[];
  /** How many more blind spots there are past `top`. */
  blindSpotsMore?: number;
  /** "Which cameras see it", when `equipment` was asked. */
  equipment?: { id: string; seenBy: { id: string; share: number }[] };
  /** "Is every one seen by `atLeast` cameras", when `group` was asked. */
  group?: { group: string; atLeast: number; ok: boolean; checked: number; short: { id: string; cameras: number }[]; shortMore?: number };
}

/**
 * The tool's answer (plain JSON). The scenario and cameras file are
 * validated first (a `ScenarioError` lists the problems); equipment and
 * attached cameras are where they are at time 0.
 */
export function cameraCoverageAnswer(args: unknown, ctx: CameraCoverageContext): CameraCoverageAnswer {
  const a = checkCoverageArgs(args ?? {});
  const issues = validateCameras(ctx.cameras, ctx.scenario);
  if (issues.length) throw new ScenarioError(issues);
  const spec = ctx.scenario as ScenarioSpec;
  const file = ctx.cameras as CamerasFile;
  const includeSensitive = ctx.includeSensitive === true;
  const sim = new Simulation({ seed: spec.seed ?? 1, ...(spec.dt !== undefined && { dt: spec.dt }), ...(spec.streams !== undefined && { streams: spec.streams }) });
  buildScenario(sim, spec);
  const top = a.top ?? 10;
  const cov = cameraCoverage(file, { sim, cell: a.cell ?? 0.5, height: a.height ?? 0, includeSensitive });
  const out: CameraCoverageAnswer = {
    method: 'rays from each camera to each floor cell and equipment point, blocked by racks, beds, tables and the file\'s walls and boxes',
    cell: cov.cell,
    height: cov.height,
    sensitiveLeftOut: cov.sensitiveLeftOut,
    cameras: cov.cameras.map((c) => ({ id: c.id, name: c.name, kind: c.kind, floorSeen: c.area })),
    zones: cov.zones,
    blindSpots: cov.blindSpots.slice(0, top),
    ...(cov.blindSpots.length > top ? { blindSpotsMore: cov.blindSpots.length - top } : {}),
  };
  if (a.equipment !== undefined || a.group !== undefined) {
    const m = visibilityMatrix(file, sim, { includeSensitive });
    if (a.equipment !== undefined) {
      if (!m.equipment.some((e) => e.id === a.equipment)) {
        const ids = m.equipment.map((e) => e.id);
        throw new RangeError(`camera_coverage: no equipment "${a.equipment}" (some there are: ${ids.slice(0, 12).join(', ')}${ids.length > 12 ? ', …' : ''})`);
      }
      out.equipment = { id: a.equipment, seenBy: camerasSeeing(m, a.equipment) };
    }
    if (a.group !== undefined) {
      const n = a.atLeast ?? 2;
      const r = everySeenBy(m, n, a.group);
      out.group = { group: a.group, atLeast: n, ok: r.ok, checked: r.checked, short: r.short.slice(0, top), ...(r.short.length > top ? { shortMore: r.short.length - top } : {}) };
    }
  }
  return out;
}
