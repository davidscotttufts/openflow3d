// The JSON Schema of a cinema script, in its own file so a page that runs a
// script doesn't carry it. `validateCinema` (script.ts) checks more than a
// schema can (names in the scenario, overlapping shots); keep the two in step.
import { EASES } from './math.js';
import { QUALITY_NAMES } from './quality.js';

const point = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const aim = { anyOf: [point, { type: 'string', minLength: 1 }], description: 'A point [x, y, z], or the name of something that moves: "node:<id>", "load:<id>", "vehicle:<fleet>/<i>", "truck:<dock id>", "selected".' };
const ease = { enum: [...EASES] };
const keyedNumber = (description: string) => ({ anyOf: [{ type: 'number' }, { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 1 }], description });
const shotBase = {
  start: { type: 'number', description: 'Simulation time the shot starts (seconds).' },
  end: { type: 'number', description: 'Simulation time the shot ends; it then holds its last pose until the next shot.' },
  ease: { ...ease, description: 'How the move is timed. Default "smooth".' },
  transition: { anyOf: [{ const: 'cut' }, { type: 'object', required: ['blend'], additionalProperties: false, properties: { blend: { type: 'number', minimum: 0 }, ease, arc: { type: 'number' } } }], description: 'A cut (default), or a blend from the shot before over some seconds.' },
  fov: keyedNumber('Vertical field of view, degrees.'),
  title: { type: 'string' },
  caption: { type: 'string' },
  fallback: { ...point, description: 'Where to aim when a named target is not there.' },
};
const shot = (kind: string, required: string[], properties: Record<string, unknown>) => ({ type: 'object', required: ['kind', 'start', 'end', ...required], additionalProperties: false, properties: { kind: { const: kind }, ...shotBase, ...properties } });
const num = { type: 'number' };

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
        openings: { type: 'array', items: { type: 'object', required: ['wall', 'at'], additionalProperties: false, properties: { wall: { enum: ['x0', 'x1', 'z0', 'z1'] }, at: num, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 } } } },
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
  },
};
