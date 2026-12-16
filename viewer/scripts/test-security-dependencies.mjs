import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ohifBuildFingerprint } from './build-ohif-source.mjs';

const viewerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const receipt = JSON.parse(fs.readFileSync(path.join(viewerRoot, 'dist', 'radsysx-build.json'), 'utf8'));
assert.equal(receipt.fingerprint, ohifBuildFingerprint(), 'viewer must match the security build inputs');
const sourceRoot = path.join(viewerRoot, '.cache', `ohif-${receipt.commit}`);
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
const elements = new Map();
let send;
const launch = {
  context: { studyInstanceUID: '1.2', scopes: ['study.read', 'report.read', 'audit.read'] },
  viewerRuntime: { featureFlags: { reportPanel: true, auditPanel: true, aiPanel: false, derivedPanel: false } },
};
vm.runInNewContext(fs.readFileSync(path.join(viewerRoot, 'dist', 'radsysx-ohif-extension.js'), 'utf8'), {
  window: { React: {}, __RADSYSX_LAUNCH__: launch },
  FormData, fetch: (...args) => send(...args),
  HTMLElement: class { querySelector() { return null; } },
  customElements: { get: name => elements.get(name), define: (name, value) => elements.set(name, value) },
  document: { body: {}, querySelectorAll: () => [] },
  MutationObserver: class { observe() {} },
});
const Panel = elements.get('radsysx-workspace-panel');
const panel = new Panel();
panel.state = { draftFindings: 'Synthetic findings' };
panel.render();
assert.match(panel.innerHTML, /readonly>Synthetic findings/);
assert.doesNotMatch(panel.innerHTML, /save-draft|finalize-report|queue-ai|upload-sr|upload-seg/);
launch.context.scopes.push('report.write');
panel.render();
assert.match(panel.innerHTML, /save-draft/);
assert.doesNotMatch(panel.innerHTML, /readonly>/);
const file = new File(['synthetic'], 'private-name.dcm');
panel.querySelector = selector => selector === '#file' ? { files: [file] } : null;
let refreshes = 0;
panel.refreshWorkspace = async () => { refreshes++; };
const upload = () => panel.uploadDerived('sr', 'SR', 'file');
launch.viewerRuntime.featureFlags.derivedPanel = true;
await upload();
assert.equal(panel.state.error, undefined);
launch.context.scopes.push('derived.write');
for (const response of [
  new Response('private-error', { status: 502 }),
  new Response('private-error', { status: 422 }),
  new Response('private-error', { status: 503 }),
  Response.json({ result: { stored: [] } }),
  new Response('private-error'),
]) {
  send = async () => response;
  await upload();
  assert.ok(panel.state.error);
  assert.doesNotMatch(panel.state.error, /private/);
  assert.equal(panel.state.message, null);
  assert.equal(refreshes, 0);
}
for (const warnings of [[], ['private-warning']]) {
  send = async (url, options) => {
    assert.equal(url, '/api/derived-results/stow');
    assert.equal(options.body.get('files').name, 'derived.dcm');
    return Response.json({ result: { stored: ['synthetic'], warnings } });
  };
  await upload();
  assert.equal(panel.state.error, null);
  assert.match(panel.state.message, warnings.length ? /warning/ : /confirmed/);
  assert.doesNotMatch(panel.state.message, /private/);
}
assert.equal(refreshes, 2);
console.log('Security dependency compatibility and build provenance checks passed.');
