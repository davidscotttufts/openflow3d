import type { DoorStatus } from './site-state.js';

/** Colour of each door state (0xRRGGBB): in the 3D view and on the door board. A state is never told by colour alone. */
export const DOOR_COLORS: Readonly<Record<DoorStatus, number>> = {
  free: 0x8a94a0,
  booked: 0x8a94a0,
  arriving: 0x6f9fd8,
  unloading: 0x257de0,
  loading: 0x257de0,
  ready: 0x0b8a4b,
  blocked: 0xd9600f,
  leaving: 0x6f9fd8,
  closed: 0x5b6673,
  down: 0xd03b3b,
};

/** The English names. */
export const DOOR_STATUS: Readonly<Record<DoorStatus, string>> = {
  free: 'Free',
  booked: 'Booked',
  arriving: 'Backing up',
  unloading: 'Unloading',
  loading: 'Loading',
  ready: 'Ready to leave',
  blocked: 'Blocked',
  leaving: 'Pulling away',
  closed: 'Closed',
  down: 'Out of order',
};

/** Used for late trucks and doors, with the word. */
export const LATE_COLOR = 0xd03b3b;
