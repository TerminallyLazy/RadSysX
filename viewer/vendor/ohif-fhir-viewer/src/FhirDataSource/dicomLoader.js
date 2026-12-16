import dcmjs from 'dcmjs';
import { fetchDicomFile } from './fhirClient';

const { DicomMessage, DicomMetaDictionary } = dcmjs.data;

function decode(data) {
  if (typeof data !== 'string') throw new Error('Missing DICOM content.');
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(data).buffer;
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function loadDicomFromAttachment(context, attachment) {
  if (attachment.contentType && attachment.contentType !== 'application/dicom') {
    throw new Error('Unsupported attachment type.');
  }
  let bytes = attachment.url ? await fetchDicomFile(context, attachment.url) : decode(attachment.data);
  // FHIR Binary can return a JSON envelope even when the attachment points to DICOM.
  if (new Uint8Array(bytes)[0] === 0x7b) {
    const binary = JSON.parse(new TextDecoder().decode(bytes));
    if (binary.resourceType !== 'Binary' || (binary.contentType && binary.contentType !== 'application/dicom')) {
      throw new Error('Expected a DICOM Binary resource.');
    }
    bytes = decode(binary.data);
  }
  let parsed;
  try {
    parsed = DicomMessage.readFile(bytes);
  } catch {
    parsed = DicomMessage.readFile(bytes, { TransferSyntaxUID: '1.2.840.10008.1.2' });
  }
  // Cornerstone reads the original bytes. Keep large pixel arrays out of OHIF metadata.
  for (const tag of ['7FE00010', '7FE00008', '7FE00009']) delete parsed.dict[tag];
  const metadata = DicomMetaDictionary.naturalizeDataset(parsed.dict);
  metadata._meta = DicomMetaDictionary.namifyDataset(parsed.meta);
  return { metadata, bytes };
}
