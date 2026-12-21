// The JSON Schema of a cameras file (schema/cameras-v1.json, written by
// `npm run scenarios`). `validateCameras` (validate.ts) checks more than a
// schema can (equipment ids in the scenario, PTZ limits, lenses that fold
// back); keep the two in step.
const filled = { type: 'string', minLength: 1 };
const num = { type: 'number' };
const metres = { type: 'number', exclusiveMinimum: 0 };
const point = { type: 'array', items: num, minItems: 3, maxItems: 3, description: '[x, y, z] in metres, y up.' };
const floor = { type: 'array', items: num, minItems: 2, maxItems: 2, description: '[x, z] in metres.' };
const pair = (description: string, min: number, max: number) => ({ type: 'array', items: { type: 'number', minimum: min, maximum: max }, minItems: 2, maxItems: 2, description });
const closed = (required: string[], properties: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ type: 'object', required, additionalProperties: false, ...more, properties });
const coef = { type: 'number', minimum: -100, maximum: 100 };

const lens = closed([], {
  fov: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 180, description: 'Vertical field of view, degrees. Give this or fx and fy.' },
  fx: { ...metres, description: 'Focal length across, pixels.' },
  fy: { ...metres, description: 'Focal length down, pixels.' },
  cx: { type: 'number', minimum: 0, description: 'Principal point across, pixels. Default: width / 2.' },
  cy: { type: 'number', minimum: 0, description: 'Principal point down, pixels. Default: height / 2.' },
  width: { type: 'integer', minimum: 1, maximum: 16384, description: 'Picture width, pixels. Default 1920.' },
  height: { type: 'integer', minimum: 1, maximum: 16384, description: 'Picture height, pixels. Default 1080.' },
  near: { ...metres, description: 'Nearest distance drawn, metres. Default 0.1.' },
  distortion: {
    description: "Lens distortion in OpenCV's models: brown (k1, k2, k3, p1, p2) or fisheye (k1 to k4).",
    oneOf: [closed(['model'], { model: { const: 'brown' }, k1: coef, k2: coef, k3: coef, p1: coef, p2: coef }), closed(['model'], { model: { const: 'fisheye' }, k1: coef, k2: coef, k3: coef, k4: coef })],
  },
}, { description: 'Default: 60° vertical field of view on 1920 × 1080.' });

const mount = {
  description: 'How it is held. Default { "type": "fixed" }.',
  oneOf: [
    closed(['type'], { type: { const: 'fixed' } }),
    closed(['type'], { type: { const: 'ptz' }, pan: pair('[min, max] degrees.', -360, 360), tilt: pair('[min, max] degrees.', -90, 90), zoom: pair('[min, max]; 1 is the lens as given.', 0.01, 1000) }),
    closed(['type', 'to'], { type: { const: 'attached' }, to: { ...filled, description: 'A node id, <fleet>/<vehicle>, <aisle>/lift/<n> or <aisle>/shuttle/<level>.' }, offset: { ...point, description: "Where it sits in the equipment's frame: x ahead, y up, z to the right." } }),
  ],
};

const camera = closed(['id', 'kind'], {
  id: { ...filled, pattern: '^[^/]+$' },
  name: { type: 'string' },
  kind: { enum: ['security', 'tracking', 'inspection', 'other'] },
  position: { ...point, description: 'Where the camera is. Not for an attached camera.' },
  target: { ...point, description: 'A point it looks at. Give this or pan and tilt.' },
  pan: { type: 'number', minimum: -360, maximum: 360, description: 'Degrees from +x toward +z. Default 0.' },
  tilt: { type: 'number', minimum: -90, maximum: 90, description: 'Degrees up from level. Default 0.' },
  roll: { type: 'number', minimum: -180, maximum: 180, description: 'Degrees, clockwise as seen from behind. Default 0.' },
  lens,
  mount,
  range: { ...metres, description: 'Furthest it can usefully see, metres, for coverage. Default 30.' },
  stream: { ...filled, description: 'Where its live picture comes from: whep:<url>, hls:<url>, mjpeg:<url> or file:<url>, or an id the host resolves. Never a password or token (the host supplies those at run time).' },
  alignment: closed([], {
    points: { type: 'array', minItems: 1, items: closed(['image', 'world'], { image: { type: 'array', items: num, minItems: 2, maxItems: 2, description: '[u, v] pixels in the picture as delivered.' }, world: point }), description: 'The clicked point pairs the pose was solved from.' },
    error: { type: 'number', minimum: 0, description: 'Root-mean-square reprojection error, pixels.' },
    lens: { enum: ['spec', 'checkerboard'], description: 'Where the lens came from.' },
    delay: { type: 'number', minimum: -86400, maximum: 86400, description: 'Seconds the picture runs behind the plant. Default 0.' },
    at: { type: 'string', description: 'When it was lined up (ISO 8601).' },
  }, { description: 'How the camera was lined up with its real picture; the solved pose and lens are in the camera itself.' }),
  sensitive: { type: 'boolean', description: 'Left out of exports, page bundles, shared sessions and assistant answers unless the host turns them on. Default: true for security cameras.' },
  zone: { ...filled, description: 'Id of a zone in this file.' },
});

export const camerasJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/cameras-v1.json',
  title: 'openflow3d cameras',
  description: "A site's cameras, kept beside the scenario: where each is, which way it looks, its lens and mount. Experimental (v1.x). Distances in metres, angles in degrees.",
  ...closed(['cameras', 'list'], {
    $schema: { type: 'string' },
    cameras: { const: 1 },
    scenario: { type: 'string', description: 'Name of the scenario it belongs to.' },
    list: { type: 'array', items: camera },
    zones: { type: 'array', items: closed(['id', 'polygon'], { id: filled, name: { type: 'string' }, polygon: { type: 'array', items: floor, minItems: 3 } }), description: 'Areas of the floor, for coverage and filtering.' },
    occluders: {
      type: 'array',
      description: 'Walls and boxes not in the scenario that block the view.',
      items: {
        oneOf: [
          closed(['type', 'from', 'to', 'height'], { type: { const: 'wall' }, id: filled, from: floor, to: floor, height: metres, thickness: { ...metres, description: 'Default 0.2.' } }),
          closed(['type', 'centre', 'size'], { type: { const: 'box' }, id: filled, centre: floor, size: { type: 'array', items: metres, minItems: 3, maxItems: 3, description: '[length, width, height], metres.' }, yaw: { type: 'number', description: 'Degrees. Default 0.' }, base: { type: 'number', minimum: 0, description: 'Height of its underside. Default 0.' } }),
        ],
      },
    },
  }),
};
