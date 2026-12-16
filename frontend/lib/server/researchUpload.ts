import { getAppMode, getPublicAppMode } from '@radsysx/clinical-web/env';
import { join } from 'node:path';

export const uploadRoot = join(process.cwd(), '.research-uploads');

export function reply(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function forbidden(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  return getAppMode() !== 'research' || getPublicAppMode() !== 'research' ||
    (!!site && site !== 'same-origin' && site !== 'none');
}

export async function researchFile(request: Request, maxBytes: number) {
  const limit = maxBytes + 64 * 1024;
  const tooLarge = () => reply({ error: 'Research upload is too large.' }, 413);
  if (Number(request.headers.get('content-length')) > limit) return tooLarge();
  if (!request.body || !request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    return reply({ error: 'Expected a multipart upload.' }, 400);
  }
  let received = 0;
  try {
    const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > limit) throw new RangeError();
        controller.enqueue(chunk);
      },
    }));
    const form = await new Response(body, { headers: request.headers }).formData();
    const file = form.get('file');
    if (!(file instanceof File) || !file.size || form.getAll('file').length !== 1) {
      return reply({ error: 'Expected one nonempty file.' }, 400);
    }
    if (file.size > maxBytes) return tooLarge();
    return { file, form };
  } catch {
    return received > limit ? tooLarge() : reply({ error: 'Invalid multipart upload.' }, 400);
  }
}
