// Visible and spoken text of openflow3d/cameras, for translation.
import type { CameraKind } from './spec.js';

export interface CameraStrings {
  kinds: Record<CameraKind, string>;
  /** The camera bar's Back button. */
  back: string;
  /** Spoken when a camera's view is shown: {name}, {kind}. */
  entered: string;
  /** Spoken on going back. */
  left: string;
  /** Name of the list of cameras (keyboard and screen readers). */
  listLabel: string;
  /** One camera in the list: {name}, {kind}, {sees}. */
  listItem: string;
  /** What a camera sees, in the list, when nothing is known. */
  seesUnknown: string;
  /** The grid of camera pictures. */
  gridLabel: string;
  gridClose: string;
  gridKind: string;
  gridZone: string;
  gridAll: string;
  /** A tile's button: {name}, {kind}. */
  gridTile: string;
  /** The grid with no camera to show. */
  gridEmpty: string;
}

export const defaultCameraStrings: CameraStrings = {
  kinds: { security: 'Security', tracking: 'Tracking', inspection: 'Inspection', other: 'Camera' },
  back: 'Back',
  entered: "Camera view: {name} ({kind}). Press Escape or Back to return.",
  left: 'Back to your view.',
  listLabel: 'Cameras',
  listItem: '{name}, {kind} camera. {sees}',
  seesUnknown: 'Press to see what it sees.',
  gridLabel: 'All cameras',
  gridClose: 'Close',
  gridKind: 'Kind',
  gridZone: 'Zone',
  gridAll: 'All',
  gridTile: 'Fly into {name} ({kind})',
  gridEmpty: 'No camera matches.',
};

export const fill = (s: string, v: Record<string, string>): string => s.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
