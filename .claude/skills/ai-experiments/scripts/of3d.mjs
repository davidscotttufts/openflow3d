// Import openflow3d (or a subpath such as "ai") for these helper scripts. Tries, in order:
// the package as seen from this script (the openflow3d repo itself, after `npm run build`),
// then node_modules/openflow3d from the current directory upwards (your own project after
// `npm i openflow3d`), so the skill folder can be copied anywhere, e.g. ~/.claude/skills.
// (Identical copies live in each skill's scripts folder; a test keeps them in step.)
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function openflow3d(sub = '') {
  const spec = sub ? `openflow3d/${sub}` : 'openflow3d';
  try {
    return await import(spec);
  } catch (first) {
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
      const pkg = join(dir, 'node_modules', 'openflow3d', 'package.json');
      if (existsSync(pkg)) {
        const entry = JSON.parse(readFileSync(pkg, 'utf8')).exports?.[sub ? `./${sub}` : '.']?.import;
        if (entry) return import(pathToFileURL(join(dirname(pkg), entry)).href);
      }
      if (dirname(dir) === dir) break;
    }
    throw new Error(`cannot import ${spec} (${first.message}). In the openflow3d repo run \`npm run build\`; in your own project \`npm i openflow3d@latest\`.`);
  }
}
