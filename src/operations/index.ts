// openflow3d/operations (experimental): how a site is run. Booked trucks with
// no-shows and times to leave by, yards that share trucks out over doors, doors
// that unload and load the same truck, and people picking orders from racks.
// A file beside the scenario describes them (schema/operations-v1.json); the
// scenario stays as it is. Not part of openflow3d.js or the page scripts. What
// draws a pick area is in openflow3d/operations/three, so this needs no three.js.
export { DockDoor, type DockDoorOptions } from './dock-door.js';
export type { DoorClosure, Truck, TruckAppointment, TruckVisit } from './truck.js';
export { TruckYard, yardsOf, type TruckYardOptions } from './yard.js';
export { PickArea, pickAreasOf, type PickAreaOptions, type PickPlace } from './pick-area.js';
export type { AppointmentSpec, DoorSpec, OperationsSpec, PickAreaSpec, PickOrdersSpec, YardSpec } from './spec.js';
export { assertOperations, validateOperations } from './validate.js';
export { buildOperations, operationsTimeline, runOperations, validateOperationsKpis, type BuiltOperations } from './build.js';
export { operationsJsonSchema } from './schema.js';
