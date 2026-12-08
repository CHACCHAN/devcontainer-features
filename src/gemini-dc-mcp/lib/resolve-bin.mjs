// Print the absolute path of an npm package's bin entry.
// usage: node resolve-bin.mjs <packageDir> [preferredBinName]
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [pkgDir, preferred] = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));

let rel;
if (typeof pkg.bin === 'string') {
  rel = pkg.bin;
} else if (pkg.bin && typeof pkg.bin === 'object') {
  rel = (preferred && pkg.bin[preferred]) || Object.values(pkg.bin)[0];
}
rel ||= pkg.main || 'index.js';

const abs = resolve(pkgDir, rel);
if (!existsSync(abs)) {
  console.error(`bin not found for ${pkg.name}: ${abs}`);
  process.exit(1);
}
process.stdout.write(abs);
