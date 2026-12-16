import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getImageSeries, searchOpenI } from '../lib/api/nih-openi.ts';

process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'research';

test('Open-i classifies common formats locally and reads each unknown header once', async t => {
  const probe = 'https://openi.nlm.nih.gov/example';
  const urls = [probe, probe, '/image.jpeg?size=full', '/image.png', 'https://example.org/no-extension'];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('/api/series/')) return Response.json({ images: urls.map(url => ({ url })) });
    assert.equal(String(url), probe);
    assert.equal(init.headers.Range, 'bytes=0-131');
    return new Response(new Blob([Buffer.alloc(128), 'DICM']), { status: 206, headers: { 'Content-Range': 'bytes 0-131/256' } });
  });
  const result = await getImageSeries({ imgId: 'example' });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(result.viewerType, 'dicom');
  assert.deepEqual(result.metadata.formats, ['dicom', 'dicom', 'jpg', 'png', 'unknown']);
});

test('Open-i search forwards only known fields and rejects governed requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [] }));
  await searchOpenI({ query: 'example', unknown: 'discard' });
  assert.equal(fetch.mock.calls[0].arguments[0].search, '?query=example&m=10&n=1');
  process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'clinical';
  try {
    await assert.rejects(searchOpenI({}), /research-only/);
    assert.equal(fetch.mock.callCount(), 1);
  } finally {
    process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'research';
  }
});
