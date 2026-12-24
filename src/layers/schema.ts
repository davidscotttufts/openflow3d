/** JSON Schema of the site file (written to schema/ by scripts/gen-scenarios.mjs). */
export const siteJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://davidscotttufts.github.io/openflow3d/schema/site-v1.json',
  title: 'openflow3d site on the earth',
  description: 'Where the plan\'s origin is and which way it faces (docs/layers.md).',
  type: 'object',
  required: ['site', 'lat', 'lon'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    site: { const: 1 },
    name: { type: 'string' },
    lat: { type: 'number', minimum: -89.9, maximum: 89.9, description: 'Latitude of the plan origin, degrees.' },
    lon: { type: 'number', minimum: -180, maximum: 180, description: 'Longitude of the plan origin, degrees.' },
    bearingX: { type: 'number', description: 'Compass bearing of the plan\'s +x axis, degrees clockwise from true north. Default 90.' },
    altitude: { type: 'number', description: 'Floor height above sea level, metres.' },
  },
} as const;
