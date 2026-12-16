import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { forbidden, reply, uploadRoot } from '@/lib/server/researchUpload';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (forbidden(request)) return reply({ error: 'Research uploads are disabled.' }, 403);
  const { id } = await context.params;
  const missing = () => reply({ error: 'Upload not found.' }, 404);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return missing();
  const metadata = new URL(request.url).searchParams.get('metadata') === '1';
  try {
    const file = await open(join(uploadRoot, id, metadata ? 'metadata.json' : 'content'));
    return new Response(Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': metadata ? 'attachment; filename="metadata.json"' : 'attachment; filename="research.bin"',
        'Content-Type': metadata ? 'application/json' : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return missing();
  }
}
