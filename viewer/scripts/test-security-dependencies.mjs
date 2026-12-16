import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ohifBuildFingerprint } from './build-ohif-source.mjs';
import { runtimeAssets } from './viewer-inputs.mjs';

const viewerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const receipt = JSON.parse(fs.readFileSync(path.join(viewerRoot, 'dist', 'radsysx-build.json'), 'utf8'));
assert.equal(receipt.fingerprint, ohifBuildFingerprint(), 'viewer must match the security build inputs');
const sourceRoot = path.join(viewerRoot, '.cache', `ohif-${receipt.commit}`);
const shipped = new Set(fs.readdirSync(path.join(viewerRoot, 'dist'), { recursive: true }));
const upstream = fs.readdirSync(path.join(sourceRoot, 'platform', 'app', 'dist'), { recursive: true });
assert.deepEqual([...shipped].filter(name => name.endsWith('.map')), [], 'keep source maps in the build cache');
for (const name of [...upstream, ...runtimeAssets]) {
  if (!name.endsWith('.map')) assert.ok(shipped.has(name), `missing viewer asset ${name}`);
}
assert.match(receipt.runtimeFingerprint, /^[a-f0-9]{64}$/);
const require = createRequire(path.join(sourceRoot, 'platform', 'app', 'package.json'));
const reactRoot = path.dirname(require.resolve('react/package.json'));
assert.deepEqual(
  fs.readFileSync(path.join(viewerRoot, 'dist', 'react.production.min.js')),
  fs.readFileSync(path.join(reactRoot, 'umd', 'react.production.min.js')),
  'viewer extensions must use the pinned OHIF React build',
);
// OHIF initializes browser language detection before it can render a viewport.
const detector = new (require('i18next-browser-languagedetector'))();
detector.addDetector({ name: 'synthetic', lookup: () => 'en-US' });
const i18n = require('i18next').createInstance();
await i18n.use(detector).init({
  detection: { order: ['synthetic'], caches: [] },
  resources: { 'en-US': { translation: { local: 'Local files' } } },
});
assert.equal(i18n.t('local'), 'Local files');
const queryString = (await import(require.resolve('query-string'))).default;
assert.equal(queryString.parse('name=synthetic%20value').name, 'synthetic value');
assert.equal(queryString.parse('path=%2Fviewer%2Flocal').path, '/viewer/local');
assert.equal(queryString.stringify({ name: 'synthetic value' }), 'name=synthetic%20value');

const coreRequire = createRequire(path.join(sourceRoot, 'platform', 'core', 'package.json'));
const validatorPath = coreRequire.resolve('validate.js');
// Run the published CVE-2020-26308 input in a child so a regression cannot hang CI.
const validation = spawnSync(process.execPath, ['--input-type=commonjs', '-e', `
  const assert = require('node:assert/strict');
  const validate = require(${JSON.stringify(validatorPath)});
  assert.equal(validate.single('person@example.com', { email: true }), undefined);
  const bad = 'name@[192.168.168.1:80' + '\\\\a'.repeat(10000);
  assert.ok(validate.single(bad, { email: true }));
  assert.ok(validate({ count: 'bad' }, { count: { numericality: true } }));
`], { timeout: 5000, encoding: 'utf8' });
assert.equal(validation.status, 0, validation.stderr || validation.error?.message);

assert.ok(!fs.existsSync(path.join(viewerRoot, 'dist', 'oidc-client.min.js')), 'retired prebundled OIDC client must not ship');
assert.ok(fs.existsSync(path.join(viewerRoot, 'dist', 'oidc-client-ts.min.js')));
const index = fs.readFileSync(path.join(viewerRoot, 'dist', 'index.html'), 'utf8');
assert.ok(index.includes('resolveViewerBasePath'), 'minification must not remove the deployment base bootstrap');
assert.ok(!/window\.PUBLIC_URL\s*=\s*["']\/["']/.test(index), 'no later assignment may reset the viewer base');
assert.ok(!index.includes('radsysx-fhir-datasource.js'), 'only the SMART entry should load the FHIR bundle');
const app = [...shipped].find(name => /^app\.bundle\..+\.js$/.test(name));
assert.ok(app, 'missing pinned OHIF app entry');
assert.match(fs.readFileSync(path.join(viewerRoot, 'dist', app), 'utf8'), /__RADSYSX_FHIR_EXTENSION__\??\.registerCore\(/);
await import('./test-workspace.mjs');
await import('./test-fhir-datasource.mjs');
console.log('Security dependency compatibility and build provenance checks passed.');
