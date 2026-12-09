import type { CSSProperties } from 'react';

/**
 * Components are styled with CSS variables so a host app can restyle them:
 * --of3d-ink, --of3d-muted, --of3d-panel, --of3d-line, --of3d-accent,
 * --of3d-font, --of3d-radius. Pass `className` to replace the panel style.
 */
export const v = {
  ink: 'var(--of3d-ink, #11161c)',
  muted: 'var(--of3d-muted, #5b6673)',
  panel: 'var(--of3d-panel, rgba(255,255,255,0.94))',
  line: 'var(--of3d-line, #d6dbe1)',
  accent: 'var(--of3d-accent, #2f6fd6)',
  font: 'var(--of3d-font, 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif)',
  radius: 'var(--of3d-radius, 10px)',
};

export const panel: CSSProperties = {
  font: v.font,
  color: v.ink,
  background: v.panel,
  border: `1px solid ${v.line}`,
  borderRadius: v.radius,
  padding: '10px 12px',
  boxShadow: '0 4px 18px rgba(0,0,0,0.08)',
};

export const button = (on = false): CSSProperties => ({
  font: 'inherit',
  border: `1px solid ${on ? v.ink : v.line}`,
  background: on ? v.ink : '#fff',
  color: on ? '#fff' : v.ink,
  borderRadius: 6,
  padding: '4px 10px',
  cursor: 'pointer',
});

export const muted: CSSProperties = { color: v.muted };

/** A value for an error message: strings quoted. */
export const shown = (x: unknown): string => (typeof x === 'string' ? JSON.stringify(x) : x === null ? 'null' : typeof x === 'object' ? (Array.isArray(x) ? 'a list' : 'an object') : String(x));

/** A width or height prop: a number of pixels > 0 (else RangeError), or the fallback when unset. */
export function pixels(owner: string, name: string, value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number' && value > 0 && value < Infinity) return value;
  throw new RangeError(`${owner}: ${name} must be a number of pixels > 0, got ${shown(value)}`);
}
