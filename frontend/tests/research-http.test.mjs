import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { analyzeResearchRaster, researchRaster } from '../lib/server/researchImage.ts';
import { forbidden, researchFile } from '../lib/server/researchUpload.ts';

test('multipart intake bounds chunked requests and rejects empty or duplicated files', async () => {
  function request(blobs) {
    const body = new FormData();
    for (const data of blobs) body.append('file', new File([data], 'test.png'));
    return new Request('http://localhost/api/upload', { method: 'POST', body });
  }
  assert.equal((await researchFile(request(['']), 8)).status, 400);
  assert.equal((await researchFile(request(['a', 'b']), 8)).status, 400);
  assert.equal((await researchFile(request(['too-large']), 8)).status, 413);
  assert.equal((await researchFile(request([new Uint8Array(70000)]), 8)).status, 413);
  assert.equal((await researchFile(request(['example']), 8)).file.size, 7);
  assert.ok(forbidden(new Request('http://localhost', { headers: { 'sec-fetch-site': 'cross-site' } })));
});

test('research analysis sends re-encoded pixels without metadata and accepts only complete public text', async t => {
  const input = await sharp({ create: { width: 4, height: 7, channels: 3, background: '#456' } })
    .withExif({ IFD0: { ImageDescription: 'synthetic-header' } }).jpeg().toBuffer();
  const { png, width, height } = await researchRaster(new File([input], 'original.jpg'));
  assert.equal(width, 4);
  assert.equal(height, 7);
  assert.ok((await sharp(input).metadata()).exif);
  assert.equal((await sharp(png).metadata()).exif, undefined);
  const output = { description: 'example', findings: [], abnormalities: [] };
  let candidate = {
    finishReason: 'STOP',
    content: { parts: [{ thought: true, text: 'private' }, { text: JSON.stringify({ ...output, extra: 'ignored' }) }] },
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(!url.includes('synthetic-key'));
    assert.equal(init.headers['x-goog-api-key'], 'synthetic-key');
    const parts = JSON.parse(init.body).contents[0].parts;
    assert.deepEqual(parts[1].inlineData, { mimeType: 'image/png', data: png.toString('base64') });
    return Response.json({ candidates: [candidate] });
  });
  const call = () => analyzeResearchRaster(png, 'synthetic-key', new AbortController().signal);
  assert.deepEqual(await call(), output);
  candidate = { ...candidate, finishReason: 'MAX_TOKENS' };
  await assert.rejects(call, /Incomplete/);
  candidate = { finishReason: 'STOP', content: { parts: [{ text: '{"description":"missing fields"}' }] } };
  await assert.rejects(call, /Invalid/);
});
