// OpenEBF equipment libraries for the CLI and the MCP server: the generic
// library that ships with openflow3d, the shapes a library file may take, and
// the records a scenario's `equipment` notes name.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Where the generic library is: planning estimates, not vendor data. */
export const GENERIC_LIBRARY = fileURLToPath(new URL('../equipment/generic.json', import.meta.url));

/** The records in a parsed library file: one record, a list of records, or { records: [...] }; null for anything else. */
export function recordsIn(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray(raw.records)) return raw.records;
  if (raw && typeof raw === 'object' && typeof raw.openebf === 'string' && raw.class !== undefined) return [raw];
  return null;
}

/** The generic library's records. */
export function genericRecords() {
  return recordsIn(JSON.parse(readFileSync(GENERIC_LIBRARY, 'utf8')));
}

/**
 * The records a scenario's `equipment` notes name (by id and version), each
 * once, and the notes no record in the library matches.
 */
export function recordsFor(spec, records) {
  const used = [];
  const missing = [];
  for (const n of Array.isArray(spec?.equipment) ? spec.equipment : []) {
    const r = records.find((x) => x?.id === n?.id && x?.version === n?.version);
    if (!r) missing.push(`${n?.node}: ${n?.id} ${n?.version}`);
    else if (!used.includes(r)) used.push(r);
  }
  return { used, missing };
}

/** One line per record: what `openflow3d equip --list` and the MCP tool show. */
export function summary(r) {
  return { id: r.id, version: r.version, name: r.name, class: r.class, confidence: r.basis?.confidence ?? null, source: r.basis?.source ?? null };
}
