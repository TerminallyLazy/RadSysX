/**
 * Cornerstone3D Utility Functions
 * 
 * This file contains utilities for generating Cornerstone3D compatible image IDs
 * and managing various aspects of DICOM file loading.
 */

import { api } from 'dicomweb-client';
import { processImageSeries } from '../services/imageUploadService';

/**
 * Creates Cornerstone3D image IDs from a WADO-RS server
 * 
 * @param studyUid - The Study Instance UID
 * @param seriesUid - The Series Instance UID
 * @param wadoRoot - The WADO-RS root URL
 * @returns An array of imageIds
 */
export async function createWadorsImageIds(
  studyUid: string,
  seriesUid: string,
  wadoRoot: string
): Promise<string[]> {
  if (!wadoRoot || !studyUid || !seriesUid) {
    throw new Error('Required parameters missing for createWadorsImageIds');
  }

  const root = wadoRoot.replace(/\/$/, '');
  const client = new api.DICOMwebClient({ url: root, headers: {}, singlepart: true });
  const instances = await client.retrieveSeriesMetadata({
    studyInstanceUID: studyUid,
    seriesInstanceUID: seriesUid,
  }) as Array<{ SOPInstanceUID?: string; '00080018'?: { Value?: string[] } }>;
  return instances.map(instance => {
    const uid = instance['00080018']?.Value?.[0] ?? instance.SOPInstanceUID;
    if (!uid) throw new Error('DICOMweb instance metadata has no SOP Instance UID.');
    return `wadors:${root}/studies/${studyUid}/series/${seriesUid}/instances/${uid}/frames/1`;
  });
}

interface LocalFilesResult {
  imageIds: string[]; // The Cornerstone3D compatible imageIds
  blobUrls: string[]; // The blob URLs (for cleanup later)
}

/**
 * Creates Cornerstone3D image IDs from local files
 * 
 * @param files - Array of File objects
 * @returns Object with imageIds array and blobUrls array
 */
export async function createWadouriImageIds(files: File[]): Promise<LocalFilesResult> {
  if (!files.length) return { imageIds: [], blobUrls: [] };
  const { images } = await processImageSeries(files);
  return {
    imageIds: images.map(image => image.imageId),
    blobUrls: images.map(image => image.localUrl),
  };
}

export function cleanupBlobUrls(blobUrls: string[]): void {
  for (const url of blobUrls) URL.revokeObjectURL(url);
}

/**
 * Maps a UI tool name to its corresponding Cornerstone3D tool name
 * 
 * @param uiToolName - The name used in the UI for the tool
 * @returns The corresponding Cornerstone3D tool name or null
 */
export function mapUiToolToCornerstone3D(uiToolName: string | null): string | null {
  if (!uiToolName) return null;
  
  const toolMap: Record<string, string> = {
    'pan': 'Pan',
    'zoom': 'Zoom',
    'window': 'WindowLevel',
    'level': 'WindowLevel',
    'distance': 'Length',
    'area': 'RectangleROI',
    'angle': 'Angle',
    'profile': 'Probe',
    'segment': 'BrushTool',
    // Add other tool mappings as needed
  };
  
  return toolMap[uiToolName] || null;
} 