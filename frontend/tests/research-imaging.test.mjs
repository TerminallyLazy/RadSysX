import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanupImageSeries, processImageSeries } from '../lib/services/imageUploadService.ts';
import { artifactUrl, predict2D } from '../lib/api/biomedparse.ts';

process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'research';

function element(group, tag, vr, value) {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(group, 0);
  header.writeUInt16LE(tag, 2);
  header.write(vr, 4);
  header.writeUInt16LE(value.length, 6);
  return Buffer.concat([header, Buffer.from(value)]);
}

test('research selection excludes index files and uses only available header metadata', async () => {
  const header = [Buffer.alloc(128), 'DICM',
    element(2, 0x10, 'UI', '1.2.840.10008.1.2.1\0'),
    element(8, 0x20, 'DA', '20010101'),
    element(8, 0x60, 'CS', 'MR'),
    element(0x28, 0x10, 'US', [32, 0]),
    element(0x28, 0x11, 'US', [48, 0]),
  ];
  const files = [new File(['unknown'], 'slice10.dcm'), new File(['index'], 'DICOMDIR'),
    new File(header, 'slice2'), new File(['other'], 'readme.txt')];
  const series = await processImageSeries(files);
  assert.equal(files[0].name, 'slice10.dcm');
  assert.deepEqual(series.images.map(image => image.file.name), ['slice2', 'slice10.dcm']);
  assert.deepEqual(series.metadata, { modality: 'MR', studyDate: '20010101' });
  assert.deepEqual(series.images[0].metadata.dimensions, { width: 48, height: 32 });
  assert.equal(series.images[1].metadata, undefined);
  assert.equal(series.images[1].analysis, undefined);
  cleanupImageSeries(series.images);
  await assert.rejects(fetch(series.images[0].localUrl));
  await assert.rejects(processImageSeries([files[1], files[3]]), /No supported images/);
});

test('BioMedParse keeps prompts out of URLs and never uploads in governed modes', async t => {
  const previous = process.env.NEXT_PUBLIC_RADSYSX_APP_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_RADSYSX_APP_MODE;
    else process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = previous;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [] }));
  const input = { file: new File(['sample'], 'example.png'), prompts: ['one', 'two'] };
  for (const mode of ['clinical', 'pilot']) {
    process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = mode;
    await assert.rejects(predict2D(input), /research-only/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'research';
  await predict2D(input);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.ok(!url.includes('prompts'));
  assert.deepEqual(options.body.getAll('prompts'), input.prompts);
});

test('research results link only to generated artifacts on the configured service', () => {
  const name = `seg_${'a'.repeat(32)}.npz`;
  const path = `/api/biomedparse/v1/files/${name}`;
  assert.ok(artifactUrl(path).endsWith(`/files/${name}`));
  for (const invalid of [`https://example.org${path}`, `${path}?other`, '/files/wrong.npz', '../private']) {
    assert.equal(artifactUrl(invalid), undefined);
  }
  process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'pilot';
  try {
    assert.equal(artifactUrl(path), undefined);
  } finally {
    process.env.NEXT_PUBLIC_RADSYSX_APP_MODE = 'research';
  }
});
