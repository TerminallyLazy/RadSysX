import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import dcmjs from 'dcmjs';

const study = { resourceType: 'ImagingStudy', id: 'test', identifier: [{ value: 'urn:oid:2.25.123' }] };
const { DicomDict, DicomMetaDictionary } = dcmjs.data;
const dicom = new DicomDict(DicomMetaDictionary.denaturalizeDataset({ TransferSyntaxUID: '1.2.840.10008.1.2.1' }));
dicom.dict = DicomMetaDictionary.denaturalizeDataset({
  StudyInstanceUID: '2.25.123', SeriesInstanceUID: '2.25.456', SOPInstanceUID: '2.25.789', Modality: 'CT',
});
const attachment = { contentType: 'application/dicom', data: Buffer.from(dicom.write()).toString('base64') };
const bundle = resource => ({ resourceType: 'Bundle', entry: [{ resource }] });
const requests = [];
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
const page = {
  '@ohif/core': core,
  URL, URLSearchParams, TextEncoder, TextDecoder, Blob, atob, btoa,
  sessionStorage: { getItem: () => null },
  async fetch(url) {
    const { pathname } = new URL(url);
    requests.push(pathname);
    if (pathname === '/ImagingStudy') return Response.json(bundle(study));
    if (pathname === '/ImagingStudy/test') return Response.json(study);
    if (pathname === '/DocumentReference') return Response.json(bundle({
      resourceType: 'DocumentReference', content: [{ attachment }],
    }));
    throw new Error('Unexpected request');
  },
};
page.window = page.self = page;
for (const name of ['datasource', 'extension']) {
  const script = fs.readFileSync(new URL(`../dist/radsysx-fhir-${name}.js`, import.meta.url), 'utf8');
  vm.runInNewContext(script, page, { filename: name });
}

const [source] = page.__RADSYSX_FHIR_EXTENSION__.getDataSourcesModule();
const pending = source.createDataSource({});
assert.deepEqual([...await pending.initialize({ query: new URLSearchParams({ patient: 'ignored' }) })], ['__fhir_pending__']);
assert.equal((await pending.query.studies.search({})).length, 0);
assert.deepEqual(requests, []);

const api = source.createDataSource({ fhirBaseUrl: 'https://fhir.example', patientId: 'synthetic' });
const [StudyInstanceUID] = await api.initialize({});
assert.equal(StudyInstanceUID, '2.25.123');
await api.retrieve.series.metadata({ StudyInstanceUID });
assert.deepEqual(requests, ['/ImagingStudy', '/ImagingStudy/test', '/DocumentReference']);
assert.equal(instances.length, 1);
assert.equal(instances[0].SeriesInstanceUID, '2.25.456');
assert.equal(instances[0].SOPInstanceUID, '2.25.789');
assert.equal(instances[0].Modality, 'CT');
URL.revokeObjectURL(instances[0].imageId.replace(/^dicomweb:/, ''));
await assert.rejects(api.store.dicom(), /disabled/);
