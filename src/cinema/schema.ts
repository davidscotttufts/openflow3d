// The JSON Schema of a cinema script, in its own file so a page that runs a
// script doesn't carry it. `validateCinema` (script.ts) checks more than a
// schema can (names in the scenario, overlapping shots); keep the two in step.
import { LOOK_NAMES, LOOK_RANGES } from './look.js';
import { EASES } from './math.js';
import { PHYSICAL_RANGES, SENSOR_NAMES } from './physical.js';
import { QUALITY_NAMES } from './quality.js';
import { DEFAULT_COLORS, SURFACE_NAMES } from './theme.js';

const point = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const aim = { anyOf: [point, { type: 'string', minLength: 1 }], description: 'A point [x, y, z], or the name of something that moves: "node:<id>", "load:<id>", "vehicle:<fleet>/<i>", "truck:<dock id>", "loader:<dock id>", "selected".' };
const ease = { enum: [...EASES] };
const ranged = (description: string, [minimum, maximum]: readonly [number, number]) => ({ anyOf: [{ type: 'number', minimum, maximum }, { type: 'array', items: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number', minimum, maximum }], items: false, minItems: 2, maxItems: 2 }, minItems: 1 }], description });
const keyedNumber = (description: string) => ({ anyOf: [{ type: 'number' }, { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 1 }], description });
const shotBase = {
  start: { type: 'number', description: 'Simulation time the shot starts (seconds).' },
  end: { type: 'number', description: 'Simulation time the shot ends; it then holds its last pose until the next shot.' },
  ease: { ...ease, description: 'How the move is timed. Default "smooth".' },
  transition: { anyOf: [{ const: 'cut' }, { type: 'object', required: ['blend'], additionalProperties: false, properties: { blend: { type: 'number', minimum: 0 }, ease, arc: { type: 'number' } } }], description: 'A cut (default), or a blend from the shot before over some seconds.' },
  fov: keyedNumber('Vertical field of view, degrees. Not used when the shot has a focalLength.'),
  focalLength: ranged('Focal length, mm: a number, or [time, mm] pairs. Sets the field of view with the sensor, and wins over fov.', PHYSICAL_RANGES.focalLength),
  sensor: {
    anyOf: [{ enum: [...SENSOR_NAMES] }, { type: 'array', items: { type: 'number', minimum: PHYSICAL_RANGES.sensor[0], maximum: PHYSICAL_RANGES.sensor[1] }, minItems: 2, maxItems: 2 }],
    description: 'The sensor: a named format, or [widthMm, heightMm]. Default "full-frame".',
  },
  fStop: ranged('The f-stop: a number, or [time, f-stop] pairs. With focalLength it gives the depth of field, in place of the look\'s blur. Needs focalLength.', PHYSICAL_RANGES.fStop),
  focus: {
    anyOf: [
      { type: 'number', minimum: PHYSICAL_RANGES.focus[0], maximum: PHYSICAL_RANGES.focus[1] },
      { type: 'array', items: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number', minimum: PHYSICAL_RANGES.focus[0], maximum: PHYSICAL_RANGES.focus[1] }], items: false, minItems: 2, maxItems: 2 }, minItems: 1 },
      point,
      { type: 'string', minLength: 1 },
    ],
    description: 'What is sharp: a distance from the camera in metres, [time, metres] pairs, or a point [x, y, z] or named target to focus on. Default: what the shot looks at.',
  },
  shutterAngle: ranged('Shutter angle, degrees (180 is the film standard): a number, or [time, degrees] pairs. How long each frame is exposed, for motion blur.', PHYSICAL_RANGES.shutterAngle),
  roll: ranged('Roll about the viewing direction, degrees: a number, or [time, degrees] pairs. Positive turns the camera clockwise, seen from behind it.', PHYSICAL_RANGES.roll),
  title: { type: 'string' },
  caption: { type: 'string' },
  fallback: { ...point, description: 'Where to aim when a named target is not there.' },
};
const shot = (kind: string, required: string[], properties: Record<string, unknown>) => ({ type: 'object', required: ['kind', 'start', 'end', ...required], additionalProperties: false, properties: { kind: { const: kind }, ...shotBase, ...properties } });
const num = { type: 'number' };
const text = { type: 'string', minLength: 1 };
const flag = { type: 'boolean' };
const share = { type: 'number', minimum: 0, maximum: 1 };
const pair = { type: 'array', items: num, minItems: 2, maxItems: 2 };
const names = { type: 'array', items: { type: 'string' } };
const object = (properties: Record<string, unknown>, required?: string[], description?: string) => ({ type: 'object', ...(required ? { required } : {}), additionalProperties: false, properties, ...(description ? { description } : {}) });
const list = (items: unknown, description?: string) => ({ type: 'array', items, ...(description ? { description } : {}) });
const color = { anyOf: [{ type: 'integer', minimum: 0, maximum: 16777215 }, { type: 'string', pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' }] };
const file = { ...text, description: 'A file name in the film folder, a URL or a data: URL.' };
const area = { x0: num, x1: num, z0: num, z1: num };
const corners = ['x0', 'x1', 'z0', 'z1'];

/** The JSON Schema of a cinema script (schema/cinema-v1.json). */
export const cinemaJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/cinema-v1.json',
  title: 'openflow3d cinema script',
  type: 'object',
  required: ['cinema'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    cinema: { const: 1 },
    title: { type: 'string' },
    camera: {
      description: 'The camera: shots, or a tour of points of interest.',
      oneOf: [
        {
          type: 'object',
          required: ['shots'],
          additionalProperties: false,
          properties: {
            shots: {
              type: 'array',
              items: {
                oneOf: [
                  shot('keys', ['keys'], { keys: { type: 'array', minItems: 1, items: { type: 'object', required: ['at', 'position', 'target'], additionalProperties: false, properties: { at: { type: 'number', description: 'Seconds from the shot start.' }, position: point, target: aim } } } }),
                  shot('orbit', ['around', 'radius', 'height', 'from', 'to'], { around: aim, radius: { type: 'number', minimum: 0 }, height: num, from: { type: 'number', description: 'Azimuth, degrees (0 = +X, 90 = +Z).' }, to: num, lookUp: num }),
                  shot('dolly', ['from', 'to', 'target'], { from: point, to: point, target: aim }),
                  shot('crane', ['target', 'distance', 'azimuth', 'fromHeight', 'toHeight'], { target: aim, distance: { type: 'number', minimum: 0 }, azimuth: num, fromHeight: num, toHeight: num }),
                  shot('follow', ['target'], { target: { type: 'string', minLength: 1 }, back: num, up: num, side: num, ahead: num, smooth: { type: 'number', minimum: 0 }, azimuth: num }),
                  shot('hold', ['position', 'target'], { position: point, target: aim }),
                ],
              },
            },
          },
        },
        {
          type: 'object',
          required: ['tour'],
          additionalProperties: false,
          properties: {
            tour: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['at'],
                additionalProperties: false,
                properties: { at: aim, distance: { type: 'number', exclusiveMinimum: 0 }, azimuth: num, elevation: { type: 'number', minimum: -89, maximum: 89 }, stop: { type: 'number', exclusiveMinimum: 0 }, title: { type: 'string' }, caption: { type: 'string' } },
              },
            },
            start: num,
            stop: { type: 'number', exclusiveMinimum: 0 },
            move: { type: 'number', minimum: 0 },
            drift: num,
            arc: num,
            loops: { type: 'number', minimum: 0 },
          },
        },
      ],
    },
    sky: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hour: keyedNumber('Hour of the day (0–24), or [time, hour] pairs for a time-lapse. Default 13.'),
        latitude: { type: 'number', minimum: -90, maximum: 90 },
        day: { type: 'number', minimum: 1, maximum: 366 },
        north: { type: 'number', description: "Compass bearing of the scene's −Z axis, degrees." },
        seed: { type: 'integer' },
        weather: {
          type: 'object',
          additionalProperties: false,
          properties: { cloud: keyedNumber('0–1'), rain: keyedNumber('0–1'), fog: keyedNumber('0–1'), lightning: { type: 'boolean' }, variation: { type: 'number', minimum: 0, maximum: 1 } },
        },
        lamps: {
          anyOf: [
            { type: 'boolean' },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                at: { type: 'array', minItems: 1, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: 'Where the poles stand, [x, z] each. Default: round the plant.' },
                spacing: { type: 'number', minimum: 0.5, description: 'Metres between poles round the plant. Default 24.' },
                margin: { type: 'number', minimum: 0, description: 'How far outside the plant, m. Default 4.' },
                height: { type: 'number', minimum: 1, maximum: 40, description: 'Pole height, m. Default 8.' },
                color: { type: 'integer', minimum: 0, maximum: 16777215 },
                lights: { type: 'integer', minimum: 0, maximum: 32, description: 'Lamps with a real light, at most; the others only glow. Default 6.' },
              },
            },
          ],
          description: 'Pole lamps round a plant with no building, lit while the sun is down.',
        },
      },
    },
    quality: { enum: [...QUALITY_NAMES] },
    trucks: { anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'string' } }], description: 'Trucks that drive to the dock doors: every dock, or a list of dock ids.' },
    wrappers: { type: 'array', items: { type: 'string' }, description: 'Stations drawn as stretch wrappers.' },
    building: {
      type: 'object',
      required: ['x0', 'x1', 'z0', 'z1'],
      additionalProperties: false,
      properties: {
        x0: num,
        x1: num,
        z0: num,
        z1: num,
        height: { type: 'number', minimum: 0.5 },
        storeys: { type: 'integer', minimum: 1 },
        thickness: { type: 'number', exclusiveMinimum: 0 },
        wallColor: { type: 'integer', minimum: 0, maximum: 16777215 },
        roofColor: { type: 'integer', minimum: 0, maximum: 16777215 },
        yardColor: { type: 'integer', minimum: 0, maximum: 16777215, description: 'Asphalt outside the building, in this colour.' },
        openings: { type: 'array', items: { type: 'object', required: ['wall', 'at'], additionalProperties: false, properties: { wall: { enum: ['x0', 'x1', 'z0', 'z1'] }, at: num, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, kind: { enum: ['dock', 'door'] }, label: { type: 'string', description: 'The number over a dock door. Default: its place in the list.' }, closed: flag, trailer: { ...flag, description: 'A trailer left on this dock (scenery).' } } } },
        style: { enum: ['plain', 'warehouse'], description: 'warehouse: cladding, parapet, dock shelters, doors, signs, roof steel and lights.' },
        sign: { anyOf: [{ const: false }, object({ at: { ...num, description: 'Where along the dock wall its middle is.' } })] },
        office: { ...flag, description: 'An office annexe on the x1 side.' },
      },
    },
    cutaway: {
      type: 'object',
      required: ['open'],
      additionalProperties: false,
      properties: { open: keyedNumber('How open, 0 to 1, or [time, value] pairs.'), lift: { type: 'number', minimum: 0 }, stagger: { type: 'number', minimum: 0, maximum: 1 }, fade: { type: 'number', minimum: 0, maximum: 1 }, ease },
    },
    fadeWalls: { anyOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: false, properties: { min: { type: 'number', minimum: 0, maximum: 1 }, margin: { type: 'number', minimum: 0 }, amount: keyedNumber('How much walls may fade, 0 to 1, or [time, value] pairs.') } }] },
    captions: { enum: [true, false, 'always'] },
    speed: { type: 'number', exclusiveMinimum: 0 },
    look: {
      description: 'Light and lens: reflections, glow, ambient occlusion, depth of field, grading. true for the defaults.',
      anyOf: [flag, object({ preset: { enum: [...LOOK_NAMES] }, ...Object.fromEntries(Object.entries(LOOK_RANGES).map(([k, [lo, hi]]) => [k, keyedNumber(`${lo} to ${hi}, or [time, value] pairs.`)])) })],
    },
    theme: object(
      {
        colors: object(Object.fromEntries(Object.keys(DEFAULT_COLORS).map((k) => [k, color]))),
        surfaces: object(Object.fromEntries(SURFACE_NAMES.map((k) => [k, object({ map: file, tile: { type: 'number', minimum: 0.01, description: 'Metres a tile of the picture covers.' }, roughness: share, metalness: share, texture: share })]))),
        logo: object({ src: file, aspect: { type: 'number', minimum: 0.01 }, width: { type: 'number', minimum: 0.1 }, trailers: flag }, ['src']),
        vests: flag,
      },
      undefined,
      'Colours, logo and surface materials.',
    ),
    models: {
      type: 'object',
      description: 'Model files by key: tractor, trailer, forklift, agv, person, pallet, case, or a model slot such as node:<id>.',
      additionalProperties: {
        anyOf: [
          text,
          object({ src: { anyOf: [text, { type: 'array', items: text, minItems: 1 }] }, rotateY: num, offset: {}, up: {}, scale: {}, rotation: {}, fit: {}, tint: {}, animation: {}, node: text, hitch: num, steer: names, wheels: names, wheelbase: num, shell: names, reach: num, forks: { anyOf: [text, num] } }, ['src']),
        ],
      },
    },
    yard: { anyOf: [flag, object({ drop: { type: 'number', minimum: 0, maximum: 5 }, depth: { type: 'number', minimum: 20, maximum: 400 }, margin: { type: 'number', minimum: 2, maximum: 400 }, parked: { type: 'number', minimum: 0, maximum: 60 }, surroundings: flag, seed: num })], description: 'A yard at dock height round the building.' },
    interior: object({
      racks: list(object({ ...area, along: { enum: ['x', 'z'] }, levels: { type: 'number', minimum: 1, maximum: 12 }, pitch: { type: 'number', minimum: 0.5, maximum: 10 }, aisle: { type: 'number', minimum: 1, maximum: 20 }, fill: share }, corners)),
      zones: list(object({ kind: { enum: ['staging', 'hatch', 'walkway'] }, ...area }, ['kind', ...corners])),
      stock: list(object({ x: num, z: num, yaw: num, height: { type: 'number', minimum: 0.05, maximum: 5 } }, ['x', 'z'])),
      rails: list(object({ from: pair, to: pair }, ['from', 'to'])),
      columns: { ...pair, description: 'Spacing across x and z, metres.' },
      clear: list(pair, 'Points where no column stands.'),
      seed: num,
    }),
    people: list(object({ action: { enum: ['walk', 'carry', 'push', 'stand', 'work', 'lift'] }, path: { type: 'array', items: pair, minItems: 1 }, facing: { ...num, description: 'Degrees (0 = +X, 90 = +Z), for someone who stays put.' }, start: num, speed: { type: 'number', minimum: 0.05, maximum: 10 }, loop: flag, look: num }, ['path'])),
    loaders: list({ type: 'string' }, 'Outbound docks whose trailers a forklift loads.'),
    xray: keyedNumber('How see-through the trailers are, 0 to 1.'),
    edit: { type: 'array', minItems: 1, items: object({ from: num, to: num, rate: { type: 'number', minimum: 0.01, maximum: 1000, description: 'Simulated seconds a second.' } }, ['from', 'to']), description: 'The finished cut: stretches of simulation time and how fast each plays.' },
  },
};
