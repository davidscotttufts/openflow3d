// The compose file format (`compose: 1`, schema/compose-v1.json): fragments of
// a scenario with named ports, and a site that places them and joins their
// ports. The scenario format itself is unchanged: `composeScenario` turns a
// site into one ordinary scenario.
import type { DemandSpec, EquipmentUse, FailureSpec, KpiSpec, LiftGroupSpec, NodeSpec, Point } from '../scenario/spec.js';

/** One end of a fragment's track that other fragments join to. */
export interface PortSpec {
  /** "in": loads enter at the start of `track`; "out": loads leave at the end of `track`. */
  direction: 'in' | 'out';
  /**
   * The id of a track in the fragment (a nested fragment's track as "<instance>:<id>"),
   * or, since 1.4, a level's end of a lift in the fragment: "<lift>.L<k>.in" (an in port: loads
   * board at level k) or "<lift>.L<k>.out" (an out port: loads leave at level k), or an aisle's
   * front lane end, "<aisle>.F<k>.in" or "<aisle>.F<k>.out". At a lift or lane end only heights
   * are matched, not the place on the floor or the heading.
   */
  track: string;
  /**
   * Where the port is, [x, y, z] in the fragment's own frame. Optional: it is
   * worked out from the track; if given, it must match the track end.
   */
  position?: Point;
  /** Direction of travel there, degrees from +x toward +z. Optional, and checked like `position`. */
  heading?: number;
}

/** A fragment placed in a site (or in another fragment). */
export interface InstanceSpec {
  /** The prefix of every id from the fragment: its node "belt" becomes "<id>:belt". Letters, digits, "_" and "-". */
  id: string;
  /** The name of a fragment in the site's `fragments`. */
  fragment: string;
  /** Where the fragment's origin goes, [x, y, z] in metres. Default [0, 0, 0]. */
  at?: Point;
  /** Turn about the vertical axis through the fragment's origin, degrees from +x toward +z (as headings). Default 0. */
  rotate?: number;
}

/** Join an out port to an in port: the out track's loads go on to the in track. */
export interface ConnectionSpec {
  /** "<instance>.<port>", an out port. */
  from: string;
  /** "<instance>.<port>", an in port. */
  to: string;
}

/** What a site and a fragment both hold: scenario parts, fragments placed, and joins. */
export interface PartSpec {
  nodes?: NodeSpec[];
  demand?: DemandSpec[];
  failures?: FailureSpec[];
  kpis?: KpiSpec[];
  equipment?: EquipmentUse[];
  /**
   * Lifts that share traffic, as in a scenario. In a fragment, a group's id and its members
   * (its own lift level and front lane in ends) get the instance in front when it is placed, and a member
   * may name an in end of the whole site as "/" and its composed id ("/cell:vl.L2.in").
   */
  liftGroups?: LiftGroupSpec[];
  /** Fragments placed here. */
  use?: InstanceSpec[];
  /** Ports joined here. */
  connect?: ConnectionSpec[];
}

/** A piece of a scenario with named ports, to be placed in a site. */
export interface FragmentSpec extends PartSpec {
  $schema?: string;
  compose: 1;
  kind: 'fragment';
  name?: string;
  description?: string;
  ports?: Record<string, PortSpec>;
}

/** How far two joined ports may be apart. */
export interface ComposeTolerance {
  /** Metres between the out track's end and the in track's start. Default 0.01. */
  gap?: number;
  /** Degrees between their headings. Default 1. */
  angle?: number;
}

/** A whole site: fragments placed and joined, plus its own nodes and run settings. */
export interface SiteSpec extends PartSpec {
  $schema?: string;
  compose: 1;
  kind: 'site';
  name?: string;
  description?: string;
  seed?: number;
  dt?: number;
  duration?: number;
  warmup?: number;
  streams?: 'shared' | 'separate';
  /** The fragments the site (and its fragments) can use, by name: the fragment itself, or a file to read (see `ComposeOptions.load`). */
  fragments?: Record<string, FragmentSpec | string>;
  tolerance?: ComposeTolerance;
}
