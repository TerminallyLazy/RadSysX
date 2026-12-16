import OHIF, { DicomMetadataStore, IWebApiDataSource } from '@ohif/core';
import {
  fetchPatient,
  fetchImagingStudies,
  fetchImagingStudyById,
  fetchDocumentReferences,
  validId,
} from './fhirClient';
import { imagingStudyToStudySummary, extractSeriesMetadata } from './fhirToOhif';
import { loadDicomFromAttachment } from './dicomLoader';
import { smartContext } from './smartAuth';

export const PLACEHOLDER_STUDY_UID = '__fhir_pending__';

function wrapSequences(dataset) {
  for (const [key, items] of Object.entries(dataset)) {
    if (key.endsWith('Sequence') && Array.isArray(items)) {
      items.forEach(wrapSequences);
      dataset[key] = OHIF.utils.addAccessors(items);
    }
  }
  return dataset;
}

function uid(value) {
  return typeof value === 'string' && value.length <= 64 && /^\d+(?:\.\d+)+$/.test(value);
}

function belongsToPatient(resource, context) {
  const subject = resource?.subject?.reference;
  return (!subject && resource.resourceType === 'DocumentReference') ||
    subject === `Patient/${context.patient}` || subject === `${context.base}/Patient/${context.patient}`;
}

function frameId({ instance, frame }) {
  const id = instance.url || instance.imageId;
  if (!id || !(instance.NumberOfFrames > 1)) return id;
  const base = id.split(/[?&]frame=/)[0];
  return `${base}${base.includes('?') ? '&' : '?'}frame=${frame ?? 1}`;
}

function release(entry) {
  entry.controller.abort();
  for (const url of entry.urls) URL.revokeObjectURL(url);
  entry.urls.clear();
}

