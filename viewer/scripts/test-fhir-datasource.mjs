import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import dcmjs from 'dcmjs';

const study = {
  resourceType: 'ImagingStudy', id: 'test', identifier: [{ value: 'urn:oid:2.25.123' }],
  subject: { reference: 'Patient/synthetic' },
};
const { DicomDict, DicomMetaDictionary } = dcmjs.data;
function part10(uid) {
  const dicom = new DicomDict(DicomMetaDictionary.denaturalizeDataset({ TransferSyntaxUID: '1.2.840.10008.1.2.1' }));
  dicom.dict = DicomMetaDictionary.denaturalizeDataset({
    StudyInstanceUID: uid, SeriesInstanceUID: '2.25.456', SOPInstanceUID: '2.25.789', Modality: 'CT',
    NumberOfFrames: 2,
  });
  return Buffer.from(dicom.write()).toString('base64');
}

const bundle = (...resources) => ({ resourceType: 'Bundle', entry: resources.map(resource => ({ resource })) });
const requests = [];
const clock = { now: () => Date.now() };
const instances = [];
const core = {
  DicomMetadataStore: {
    addStudy() {}, getStudy: () => ({}), addSeriesMetadata() {},
    addInstances: values => instances.push(...values),
  },
  IWebApiDataSource: { create: api => api },
  classes: { MetadataProvider: { addImageIdToUIDs() {} } },
  utils: { addAccessors: value => value },
};
const storage = new Map();
const viewer = 'https://viewer.example/viewer/fhir-viewer';
const issuer = 'https://fhir.example/r4';
const page = {
  __RADSYSX_FHIR_VIEWER__: true,
  document: { currentScript: { src: 'https://viewer.example/viewer/radsysx-fhir-extension.js?v=1' } },
  URL, URLSearchParams, TextEncoder, TextDecoder, Blob, atob, btoa, crypto, AbortController, Date: clock,
  location: new URL(viewer),
  history: { replaceState: (_, __, url) => { page.location = new URL(url, viewer); } },
  sessionStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  },
  async fetch(input, options) {
    const { origin, pathname, searchParams } = new URL(input);
    requests.push({ origin, pathname, options });
    if (pathname === '/r4/.well-known/smart-configuration') return Response.json({
      authorization_endpoint: 'https://login.example/authorize',
      token_endpoint: 'https://login.example/token',
    });
    if (pathname === '/token') return Response.json({
      token_type: 'Bearer', access_token: 'synthetic', expires_in: 600, patient: 'synthetic',
      refresh_token: 'never-retain', id_token: 'never-retain',
    });
    if (pathname === '/r4/Patient/synthetic') return Response.json({ resourceType: 'Patient', id: 'synthetic' });
    if (pathname === '/r4/ImagingStudy' && searchParams.get('patient') === 'synthetic') {
      return Response.json(bundle(study, { resourceType: 'OperationOutcome' }, {
        ...study, subject: { reference: 'Patient/different' }, identifier: [{ value: 'urn:oid:2.25.888' }],
      }));
    }
    if (pathname === '/r4/ImagingStudy/test') return Response.json(study);
    if (pathname === '/r4/DocumentReference') return Response.json(bundle({
      resourceType: 'DocumentReference',
      content: [
        { attachment: { url: 'https://unrelated.example/file' } },
        { attachment: { contentType: 'application/dicom', data: part10('2.25.987') } },
        { attachment: { url: 'Binary/test' } },
      ],
    }));
    if (pathname === '/r4/Binary/test' || pathname === '/api/dicom/files/sample') {
      return Response.json({ resourceType: 'Binary', contentType: 'application/dicom', data: part10('2.25.123') });
    }
    throw new Error('Unexpected request');
  },
};
page.window = page.self = page;
for (const name of ['datasource', 'extension']) {
  const script = fs.readFileSync(new URL(`../dist/radsysx-fhir-${name}.js`, import.meta.url), 'utf8');
  vm.runInNewContext(script, page, { filename: name });
}

page.__RADSYSX_FHIR_EXTENSION__.registerCore(core);
await page.__RADSYSX_FHIR_EXTENSION__.preRegistration();
const [source] = page.__RADSYSX_FHIR_EXTENSION__.getDataSourcesModule();
const pending = source.createDataSource({});
const init = async (api, params = {}) => [...await api.initialize({ query: new URLSearchParams(params) })];
const placeholder = ['__fhir_pending__'];
assert.deepEqual(await init(pending, { patient: 'ignored' }), placeholder);
assert.equal((await pending.query.studies.search({})).length, 0);
assert.deepEqual(requests, []);

