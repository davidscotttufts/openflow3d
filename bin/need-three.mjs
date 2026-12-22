// Load a part of the library that needs three.js, the optional peer: without three installed,
// say so and how to install it, in place of Node's "Cannot find package 'three'".
import { readFileSync } from 'node:fs';

/** The three versions openflow3d supports: the peerDependencies range in its package.json. */
export const THREE_RANGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).peerDependencies.three;

/** True when `e` is Node failing to find the package three itself (not three-gpu-pathtracer or another). */
export function isMissingThree(e) {
  return (e?.code === 'ERR_MODULE_NOT_FOUND' || e?.code === 'MODULE_NOT_FOUND') && /Cannot find (?:package|module) ['"]three(?:\/[^'"]*)?['"]/.test(String(e?.message));
}

/**
 * `load()`, or `fail` with an install hint when three is not installed.
 * @template T
 * @param {string} what           the command, such as "openflow3d usd"
 * @param {() => Promise<T>} load the import
 * @param {(msg: string) => never} fail print and exit 1
 * @returns {Promise<T>}
 */
export async function importNeedingThree(what, load, fail) {
  try {
    return await load();
  } catch (e) {
    if (isMissingThree(e)) fail(`${what} needs three.js, an optional peer dependency that is not installed: npm install "three@${THREE_RANGE}"`);
    throw e;
  }
}
