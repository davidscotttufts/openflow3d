// isMissingThree / missingThreeMessage: telling a missing three.js from other errors when a drawing entry is loaded with import().
import { describe, expect, it } from 'vitest';
import { THREE_RANGE, isMissingThree, missingThreeMessage } from '../src/core/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');

describe('a missing three.js', () => {
  it('is told apart from other errors, in Node and in browsers', () => {
    const node = Object.assign(new Error("Cannot find package 'three' imported from /app/node_modules/openflow3d/dist/three/view.js"), { code: 'ERR_MODULE_NOT_FOUND' });
    expect(isMissingThree(node)).toBe(true);
    expect(isMissingThree(Object.assign(new Error("Cannot find module 'three/examples/jsm/controls/OrbitControls.js'"), { code: 'MODULE_NOT_FOUND' }))).toBe(true);
    expect(isMissingThree(new TypeError('Failed to resolve module specifier "three". Relative references must start with either "/", "./", or "../".'))).toBe(true);
    expect(isMissingThree(Object.assign(new Error("Cannot find package 'three-gpu-pathtracer' imported from x"), { code: 'ERR_MODULE_NOT_FOUND' }))).toBe(false);
    expect(isMissingThree(new Error('three is not defined'))).toBe(false);
    expect(isMissingThree(undefined)).toBe(false);
    // Firefox and Safari word a bare specifier that doesn't resolve their own way (Firefox in curly quotes).
    expect(isMissingThree(new TypeError('The specifier \u201cthree\u201d was a bare specifier, but was not remapped to anything. Relative module specifiers must start with \u201c./\u201d, \u201c../\u201d or \u201c/\u201d.'))).toBe(true);
    expect(isMissingThree(new TypeError("Module name, 'three' does not resolve to a valid URL."))).toBe(true);
    expect(isMissingThree(new TypeError('The specifier \u201cthree-gpu-pathtracer\u201d was a bare specifier, but was not remapped to anything.'))).toBe(false);
  });

  it('names what needs it and the install command, with the package range', () => {
    expect(THREE_RANGE).toBe(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).peerDependencies.three);
    expect(missingThreeMessage('The 3D view')).toBe(`The 3D view needs three.js, an optional peer dependency that is not installed: npm install "three@${THREE_RANGE}"`);
  });
});
