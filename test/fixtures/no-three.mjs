// For tests: makes the optional peer three look not installed, so the
// "install three" errors can be checked with the package present.
//   node --import ./test/fixtures/no-three.mjs bin/openflow3d.mjs usd ...
import { register } from 'node:module';

const hook = `export async function resolve(specifier, context, next) {
  if (specifier === 'three' || specifier.startsWith('three/')) {
    const e = new Error("Cannot find package '" + specifier + "' imported from " + context.parentURL);
    e.code = 'ERR_MODULE_NOT_FOUND';
    throw e;
  }
  return next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`);
