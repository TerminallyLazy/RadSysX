import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const elements = new Map();
let send;
const launch = {
  context: { studyInstanceUID: '1.2', scopes: ['study.read', 'report.read', 'audit.read'] },
  viewerRuntime: { featureFlags: { reportPanel: true, auditPanel: true, aiPanel: false, derivedPanel: false } },
};
const browser = { React: {}, __RADSYSX_LAUNCH__: launch };
let refreshes = 0;
const report = { reportId: 'original', updatedAt: 'v1', studyInstanceUID: '1.2', findingsSummary: 'Synthetic findings' };
const workspace = { worklistRow: { studyInstanceUID: '1.2' }, reports: [report] };
vm.runInNewContext(fs.readFileSync(new URL('../dist/radsysx-ohif-extension.js', import.meta.url), 'utf8'), {
  window: browser,
  FormData, fetch: async (url, init) => {
    if (url === '/api/studies/1.2/workspace') {
      refreshes++;
      return Response.json(workspace);
    }
    return send(url, init);
  },
  HTMLElement: class { querySelector() { return null; } },
  customElements: { get: name => elements.get(name), define: (name, value) => elements.set(name, value) },
  document: { body: {}, querySelectorAll: () => [], getElementById: () => null },
  MutationObserver: class { observe() {} },
});
const Panel = elements.get('radsysx-workspace-panel');
const panel = new Panel();
panel.state = { workspace, launch };
panel.render();
assert.match(panel.innerHTML, /readonly>Synthetic findings/);
assert.doesNotMatch(panel.innerHTML, /save-draft|finalize-report|queue-ai|upload-sr|upload-seg/);
launch.context.scopes.push('report.write');
panel.render();
assert.match(panel.innerHTML, /save-draft/);
assert.doesNotMatch(panel.innerHTML, /readonly>/);
const file = new File(['synthetic'], 'private-name.dcm');
panel.querySelector = selector => selector === '#file' ? { files: [file] } : null;
const upload = () => panel.uploadDerived('sr', 'SR', 'file');
launch.viewerRuntime.featureFlags.derivedPanel = true;
launch.viewerRuntime.featureFlags.aiPanel = true;
await panel.queueShadowTriage();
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

panel.setReportDraft({ findings: 'Local <edit>', impression: 'Preserved' });
await panel.refreshWorkspace();
assert.match(panel.innerHTML, /Local &lt;edit&gt;/);
assert.match(panel.innerHTML, /data-unsaved >/);
const remounted = new Panel();
remounted.state = { launch, workspace };
remounted.render();
assert.match(remounted.innerHTML, /Preserved/);
let calls = 0;
send = async (url, { body }) => {
  calls++;
  assert.equal(url, '/api/reports/draft');
  const request = JSON.parse(body);
  assert.equal(request.expectedUpdatedAt, 'v1');
  assert.equal(request.reportId, 'original');
  assert.equal(request.impression, 'Preserved');
  return new Response('private-error', { status: 409 });
};
await Promise.all([panel.saveReport('draft'), panel.saveReport('final')]);
assert.equal(calls, 1);
assert.match(panel.state.error, /changed/);
assert.match(panel.innerHTML, /Preserved/);
workspace.reports = [{ ...report, updatedAt: 'v2', status: 'final' }];
await panel.refreshWorkspace();
await panel.saveReport('draft');
assert.equal(calls, 1, 'never overwrite a different version after refresh');
assert.equal(panel.reportDraft.impression, 'Preserved');
panel.setReportDraft(null);
panel.setReportDraft({ findings: 'Another report', impression: 'Edited' });
send = async (url, { body }) => {
  const request = JSON.parse(body);
  assert.equal(request.reportId, undefined);
  assert.equal(request.expectedUpdatedAt, undefined);
  const saved = { ...report, ...request, reportId: 'new', updatedAt: 'v3' };
  workspace.reports = [saved, ...workspace.reports];
  return Response.json(saved);
};
await panel.saveReport('draft');
assert.equal(panel.state.message, 'Draft report saved.');
assert.equal(panel.reportDraft, undefined);
assert.match(panel.innerHTML, /Another report/);

panel.setReportDraft({ findings: 'Launch private', impression: 'Unsaved' });
browser.__RADSYSX_LAUNCH__ = { ...launch };
panel.render();
assert.match(panel.textContent, /unavailable/);
assert.equal(panel.reportDraft, undefined);
const newPanel = new Panel();
newPanel.state = { launch: browser.__RADSYSX_LAUNCH__, workspace };
newPanel.render();
assert.doesNotMatch(newPanel.innerHTML, /Launch private/);
console.log('Governed viewer permissions, draft conflicts and DICOM receipts passed.');
