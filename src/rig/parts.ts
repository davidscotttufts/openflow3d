// Finding a rig's parts among a model's node names. Names only: the caller
// lists them (from a glTF file, a three.js object, anything), so this stays
// headless.
import { closest } from '../assets/slots.js';
import type { Rig, RigJoint } from './spec.js';

/** A node of a model for `checkRig`: its name, or the names from the root down to it. */
export type PartName = string | readonly string[];

/** A joint's part as a list of names. */
export const partPath = (part: RigJoint['part']): string[] => (typeof part === 'string' ? [part] : [...part]);

/** A part as text, for messages and for telling two parts apart: names joined by " > ". */
export const partLabel = (part: RigJoint['part']): string => partPath(part).join(' > ');

/**
 * A node name as three.js keeps it: white space becomes "_", and the
 * characters [ ] . : / are dropped. three.js renames every node this way when
 * it loads a model, because those characters have a meaning in its animation
 * paths ("Door.001" loads as "Door001", "Lift Carriage" as "Lift_Carriage").
 * The same rule as `PropertyBinding.sanitizeNodeName`, written here so this
 * file needs no three.js; a test holds the two together.
 */
export function sanitizePartName(name: string): string {
  return name.replace(/\s/g, '_').replace(/[[\].:/]/g, '');
}

function matches(want: readonly string[], names: readonly PartName[], same: (a: string, b: string) => boolean): number[] {
  const last = want[want.length - 1]!;
  const out: number[] = [];
  names.forEach((n, i) => {
    const path = typeof n === 'string' ? [n] : n;
    if (!path.length || !same(path[path.length - 1]!, last)) return;
    let k = 0;
    for (let j = 0; j < path.length - 1 && k < want.length - 1; j++) if (same(path[j]!, want[k]!)) k++;
    if (k === want.length - 1) out.push(i);
  });
  return out;
}

const exactly = (a: string, b: string) => a === b;
const sanitised = (a: string, b: string) => a === b || sanitizePartName(a) === sanitizePartName(b);

/**
 * The nodes a part names, as indices into `names`. A part given as one name
 * matches every node with that name. A part given as a list matches a node
 * with the last name whose ancestors hold the earlier names in that order
 * (other nodes may lie between). One index means the part is found; none
 * means it is missing; more means the name repeats and the part needs a
 * longer path.
 *
 * Names are compared exactly first. Only when nothing matches exactly are
 * they compared as three.js keeps them (`sanitizePartName`), so a rig that
 * says "Door.001" finds a node listed as "Door001", and the other way round.
 * Two nodes that are the same only after that ("Door.001" and "Door001" in
 * one model, asked for as "Door 001") both come back: the part is ambiguous.
 */
export function resolvePart(part: RigJoint['part'], names: readonly PartName[]): number[] {
  const want = partPath(part);
  const exact = matches(want, names, exactly);
  return exact.length ? exact : matches(want, names, sanitised);
}

/** A problem `checkRig` found: a joint whose part the model does not have, or has more than once. */
export interface RigPartIssue {
  /** Where in the rig, like "joints[2].part". */
  path: string;
  message: string;
  /** The joint's id. */
  joint: string;
  /** A name in the model that is close to the missing one. */
  suggestion?: string;
}

/**
 * Check a rig against a model's node names: every joint's part must be there
 * exactly once. Give the names as a plain list (each a name, or the names
 * from the root down to the node, which a part path needs). A missing part
 * comes back with the nearest name in the model, when one is close. An empty
 * list means every part was found. The rig is not checked here: run
 * `validateRig` first.
 */
export function checkRig(rig: Pick<Rig, 'joints'>, partNames: readonly PartName[]): RigPartIssue[] {
  if (!Array.isArray(partNames)) throw new TypeError('checkRig: partNames must be a list of node names');
  const lasts = [...new Set(partNames.map((n) => (typeof n === 'string' ? n : n[n.length - 1])).filter((n): n is string => typeof n === 'string' && n.length > 0))];
  const out: RigPartIssue[] = [];
  rig.joints.forEach((j, i) => {
    const found = resolvePart(j.part, partNames);
    if (found.length === 1) return;
    const path = `joints[${i}].part`;
    const want = partPath(j.part);
    const last = want[want.length - 1]!;
    if (found.length > 1) {
      const names = new Set(found.map((k) => (typeof partNames[k] === 'string' ? partNames[k] : (partNames[k] as readonly string[]).at(-1))));
      // Nodes with different names that are one name as three.js keeps them: a longer path may not tell them apart.
      const how = names.size > 1 ? `matches ${found.length} nodes in the model whose names differ only in spaces or the characters [ ] . : / (three.js drops those): write the name exactly as the model has it, or give a path of names` : `is the name of ${found.length} nodes in the model: give a path of names, from an ancestor down to the part`;
      out.push({ path, joint: j.id, message: `"${partLabel(j.part)}" ${how}` });
      return;
    }
    if (lasts.some((n) => sanitised(n, last))) {
      out.push({ path, joint: j.id, message: `the model has a node "${last}", but not under "${want.slice(0, -1).join(' > ')}"` });
      return;
    }
    const near = closest(last, lasts);
    out.push({ path, joint: j.id, message: `the model has no node "${last}"${near ? ` (did you mean "${near}"?)` : ''}`, ...(near ? { suggestion: near } : {}) });
  });
  return out;
}
