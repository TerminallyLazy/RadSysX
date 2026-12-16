import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { forbidden, reply, researchFile, uploadRoot } from '@/lib/server/researchUpload';

export async function POST(request: Request) {
  if (forbidden(request)) return reply({ error: 'Research uploads are disabled.' }, 403);
  const input = await researchFile(request, 64 * 1024 * 1024);
  if (input instanceof Response) return input;
  const { file, form } = input;
  const seriesId = form.get('seriesId');
  const format = form.get('format');
  const raw = form.get('metadata');
  if (typeof seriesId !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(seriesId) ||
      typeof format !== 'string' || !/^[a-zA-Z0-9_.-]{1,32}$/.test(format) ||
      (raw !== null && (typeof raw !== 'string' || raw.length > 65536))) {
    return reply({ error: 'Invalid series, format or metadata.' }, 400);
  }

  let metadata: unknown;
  try {
    metadata = raw ? JSON.parse(raw) : null;
  } catch {
    return reply({ error: 'Invalid metadata JSON.' }, 400);
  }

  const id = crypto.randomUUID();
  const directory = join(uploadRoot, id);
  try {
    await mkdir(uploadRoot, { recursive: true, mode: 0o700 });
    await mkdir(directory, { mode: 0o700 });
    try {
      await writeFile(join(directory, 'content'), file.stream(), { mode: 0o600, flag: 'wx' });
      await writeFile(join(directory, 'metadata.json'), JSON.stringify({
        seriesId, format, size: file.size, type: file.type, metadata, uploadedAt: new Date().toISOString(),
      }), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  } catch {
    return reply({ error: 'Could not save the research upload.' }, 500);
  }
  const path = `/api/upload/${id}`;
  return reply({ success: true, path, metadata: `${path}?metadata=1` });
}
