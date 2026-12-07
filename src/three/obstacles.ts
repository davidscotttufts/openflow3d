import { cylinder } from '../core/collide/shapes.js';
import { simulationWorld } from '../core/collide/sim.js';
import type { Simulation } from '../core/simulation.js';

/**
 * True when a support standing on the floor at (x, z), up to the conveyor at
 * height `top`, would pass through something: a lower conveyor, a station or
 * workstation table, an operator, or a vehicle lane. `self` is the id of the
 * conveyor the support belongs to.
 */
export type FloorCheck = (x: number, z: number, top: number, self: string) => boolean;

const LEG = cylinder(0.03, 1);

/** A floor check over the equipment in `sim`, built on its collision world. */
export function floorCheck(sim: Simulation): FloorCheck {
  const world = simulationWorld(sim);
  const skip = (self: string) => (_id: string, tag: string | undefined) => tag === self;
  return (x, z, top, self) => {
    // The leg stops under the conveyor's own bed, with a little clearance.
    const h = top - 0.2;
    if (h <= 0.05) return false;
    LEG.height = h;
    return world.blocked(LEG, { x, y: 0, z }, skip(self));
  };
}
