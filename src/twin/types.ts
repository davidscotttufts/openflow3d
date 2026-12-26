// The twin artifact's type ids: the ids an OpenWOP host gives the artifact
// kind whose payload is a scene (`{ scenario, title?, view?, models?, files? }`),
// read by openwop-viewer.js. No imports, so any page or backend can use them.

/**
 * The host type ids of a twin artifact (experimental): the current id first,
 * then the legacy `canvas.twin3d`, still accepted.
 */
export const TWIN_ARTIFACT_TYPES = ['community.openflow3d.canvas.twin3d', 'canvas.twin3d'] as const;

/** A twin artifact type id. */
export type TwinArtifactType = (typeof TWIN_ARTIFACT_TYPES)[number];

/** The current twin artifact type id: `community.openflow3d.canvas.twin3d`. */
export const TWIN_ARTIFACT_TYPE: TwinArtifactType = TWIN_ARTIFACT_TYPES[0];

/** Whether `type` is a twin artifact type id, the current one or the legacy one. */
export const isTwinArtifactType = (type: unknown): type is TwinArtifactType => typeof type === 'string' && (TWIN_ARTIFACT_TYPES as readonly string[]).includes(type);

/** Base64 that a browser's atob decodes (internal): whole groups of four, then 2 or 3 characters with or without their padding, with the ASCII white space atob ignores anywhere (line-wrapped base64, as the `base64` command writes). Empty is checked apart. */
export const BASE64_PATTERN = '^[\\t\\n\\f\\r ]*(?:(?:[A-Za-z0-9+/][\\t\\n\\f\\r ]*){4})*(?:(?:[A-Za-z0-9+/][\\t\\n\\f\\r ]*){2}(?:=[\\t\\n\\f\\r ]*=[\\t\\n\\f\\r ]*)?|(?:[A-Za-z0-9+/][\\t\\n\\f\\r ]*){3}(?:=[\\t\\n\\f\\r ]*)?)?$';
