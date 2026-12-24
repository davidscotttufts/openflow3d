/** Who or what each tag is on: kind, name, colour and the fastest it can go (for jump checks). JSON Schema: schema/tag-map-v1.json. */

export type TagKind = 'person' | 'forklift' | 'vehicle' | 'robot' | 'asset';

export interface TagInfo {
  kind: TagKind;
  name?: string;
  /** CSS colour for its path and marker. */
  color?: string;
  /** Fastest it moves, m/s; a faster move between two positions is a jump. Default by kind: person 2.5, forklift 6, vehicle 8, robot 3, asset 8. */
  maxSpeed?: number;
  /** Optional team, for summing (such as "pickers"). */
  team?: string;
}

/** `{ "tagMap": 1, "tags": { "P1": { "kind": "person", "name": "Ana" } } }` */
export interface TagMap {
  tagMap: 1;
  tags: Record<string, TagInfo>;
}

export const TAG_KINDS: readonly TagKind[] = ['person', 'forklift', 'vehicle', 'robot', 'asset'];
export const DEFAULT_MAX_SPEED: Record<TagKind, number> = { person: 2.5, forklift: 6, vehicle: 8, robot: 3, asset: 8 };

/** Problems with a tag map, empty when it is good. */
export function validateTagMap(m: unknown): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return [{ path: '', message: 'a tag map is an object { tagMap: 1, tags: { … } }' }];
  const o = m as Record<string, unknown>;
  if (o.tagMap !== 1) out.push({ path: 'tagMap', message: 'must be 1 (the format version)' });
  for (const k of Object.keys(o)) if (k !== 'tagMap' && k !== 'tags' && k !== '$schema') out.push({ path: k, message: 'is not a tag map key (tagMap, tags)' });
  if (!o.tags || typeof o.tags !== 'object' || Array.isArray(o.tags)) return [...out, { path: 'tags', message: 'must be an object of tag id → { kind, name?, color?, maxSpeed?, team? }' }];
  for (const [id, info] of Object.entries(o.tags as Record<string, unknown>)) {
    const at = `tags.${id}`;
    if (!info || typeof info !== 'object') {
      out.push({ path: at, message: 'must be an object' });
      continue;
    }
    const i = info as Record<string, unknown>;
    for (const k of Object.keys(i)) if (!['kind', 'name', 'color', 'maxSpeed', 'team'].includes(k)) out.push({ path: `${at}.${k}`, message: 'is not a tag key (kind, name, color, maxSpeed, team)' });
    if (!TAG_KINDS.includes(i.kind as TagKind)) out.push({ path: `${at}.kind`, message: `must be one of ${TAG_KINDS.join(', ')}` });
    for (const k of ['name', 'color', 'team'] as const) if (i[k] !== undefined && typeof i[k] !== 'string') out.push({ path: `${at}.${k}`, message: 'must be a string' });
    if (i.maxSpeed !== undefined && !(typeof i.maxSpeed === 'number' && i.maxSpeed > 0 && Number.isFinite(i.maxSpeed))) out.push({ path: `${at}.maxSpeed`, message: 'must be a number of m/s above 0' });
  }
  return out;
}

/** The fastest a tag may move: its own `maxSpeed`, else its kind's default, else 8 m/s for a tag not in the map. */
export function maxSpeedOf(map: TagMap | undefined, tag: string): number {
  const i = map?.tags[tag];
  return i?.maxSpeed ?? (i ? DEFAULT_MAX_SPEED[i.kind] : 8);
}
