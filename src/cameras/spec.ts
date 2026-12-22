// The cameras file: the site's cameras, beside the scenario (the scenario
// format is frozen, so cameras have a file of their own, as operations do).
// Plain types: no DOM and no three.js.

/** A point [x, y, z] in metres (y is up). */
export type CameraPoint = [number, number, number];
/** A point on the floor [x, z] in metres. */
export type FloorPoint = [number, number];

/** What a camera is for. It sets the colour it is drawn in, and whether it is sensitive by default (security). */
export type CameraKind = 'security' | 'tracking' | 'inspection' | 'other';
export const CAMERA_KINDS: readonly CameraKind[] = ['security', 'tracking', 'inspection', 'other'];

/**
 * Lens distortion, in OpenCV's two models (coefficients as OpenCV calibration gives them).
 * - `brown` (Brown–Conrady, OpenCV's default): radial k1, k2, k3 and tangential p1, p2.
 * - `fisheye` (OpenCV's fisheye, equidistant): k1 to k4 on the angle from the axis. A fisheye can see 180° or more.
 * Leave a coefficient out for 0.
 */
export type DistortionSpec =
  | { model: 'brown'; k1?: number; k2?: number; k3?: number; p1?: number; p2?: number }
  | { model: 'fisheye'; k1?: number; k2?: number; k3?: number; k4?: number };

/**
 * The lens: a field of view, or full intrinsics in pixels (fx, fy, cx, cy with
 * width and height), plus optional distortion. Default: 60° vertical field of
 * view on a 1920 × 1080 picture.
 */
export interface LensSpec {
  /** Vertical field of view in degrees (pinhole), above 0 and below 180. Give this or fx and fy, not both. */
  fov?: number;
  /** Focal length across, in pixels. Give fx and fy together. */
  fx?: number;
  /** Focal length down, in pixels. */
  fy?: number;
  /** Principal point across, in pixels. Default: width / 2. */
  cx?: number;
  /** Principal point down, in pixels. Default: height / 2. */
  cy?: number;
  /** Picture width in pixels. Default 1920. */
  width?: number;
  /** Picture height in pixels. Default 1080. */
  height?: number;
  distortion?: DistortionSpec;
  /** Nearest distance drawn, metres. Default 0.1. */
  near?: number;
}

/** How the camera is held. */
export type MountSpec =
  | { type: 'fixed' }
  /** Pan, tilt and zoom within limits: `pan` and `tilt` in degrees as [min, max], `zoom` as [min, max] (1 = the lens as given). */
  | { type: 'ptz'; pan?: [number, number]; tilt?: [number, number]; zoom?: [number, number] }
  /**
   * Carried by equipment: `to` is a node id (the camera moves with its frame),
   * `<fleet>/<vehicle>` (a vehicle, counted from 0), `<aisle>/lift/<n>` or
   * `<aisle>/shuttle/<level>`. `offset` is where the camera sits in the
   * equipment's own frame (x ahead, y up, z to the right), and the camera's
   * pan is turned with the equipment.
   */
  | { type: 'attached'; to: string; offset?: CameraPoint };

export interface CameraSpec {
  id: string;
  /** Shown in labels, the camera bar and lists. Default: the id. */
  name?: string;
  kind: CameraKind;
  /** Where the camera is, metres. Not for an attached camera (it has `mount.offset`). */
  position?: CameraPoint;
  /** A point it looks at. Give this or pan and tilt, not both. */
  target?: CameraPoint;
  /** Degrees from +x toward +z (as headings in the scenario). Default 0. */
  pan?: number;
  /** Degrees up from level; negative looks down. Default 0. */
  tilt?: number;
  /** Degrees the picture turns about the line of sight, clockwise as seen from behind the camera. Default 0. */
  roll?: number;
  lens?: LensSpec;
  /** Default `{ type: 'fixed' }`. */
  mount?: MountSpec;
  /** Furthest it can usefully see, metres, for coverage. Default 30. */
  range?: number;
  /**
   * Where its live picture comes from: `whep:<url>`, `hls:<url>`, `mjpeg:<url>`
   * or `file:<url>` (see `parseStream`), or an id the host turns into a
   * source. Never a password or token: the host supplies those at run time
   * (the validator refuses a stream that carries one).
   */
  stream?: string;
  /** How the camera was lined up with its real picture (written by `applyAlignment`). */
  alignment?: AlignmentSpec;
  /**
   * Left out of exports, page bundles, shared sessions and the assistant's and
   * MCP server's answers unless the host turns them on. Default: true for
   * security cameras, false for the rest.
   */
  sensitive?: boolean;
  /** Id of the zone it belongs to, for filtering. */
  zone?: string;
}

/** A point clicked in the camera's picture (`image`, pixels of the lens's picture, as delivered: distorted) and the same point in the model (`world`, metres). */
export interface AlignmentPointSpec {
  image: [number, number];
  world: CameraPoint;
}

/**
 * How a camera was lined up with its real picture. The solved pose and lens
 * are written into the camera itself (position, pan, tilt, roll, lens);
 * this keeps how they were found, and the picture's delay.
 */
export interface AlignmentSpec {
  /** The point pairs the pose was solved from (4 or more). */
  points?: AlignmentPointSpec[];
  /** Root-mean-square reprojection error of the solved pose, pixels. */
  error?: number;
  /** Where the lens came from: the camera's data sheet, or a checkerboard. */
  lens?: 'spec' | 'checkerboard';
  /** Seconds the picture runs behind the plant: live video's delay, or a recording's offset. Default 0. */
  delay?: number;
  /** When it was lined up (ISO 8601 date and time). */
  at?: string;
}

/** An area of the floor, for coverage and filtering. */
export interface CameraZoneSpec {
  id: string;
  name?: string;
  /** Corners on the floor, [x, z], at least 3. */
  polygon: FloorPoint[];
}

/** Something that blocks the view and is not in the scenario: a wall or a box (a column, a mezzanine edge, a stack). */
export type OccluderSpec =
  | { type: 'wall'; id?: string; from: FloorPoint; to: FloorPoint; height: number; /** Metres. Default 0.2. */ thickness?: number }
  | { type: 'box'; id?: string; centre: FloorPoint; /** [length along yaw, width, height], metres. */ size: CameraPoint; /** Degrees. Default 0. */ yaw?: number; /** Height of its underside. Default 0. */ base?: number };

/** A cameras file (`cameras: 1`), beside a scenario. */
export interface CamerasFile {
  cameras: 1;
  $schema?: string;
  /** Name of the scenario it belongs to, for people. */
  scenario?: string;
  list: CameraSpec[];
  zones?: CameraZoneSpec[];
  occluders?: OccluderSpec[];
}
