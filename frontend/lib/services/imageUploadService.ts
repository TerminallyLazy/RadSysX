import dicomParser from 'dicom-parser';

export interface ProcessedImage {
  file: File;
  format: string;
  localUrl: string;
  imageId: string;
  metadata?: {
    modality?: string;
    studyDate?: string;
    seriesNumber?: string;
    instanceNumber?: string;
    dimensions?: { width: number; height: number };
    bitsAllocated?: number;
    bitsStored?: number;
  };
}

export interface ImageSeries {
  id: string;
  images: ProcessedImage[];
  format: string;
  viewerType: 'dicom' | 'image' | 'video';
  metadata?: { modality?: string; studyDate?: string };
}

async function fileFormat(file: File) {
  const name = file.name.toLowerCase();
  if (!file.size || name === 'dicomdir' || name.endsWith('.dicomdir')) return;
  if (/\.(dcm|dicom)$/.test(name) || file.type === 'application/dicom' ||
      (file.size >= 132 && await file.slice(128, 132).text() === 'DICM')) return 'dicom';
  if (/\.nii(\.gz)?$/.test(name)) return 'nifti';
  return name.match(/\.(png|jpe?g|bmp|gif|mp4|avi|mov|wmv)$/)?.[1];
}

export async function readDicomMetadata(file: File): Promise<ProcessedImage['metadata']> {
  const bytes = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  try {
    const data = dicomParser.parseDicom(bytes, {
      untilTag: 'x7fe00010',
      inflater: () => { throw new Error('Deflated header'); },
    });
    const width = data.uint16('x00280011');
    const height = data.uint16('x00280010');
    return {
      modality: data.string('x00080060'),
      bitsAllocated: data.uint16('x00280100'),
      bitsStored: data.uint16('x00280101'),
      studyDate: data.string('x00080020'),
      seriesNumber: data.string('x00200011'),
      instanceNumber: data.string('x00200013'),
      dimensions: width && height ? { width, height } : undefined,
    };
  } catch {
    // Large or compressed headers remain unknown until the full Cornerstone decode.
    return undefined;
  }
}

export async function processImageSeries(files: File[]): Promise<ImageSeries> {
  const images: ProcessedImage[] = [];
  const counts = new Map<string, number>();
  try {
    for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const format = await fileFormat(file);
      if (!format) continue;
      const metadata = format === 'dicom' ? await readDicomMetadata(file) : undefined;
      const localUrl = URL.createObjectURL(file);
      images.push({ file, format, localUrl, imageId: `wadouri:${localUrl}`, metadata });
      counts.set(format, (counts.get(format) ?? 0) + 1);
    }
    if (!images.length) throw new Error('No supported images found in the selection.');
    const [format] = [...counts].sort((a, b) => b[1] - a[1])[0];
    const first = images.find(image => image.format === format)?.metadata;
    return {
      id: crypto.randomUUID(),
      images,
      format,
      viewerType: format === 'dicom' || format === 'nifti' ? 'dicom' :
        ['mp4', 'avi', 'mov', 'wmv'].includes(format) ? 'video' : 'image',
      metadata: first && { modality: first.modality, studyDate: first.studyDate },
    };
  } catch (error) {
    cleanupImageSeries(images);
    throw error;
  }
}

export function cleanupImageSeries(images: ProcessedImage[]) {
  for (const image of images) URL.revokeObjectURL(image.localUrl);
}
