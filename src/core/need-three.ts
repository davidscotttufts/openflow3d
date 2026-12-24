/**
 * For apps that load a drawing entry point (openflow3d/three and the others
 * that import three.js, an optional peer) with `import()`: tell a missing
 * three.js from other errors, and say how to install it. A static import of
 * such an entry fails in the runtime or bundler before openflow3d code runs,
 * so openflow3d can't word that message itself.
 */

/** The three.js versions openflow3d supports (its peerDependencies range). */
export const THREE_RANGE = '>=0.167.0';

/** True when `e` is the runtime failing to find the package three itself (not three-gpu-pathtracer or another package). */
export function isMissingThree(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown } | null;
  const code = x?.code;
  const msg = String(x?.message ?? '');
  const notFound = code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Failed to resolve module specifier|Failed to fetch dynamically imported module|Cannot find (?:package|module)/.test(msg);
  return notFound && /['"]three(?:\/[^'"]*)?['"]/.test(msg);
}

/** The message to show: what needs three.js and the command that installs it. */
export function missingThreeMessage(what = 'This part of openflow3d'): string {
  return `${what} needs three.js, an optional peer dependency that is not installed: npm install "three@${THREE_RANGE}"`;
}
