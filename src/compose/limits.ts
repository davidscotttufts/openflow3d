/**
 * The most a site may expand to, so a mistake (a fragment used inside itself
 * through another, a typo that places a fragment a thousand times) is an
 * error rather than a run out of memory.
 */
export const COMPOSE_LIMITS = {
  /** Fragments inside fragments: the site is level 0, the fragments it places level 1. */
  maxDepth: 16,
  /** Fragments placed in all, counting every level. */
  maxInstances: 10_000,
  /** Nodes in the composed scenario. */
  maxNodes: 100_000,
  /** Fragments in a site's `fragments`. */
  maxFragments: 1_000,
} as const;

/** The default tolerance of joined ports. */
export const DEFAULT_TOLERANCE = { gap: 0.01, angle: 1 } as const;