async function attachmentInstance(context, attachment, entry, expected) {
  const { bytes, metadata } = await loadDicomFromAttachment(context, attachment);
  context.signal.throwIfAborted();
  const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = metadata;
  if (StudyInstanceUID !== entry.summary.StudyInstanceUID || !uid(SeriesInstanceUID) || !uid(SOPInstanceUID) ||
      (expected && (SeriesInstanceUID !== expected.SeriesInstanceUID || SOPInstanceUID !== expected.SOPInstanceUID))) {
    throw new Error('The DICOM instance does not match the discovered study.');
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/dicom' }));
  entry.urls.add(url);
  const imageId = 'wadouri:' + url;
  return { ...expected, ...wrapSequences(metadata), imageId, url: imageId };
}

async function loadSeries(context, entry, madeInClient, notify) {
  const { summary, resource } = entry;
  const { StudyInstanceUID } = summary;
  let study = resource;
  if (!study.series?.length && validId(study.id)) {
    try {
      const full = await fetchImagingStudyById(context, study.id);
      if (full?.resourceType === 'ImagingStudy' && full.id === study.id && belongsToPatient(full, context) &&
          imagingStudyToStudySummary(full, '').StudyInstanceUID === StudyInstanceUID) study = full;
    } catch {
      context.signal.throwIfAborted();
      // A server can support search and DocumentReference without individual ImagingStudy reads.
    }
  }

  const { seriesList, instancesBySeriesUID } = extractSeriesMetadata(study, StudyInstanceUID);
  const series = new Map(seriesList.map(item => [item.SeriesInstanceUID, item]));
  const tasks = [];
  for (const instances of instancesBySeriesUID.values()) {
    for (const instance of instances) {
      const { SeriesInstanceUID, SOPInstanceUID, gridfsFileId } = instance;
      if (!uid(SeriesInstanceUID) || !uid(SOPInstanceUID)) continue;
      if (gridfsFileId) {
        if (!validId(gridfsFileId)) continue;
        tasks.push(() => attachmentInstance(context, { url: '/api/dicom/files/' + gridfsFileId }, entry, instance));
      } else {
        const imageId = `dicomweb:${context.base}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/instances/${SOPInstanceUID}`;
        tasks.push(() => ({ ...instance, imageId, url: imageId }));
      }
    }
  }

  if (!tasks.length) {
    const docs = await fetchDocumentReferences(context, study.id);
    for (const { resource: doc } of docs.entry || []) {
      if (doc?.resourceType !== 'DocumentReference' || !belongsToPatient(doc, context)) continue;
      for (const { attachment } of doc.content || []) {
        if (attachment) tasks.push(() => attachmentInstance(context, attachment, entry));
      }
    }
  }

  const grouped = new Map();
  const seen = new Set();
  let skipped = false;
  // Bound simultaneous downloads and parsing while preserving series order.
  for (let i = 0; i < tasks.length; i += 6) {
    context.signal.throwIfAborted();
    const results = await Promise.allSettled(tasks.slice(i, i + 6).map(load => load()));
    context.signal.throwIfAborted();
    for (const result of results) {
      if (result.status === 'rejected') {
        skipped = true;
        continue;
      }
      const instance = result.value;
      const { SeriesInstanceUID, SOPInstanceUID, SeriesDescription, SeriesNumber, Modality } = instance;
      if (seen.has(SOPInstanceUID)) {
        const url = instance.imageId.slice('wadouri:'.length);
        if (entry.urls.delete(url)) URL.revokeObjectURL(url);
        continue;
      }
      seen.add(SOPInstanceUID);
      if (!series.has(SeriesInstanceUID)) {
        series.set(SeriesInstanceUID, { StudyInstanceUID, SeriesInstanceUID, SeriesDescription, SeriesNumber, Modality });
      }
      if (!grouped.has(SeriesInstanceUID)) grouped.set(SeriesInstanceUID, []);
      grouped.get(SeriesInstanceUID).push(instance);
    }
  }
  if (skipped) notify('Some DICOM files were unavailable or did not match this study.');
  if (!grouped.size) {
    entry.loading = undefined;
    return;
  }
  DicomMetadataStore.addSeriesMetadata([...grouped.keys()].map(id => series.get(id)), madeInClient);
  for (const [SeriesInstanceUID, instances] of grouped) {
    for (const instance of instances) {
      OHIF.classes.MetadataProvider.addImageIdToUIDs(instance.imageId, {
        StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID: instance.SOPInstanceUID,
      });
    }
    DicomMetadataStore.addInstances(instances, madeInClient);
  }
  const stored = DicomMetadataStore.getStudy(StudyInstanceUID, madeInClient);
  if (stored) stored.isLoaded = true;
}

export function createFhirApi(config = {}, servicesManager) {
  const notify = message => servicesManager?.services?.uiNotificationService?.show({
    title: 'SMART on FHIR', message, type: 'error', duration: 10000,
  });
  const studies = new Map();
  let session;
  let context;
  let patientName;
  let pending;
  const studyIds = () => studies.size ? [...studies.keys()] : [PLACEHOLDER_STUDY_UID];

  async function discover(query) {
    session?.abort();
    for (const entry of studies.values()) release(entry);
    studies.clear();
    context = undefined;
    patientName = undefined;
    session = new AbortController();
    const { signal } = session;
    try {
      const authorized = await smartContext(query, config, signal);
      if (!authorized || signal.aborted) return studyIds();
      const bundle = await fetchImagingStudies(authorized);
      signal.throwIfAborted();
      context = authorized;
      for (const { resource } of bundle.entry || []) {
        if (resource?.resourceType !== 'ImagingStudy' || !belongsToPatient(resource, context)) continue;
        const summary = imagingStudyToStudySummary(resource, '');
        if (!uid(summary.StudyInstanceUID) || studies.has(summary.StudyInstanceUID)) continue;
        studies.set(summary.StudyInstanceUID, { summary, resource, controller: new AbortController(), urls: new Set() });
        DicomMetadataStore.addStudy({ ...summary, ModalitiesInStudy: summary.Modalities.split('\\').filter(Boolean) });
      }
    } catch {
      if (!signal.aborted) notify('Could not open this SMART launch. Check the client ID, authorization and FHIR server access.');
    }
    return studyIds();
  }

  async function search(params) {
    const id = params?.studyInstanceUid || params?.studyInstanceUID;
    if (id === PLACEHOLDER_STUDY_UID) {
      return [{ StudyInstanceUID: id, studyInstanceUid: id, StudyDescription: 'Awaiting FHIR context...', NumInstances: 0 }];
    }
    if (!context || (id && !studies.has(id))) return [];
    const active = context;
    patientName ??= fetchPatient(active).then(patient => {
      if (patient?.resourceType !== 'Patient' || patient.id !== active.patient) return '';
      const name = patient.name?.[0];
      return [name?.family, name?.given?.join(' ')].filter(Boolean).join('^');
    }).catch(() => '');
    const name = await patientName;
    if (active.signal.aborted) return [];
    const results = id ? [studies.get(id)] : [...studies.values()];
    return results.map(({ summary }) => ({ ...summary, PatientName: name, patientName: name }));
  }

  function deleteStudyMetadataPromise(id) {
    const entry = studies.get(id);
    if (!entry) return;
    release(entry);
    entry.controller = new AbortController();
    entry.loading = undefined;
  }

  return IWebApiDataSource.create({
    initialize({ query } = {}) {
      // OHIF can initialize the same route twice while an authorization code is in flight.
      const key = query?.toString();
      if (pending && key === pending.key) return pending.result;
      const result = discover(query).finally(() => {
        if (pending?.result === result) pending = undefined;
      });
      pending = { key, result };
      return result;
    },
    query: {
      studies: { mapParams: params => params, search, processResults: results => results },
      series: { search: async () => [] },
      instances: { search: async () => [] },
    },
    retrieve: {
      directURL: params => params?.instance?.url || params?.tag,
      series: {
        metadata({ StudyInstanceUID, madeInClient = false } = {}) {
          const entry = studies.get(StudyInstanceUID);
          if (!entry || !context) return;
          const { signal } = entry.controller;
          entry.loading ??= loadSeries({ ...context, signal }, entry, madeInClient, notify).catch(() => {
            if (signal.aborted) return;
            deleteStudyMetadataPromise(StudyInstanceUID);
            notify('Could not retrieve this FHIR study.');
          });
          return entry.loading;
        },
      },
    },
    store: { dicom: async () => { throw new Error('FHIR DICOM writeback is disabled in RadSysX.'); } },
    getImageIdsForDisplaySet({ images = [] }) {
      return images.flatMap(instance => {
        const count = Number(instance.NumberOfFrames ?? 1);
        // Keep malformed metadata from allocating an unbounded frame list.
        if (!Number.isSafeInteger(count) || count < 1 || count > 100000) return [];
        return count > 1 ? Array.from({ length: count }, (_, i) => frameId({ instance, frame: i + 1 })) : [frameId({ instance })];
      }).filter(Boolean);
    },
    getImageIdsForInstance: frameId,
    deleteStudyMetadataPromise,
    getStudyInstanceUIDs: studyIds,
  });
}
