import { getPublicAppMode } from '@radsysx/clinical-web/env';

// BiomedParse API client (frontend)
// Types must mirror backend Pydantic response models

export type Predict2DResult = {
  prompt: string;
  description: string;
  classification_confidence: number;
  mask_confidence: number;
  mask_format: 'png';
  mask: string; // base64 PNG
  heatmap?: string; // base64 PNG
};

export type Predict2DResponse = {
  status: 'success';
  results: Predict2DResult[];
};

export type Predict3DResult = {
  prompt: string;
  description: string;
  presence_confidence: number;
  mask_confidence: number;
  mask_format: 'npz';
  mask_shape: number[];
  mask_url: string;
  heatmap_url?: string;
};

export type Predict3DResponse = {
  status: 'success';
  results: Predict3DResult[];
};

const API_BASE = (process.env.NEXT_PUBLIC_BP_API_BASE || '/api/biomedparse/v1').replace(/\/$/, '');

async function request(url: string, init?: RequestInit): Promise<Response> {
  if (getPublicAppMode() !== 'research') throw new Error('BioMedParse is research-only.');
  return fetch(url, { ...init, redirect: 'error', cache: 'no-store' });
}

export function artifactUrl(path?: string): string | undefined {
  if (!path || getPublicAppMode() !== 'research') return;
  const name = path.match(/^\/api\/biomedparse\/v1\/files\/((?:seg|prob)_[a-f0-9]{32}\.npz)$/)?.[1];
  if (name) return `${API_BASE}/files/${name}`;
}

export async function predict2D(params: {
  signal?: AbortSignal;
  file: File;
  prompts: string[];
  return_heatmap?: boolean;
  threshold?: number;
}): Promise<Predict2DResponse> {
  const form = new FormData();
  form.append('file', params.file);
  for (const p of params.prompts) form.append('prompts', p);
  const query = new URLSearchParams();
  if (params.return_heatmap) query.set('return_heatmap', 'true');
  if (typeof params.threshold === 'number') query.set('threshold', String(params.threshold));
  const res = await request(`${API_BASE}/predict-2d?${query.toString()}`, {
    signal: params.signal,
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    throw new Error(`predict-2d failed: ${res.status}`);
  }
  return (await res.json()) as Predict2DResponse;
}

export async function predict3DNifti(params: {
  signal?: AbortSignal;
  file: File;
  prompts: string[];
  return_heatmap?: boolean;
  threshold?: number;
  slice_batch_size?: number;
}): Promise<Predict3DResponse> {
  const form = new FormData();
  form.append('file', params.file);
  for (const p of params.prompts) form.append('prompts', p);
  const query = new URLSearchParams();
  if (params.return_heatmap) query.set('return_heatmap', 'true');
  if (typeof params.threshold === 'number') query.set('threshold', String(params.threshold));
  if (typeof params.slice_batch_size === 'number') query.set('slice_batch_size', String(params.slice_batch_size));
  const res = await request(`${API_BASE}/predict-3d-nifti?${query.toString()}`, {
    signal: params.signal,
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    throw new Error(`predict-3d-nifti failed: ${res.status}`);
  }
  return (await res.json()) as Predict3DResponse;
}

export async function health(): Promise<{ status: string; gpu_available: boolean }> {
  const res = await request(`${API_BASE}/health`);
  if (!res.ok) throw new Error('health failed');
  return (await res.json()) as { status: string; gpu_available: boolean };
}
