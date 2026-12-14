// Run after electron-builder on Node 24, before uploading installers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { extractFile, listPackage } = require('@electron/asar');
const { productName, version } = require('../package.json');

const output = path.resolve(process.argv[2] || 'out');
const resources = process.platform === 'darwin'
  ? path.join(output, 'mac-universal', productName + '.app', 'Contents', 'Resources')
  : path.join(output, 'win-unpacked', 'resources');
const archive = path.join(resources, 'app.asar');
const files = [
  'LICENSE', 'desktop/main.js', 'index.html', 'server.js',
  'assets/airport-coordinates.json', 'assets/departure-map.webp',
  'assets/international-destinations.js', 'assets/world-land.geojson',
  'assets/app-icon.icns', 'assets/app-icon.png', 'assets/app-icon.svg'
];
const entries = listPackage(archive).map(name => name.split(path.sep).join('/').replace(/^\//, ''));
assert.deepEqual(entries.sort(), ['assets', 'desktop', 'package.json', ...files].sort());
assert.equal(JSON.parse(extractFile(archive, 'package.json')).version, version);
for (const file of files) {
  assert.ok(extractFile(archive, path.normalize(file)).equals(fs.readFileSync(file)), `Packaged file differs: ${file}`);
}
for (const [source, target] of [
  ['desktop/flyai-runner.js', 'flyai-runner.cjs'],
  ['node_modules/@fly-ai/flyai-cli/dist/flyai-bundle.cjs', 'flyai-bundle.cjs']
]) {
  assert.ok(fs.readFileSync(source).equals(fs.readFileSync(path.join(resources, target))), target);
}
console.log(`Verified FlyWhere ${version} desktop sources and FlyAI resources.`);
