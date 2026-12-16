import { forbidden, reply, researchFile } from '@/lib/server/researchUpload';
import { analyzeResearchRaster, researchRaster } from '@/lib/server/researchImage';
import { readDicomMetadata } from '@/lib/services/imageUploadService';

export async function POST(request: Request) {
  if (forbidden(request)) return reply({ error: 'Research analysis is disabled.' }, 403);
  const input = await researchFile(request, 16 * 1024 * 1024);
  if (input instanceof Response) return input;
  const { file, form } = input;

  if (/\.(dcm|dicom)$/i.test(file.name) || file.type === 'application/dicom' ||
      await file.slice(128, 132).text() === 'DICM') {
    const header = await readDicomMetadata(file);
    if (!header) return reply({ error: 'Cannot read this DICOM header.' }, 422);
    const { dimensions, bitsAllocated, bitsStored, ...metadata } = header;
    return reply({
      description: 'Local DICOM header inspection only. No image was sent for analysis.',
      findings: [], abnormalities: [],
      measurements: { rows: dimensions?.height, columns: dimensions?.width, bitsAllocated, bitsStored },
      metadata,
    });
  }

  if (form.get('shareSyntheticOrDeidentified') !== 'true') {
    return reply({ error: 'Confirm the image is synthetic or deidentified and approved for sharing with Gemini.' }, 400);
  }
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return reply({ error: 'Research image analysis is not configured.' }, 503);
  const raster = await researchRaster(file).catch(() => null);
  if (!raster) return reply({ error: 'Expected one supported PNG, JPEG or WebP image.' }, 415);
  try {
    const analysis = await analyzeResearchRaster(raster.png, key, request.signal);
    return reply({ ...analysis, metadata: null, measurements: { width: raster.width, height: raster.height } });
  } catch {
    return reply({ error: 'Research image analysis unavailable.' }, 502);
  }
}
