import { getPublicAppMode } from '@radsysx/clinical-web/env';

interface OpenISearchParams {
  query?: string;
  n?: number;
  m?: number;
  at?: string;
  coll?: string;
  favor?: string;
  fields?: string;
  hmp?: string;
  it?: string;
  lic?: string;
  sp?: string;
  sub?: string;
  vid?: string;
}

interface OpenISearchResponse {
  total: number;
  count: number;
  start: number;
  results: Array<{
    imgId: string;
    imgUrl: string;
    title: string;
    abstract?: string;
    articleType?: string;
    collection?: string;
    license?: string;
    specialties?: string[];
  }>;
}

interface ImageSeriesParams {
  imgId: string;
  type?: string;  // 'dicom' | 'image' | 'video'
  viewerId?: string;
  format?: string; // 'png' | 'jpg' | 'gif' | 'dicom'
}

interface ImageSeriesResponse {
  seriesId: string;
  modality: string;
  imageCount: number;
  thumbnailUrl: string;
  seriesUrls: string[];
  viewerType: string;
  format: string;
  metadata: {
    patientId?: string;
    studyDate?: string;
    modality?: string;
    seriesDescription?: string;
    imageFormat?: string;
    dimensions?: {
      width: number;
      height: number;
    };
    formats?: string[];
  };
}

const BASE_URL = 'https://openi.nlm.nih.gov/api/search';
const SERIES_URL = 'https://openi.nlm.nih.gov/api/series';

async function request(url: string | URL, init?: RequestInit) {
  if (getPublicAppMode() !== 'research') throw new Error('Open-i is research-only.');
  const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error', ...init });
  if (!response.ok) throw new Error('Open-i request failed');
  return response;
}

export async function searchOpenI(params: OpenISearchParams): Promise<OpenISearchResponse> {
  const url = new URL(BASE_URL);
  const values = { ...params, m: params.m ?? 10, n: params.n ?? 1 };
  for (const key of ['query', 'm', 'n', 'at', 'coll', 'favor', 'fields', 'hmp', 'it', 'lic', 'sp', 'sub', 'vid'] as const) {
    const value = values[key];
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return (await request(url)).json();
}

async function determineImageFormat(value: string): Promise<string> {
  try {
    const url = new URL(value, BASE_URL);
    const extension = url.pathname.toLowerCase().split('.').pop();
    if (extension === 'dcm' || extension === 'dicom') return 'dicom';
    if (extension === 'jpg' || extension === 'jpeg') return 'jpg';
    if (extension === 'png' || extension === 'gif') return extension;
    if (url.origin !== new URL(BASE_URL).origin) return 'unknown';
    const response = await request(url, { headers: { Range: 'bytes=0-131' } });
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    try {
      if (mime === 'application/dicom') return 'dicom';
      if (mime === 'image/png') return 'png';
      if (mime === 'image/jpeg') return 'jpg';
      if (mime === 'image/gif') return 'gif';
      if (response.status === 206 && response.headers.get('content-range')?.startsWith('bytes 0-131/')) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (String.fromCharCode(...bytes.subarray(128, 132)) === 'DICM') return 'dicom';
      }
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  } catch {
    // An unavailable preview does not invalidate the other series results.
  }
  return 'unknown';
}

// Enhanced viewer type determination
function determineViewerType(modality: string, format: string): string {
  const dicomModalities = ['CT', 'MR', 'XR', 'US', 'MG', 'CR', 'DX'];
  const videoModalities = ['US', 'XA'];
  
  // Explicit DICOM handling
  if (format === 'dicom' || (dicomModalities.includes(modality) && format !== 'png')) {
    return 'dicom';
  }
  
  // Explicit PNG handling
  if (format === 'png') {
    return 'image';
  }
  
  // Video content
  if (videoModalities.includes(modality)) {
    return 'video';
  }
  
  // Default image handling
  return 'image';
}

export async function getImageSeries(params: ImageSeriesParams): Promise<ImageSeriesResponse> {
  try {
    const response = await request(`${SERIES_URL}/${encodeURIComponent(params.imgId)}`);
    const series: ImageSeriesResponse['metadata'] & {
      seriesId: string; modality: string; description?: string; thumbnailUrl: string;
      images: { url: string; dimensions?: { width: number; height: number } }[];
    } = await response.json();
    const seriesUrls = series.images.map(image => image.url);
    const formats = new Map<string, string>();
    const unique = [...new Set(seriesUrls)];
    for (let i = 0; i < unique.length; i += 6) {
      await Promise.all(unique.slice(i, i + 6).map(async url => {
        formats.set(url, params.format || await determineImageFormat(url));
      }));
    }
    const imageFormats = seriesUrls.map(url => formats.get(url) ?? 'unknown');
    const format = imageFormats[0] ?? 'unknown';
    return {
      seriesId: series.seriesId,
      modality: series.modality,
      imageCount: seriesUrls.length,
      thumbnailUrl: series.thumbnailUrl,
      seriesUrls,
      format,
      viewerType: params.type || determineViewerType(series.modality, format),
      metadata: {
        patientId: series.patientId,
        studyDate: series.studyDate,
        modality: series.modality,
        seriesDescription: series.description,
        imageFormat: format,
        dimensions: series.images[0]?.dimensions,
        formats: imageFormats,
      },
    };
  } catch {
    throw new Error('Failed to retrieve image series');
  }
}

// Function to be called by Gemini for image series
export async function handleImageSeries(params: string): Promise<string> {
  try {
    const seriesParams = JSON.parse(params) as ImageSeriesParams;
    const results = await getImageSeries(seriesParams);
    
    // Return formatted results for the viewer
    return JSON.stringify({
      type: 'viewer_command',
      action: 'load_series',
      data: results
    }, null, 2);
  } catch {
    return JSON.stringify({ error: 'Failed to load image series' });
  }
}

// Function to be called by Gemini
export async function handleOpenISearch(params: string): Promise<string> {
  try {
    // Parse the params string into an object
    const searchParams = JSON.parse(params) as OpenISearchParams;
    
    // Perform the search
    const results = await searchOpenI(searchParams);
    
    // Format the results into a readable string
    const formattedResults = results.results.map(result => ({
      title: result.title,
      url: result.imgUrl,
      type: result.articleType,
      collection: result.collection,
      abstract: result.abstract
    }));

    return JSON.stringify(formattedResults, null, 2);
  } catch {
    return JSON.stringify({ error: 'Failed to search OpenI database' });
  }
}