const launch = { iss: issuer, launch: 'opaque', client_id: 'test' };
assert.deepEqual(await init(pending, launch), placeholder);
const redirect = new URL(page.location.href);
assert.equal(redirect.origin, 'https://login.example');
assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
const callback = { code: 'once', state: redirect.searchParams.get('state') };
page.location = new URL(viewer + '?' + new URLSearchParams(callback));
const api = source.createDataSource({});
const [[StudyInstanceUID], duplicate] = await Promise.all([init(api, callback), init(api, callback)]);
assert.deepEqual(duplicate, [StudyInstanceUID]);
assert.equal(StudyInstanceUID, '2.25.123');
assert.equal(page.location.href, viewer);
const verifier = new URLSearchParams(requests[1].options.body).get('code_verifier');
assert.equal(createHash('sha256').update(verifier).digest('base64url'), redirect.searchParams.get('code_challenge'));
assert.ok(![...storage.values()].join('').includes('never-retain'));
assert.deepEqual([...pending.getStudyInstanceUIDs()], placeholder);
assert.equal((await pending.query.studies.search({})).length, 0);
assert.equal((await api.query.studies.search({})).length, 1);
assert.equal((await api.query.studies.search({ studyInstanceUid: 'unknown' })).length, 0);

await api.retrieve.series.metadata({ StudyInstanceUID: 'unknown' });
await Promise.all([1, 2].map(() => api.retrieve.series.metadata({ StudyInstanceUID })));
assert.deepEqual(requests.slice(2).map(item => item.pathname), [
  '/r4/ImagingStudy', '/r4/Patient/synthetic', '/r4/ImagingStudy/test', '/r4/DocumentReference', '/r4/Binary/test',
]);
for (const { origin, options } of requests.slice(2)) {
  assert.equal(origin, 'https://fhir.example');
  assert.equal(options.headers.Authorization, 'Bearer synthetic');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
}
assert.equal(instances.length, 1);
assert.equal(instances[0].SeriesInstanceUID, '2.25.456');
assert.equal(instances[0].SOPInstanceUID, '2.25.789');
assert.equal(instances[0].Modality, 'CT');
const frames = api.getImageIdsForDisplaySet({ images: instances });
assert.deepEqual([...frames], [1, 2].map(n => instances[0].imageId + '?frame=' + n));
assert.equal(api.getImageIdsForDisplaySet({ images: [{ NumberOfFrames: 1e10 }] }).length, 0);
const blobUrl = instances[0].imageId.replace(/^wadouri:/, '');
assert.match(blobUrl, /^blob:/);
api.deleteStudyMetadataPromise(StudyInstanceUID);
await assert.rejects(fetch(blobUrl));
await assert.rejects(api.store.dicom(), /disabled/);

const resumed = source.createDataSource({ fhirBaseUrl: issuer + '/' });
study.series = [{
  uid: '2.25.456', modality: { code: 'CT' },
  instance: [
    { uid: '2.25.789', extension: [{ url: 'gridfsFileId', valueString: 'sample' }] },
    { uid: '2.25.1234' },
  ],
}];
assert.deepEqual(await init(resumed), [StudyInstanceUID]);
await resumed.retrieve.series.metadata({ StudyInstanceUID });
assert.equal(requests.at(-1).pathname, '/api/dicom/files/sample');
assert.equal(instances.length, 3);
assert.match(instances[1].imageId, /^wadouri:blob:/);
assert.equal(instances[2].imageId, 'dicomweb:' + issuer + '/studies/2.25.123/series/2.25.456/instances/2.25.1234');
const previous = instances[1].imageId.slice('wadouri:'.length);
const count = requests.length;
clock.now = () => Date.now() + 601000;
assert.deepEqual(await init(resumed), placeholder);
await assert.rejects(fetch(previous));
assert.equal(storage.size, 0);
assert.deepEqual(await init(resumed, { ...launch, iss: 'https://other.example' }), placeholder);
assert.deepEqual(await init(resumed, { iss: 'https://other.example' }), placeholder);
assert.deepEqual(await init(resumed, callback), placeholder);
assert.deepEqual(await init(pending, { ...launch, iss: 'http://remote.example' }), placeholder);
assert.deepEqual(await init(resumed), placeholder);
assert.equal(requests.length, count);
assert.equal(storage.size, 0);
