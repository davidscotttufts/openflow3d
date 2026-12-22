// For tests: makes the optional package node-opcua look not installed, so the
// "install node-opcua" errors can be checked with the package present.
//   node --import ./test/fixtures/no-node-opcua.mjs bin/openflow3d.mjs opcua-browse ...
import { register } from 'node:module';

const hook = `export async function resolve(specifier, context, next) {
  if (specifier === 'node-opcua' || specifier.startsWith('node-opcua/')) {
    const e = new Error("Cannot find package '" + specifier + "' imported from " + context.parentURL);
    e.code = 'ERR_MODULE_NOT_FOUND';
    throw e;
  }
  return next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`);
