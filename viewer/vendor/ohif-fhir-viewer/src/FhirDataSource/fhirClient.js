export function secureUrl(input, base) {
  const url = new URL(input, base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('FHIR requires HTTPS or a loopback server.');
  }
  return url;
}

export async function request(url, options) {
  const response = await fetch(url, {
    ...options,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`FHIR request failed with status ${response.status}.`);
  return response;
}

export function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9.-]{1,64}$/.test(id) && id !== '.' && id !== '..';
}

async function read(context, path, accept) {
  const { base, token, expiresAt, signal } = context;
  signal.throwIfAborted();
  const url = secureUrl(path, base + '/');
  if (url.origin !== new URL(base).origin || Date.now() >= expiresAt) {
    throw new Error('The resource is outside the active SMART authorization.');
  }
  return request(url, { signal, headers: { Accept: accept, Authorization: `Bearer ${token}` } });
}

async function resource(context, path) {
  const response = await read(context, path, 'application/fhir+json');
  return response.json();
}

export function fetchPatient(context) {
  return resource(context, `Patient/${context.patient}`);
}

export function fetchImagingStudies(context) {
  return resource(context, `ImagingStudy?patient=${context.patient}`);
}

export function fetchImagingStudyById(context, id) {
  if (!validId(id)) throw new Error('Invalid ImagingStudy identifier.');
  return resource(context, `ImagingStudy/${id}`);
}

export function fetchDocumentReferences(context, studyId) {
  const query = new URLSearchParams({ patient: context.patient, type: 'http://loinc.org|18748-4' });
  if (validId(studyId)) query.set('related', `ImagingStudy/${studyId}`);
  return resource(context, `DocumentReference?${query}`);
}

export async function fetchDicomFile(context, path) {
  const response = await read(context, path, 'application/dicom, application/fhir+json');
  return response.arrayBuffer();
}
