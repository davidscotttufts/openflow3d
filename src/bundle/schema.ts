// The JSON Schema of a bundle file. `checkBundle` (format.ts) checks the same
// shape and more (sizes in bytes, names listed once); keep the two in step.
import { BUNDLE_FILE_KINDS, BUNDLE_FORMAT, BUNDLE_LIMITS } from './format.js';

const b64url = (description: string) => ({ type: 'string', pattern: '^[A-Za-z0-9_-]*$', description });
const text = { type: 'string', maxLength: BUNDLE_LIMITS.maxText };
const closed = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', required, additionalProperties: false, properties });

export const bundleJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/bundle-v1.json',
  title: 'openflow3d model bundle',
  description:
    'Model files (scenario, operations, assets list) with who made them, a SHA-256 digest of each, an Ed25519 signature, and optionally the files encrypted with AES-256-GCM. The metadata is never encrypted. Experimental (v1.x). See docs/bundles.md.',
  ...closed(['format', 'meta', 'payload', 'signature'], {
    $schema: { type: 'string' },
    format: { const: BUNDLE_FORMAT },
    meta: closed(['title', 'created', 'engine', 'files'], {
      title: text,
      author: text,
      version: { ...text, description: 'The model\'s own version.' },
      created: { type: 'string', maxLength: 40, description: 'ISO 8601 date and time.' },
      engine: { type: 'string', maxLength: 40, description: 'The openflow3d version that made it.' },
      files: {
        type: 'array',
        minItems: 1,
        maxItems: BUNDLE_LIMITS.maxFiles,
        items: closed(['name', 'kind', 'chars', 'sha256'], {
          name: { type: 'string', pattern: '^[A-Za-z0-9._-][A-Za-z0-9._/-]{0,199}$' },
          kind: { enum: [...BUNDLE_FILE_KINDS] },
          chars: { type: 'integer', minimum: 0, maximum: BUNDLE_LIMITS.maxFileChars },
          sha256: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of the content\'s UTF-8 bytes.' },
        }),
      },
    }),
    payload: {
      oneOf: [
        closed(['encryption', 'files'], {
          encryption: { const: 'none' },
          files: { type: 'object', additionalProperties: { type: 'string' }, description: 'name: content.' },
        }),
        closed(['encryption', 'keyFrom', 'iv', 'data'], {
          encryption: { const: 'aes-256-gcm' },
          keyFrom: { enum: ['key', 'passphrase'] },
          kdf: closed(['name', 'iterations', 'salt'], {
            name: { const: 'PBKDF2-SHA256' },
            iterations: { type: 'integer', minimum: BUNDLE_LIMITS.minIterations, maximum: BUNDLE_LIMITS.maxIterations },
            salt: b64url('16 bytes.'),
          }),
          iv: b64url('12 bytes.'),
          data: b64url('The encrypted JSON {"files": {name: content}} with its 16-byte tag; the additional data is the format and metadata.'),
        }),
      ],
    },
    signature: closed(['algorithm', 'keyId', 'publicKey', 'value'], {
      algorithm: { const: 'Ed25519' },
      keyId: { type: 'string', pattern: '^[0-9a-f]{16}$', description: 'First 16 hex digits of SHA-256 of the public key.' },
      publicKey: b64url('32 bytes.'),
      value: b64url('64 bytes: the signature over "openflow3d bundle signature v1\\n" followed by the canonical JSON of format, meta and payload (keys sorted, no white space).'),
    }),
  }),
};
