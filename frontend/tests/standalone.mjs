import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../.next/standalone/frontend/', import.meta.url));

async function withShell(mode, check) {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1',
      RADSYSX_APP_MODE: mode, NEXT_PUBLIC_RADSYSX_APP_MODE: mode, GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  const request = (path, init) => fetch(base + path, { ...init, signal: AbortSignal.timeout(10000) });
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error('Shell exited during startup.');
      if ((await request('/login').catch(() => null))?.ok) {
        const home = await (await request('/')).text();
        assert.match(home, new RegExp(mode + '(?:<!-- -->)? mode'));
        assert.match(home, /href="\/worklist"/);
        assert.match(home, /href="\/login"/);
        assert.equal(home.includes('Research tools are experimental'), mode === 'research');
        return await check(request);
      }
      await delay(100);
    }
    throw new Error('Shell startup timed out.');
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
}

function upload(seriesId = 'synthetic.1') {
  const body = new FormData();
  body.append('seriesId', seriesId);
  body.append('format', 'png');
  body.append('metadata', '{"synthetic":true}');
  body.append('file', new File(['example'], 'private-name.png'));
  return { method: 'POST', body };
}

test('standalone protects legacy files and isolates uploaded bytes in each deployment mode', async t => {
  const id = crypto.randomUUID();
  const legacy = join(root, 'public/uploads', id);
  await mkdir(legacy, { recursive: true });
  t.after(() => rm(legacy, { recursive: true, force: true }));
  await writeFile(join(legacy, 'example'), 'synthetic');
  let saved;
  await withShell('research', async request => {
    assert.equal((await request(`/uploads/${id}/example`)).status, 404);
    assert.equal((await request('/api/upload', upload('../invalid'))).status, 400);
    assert.equal((await request('/api/analyze', upload())).status, 400);
    const response = await request('/api/upload', upload());
    assert.equal(response.status, 200);
    saved = await response.json();
    assert.match(saved.path, /^\/api\/upload\/[a-f0-9-]{36}$/);
    const dir = join(root, '.research-uploads', saved.path.split('/').pop());
    t.after(() => rm(dir, { recursive: true, force: true }));
    assert.equal(await readFile(join(dir, 'content'), 'utf8'), 'example');
    const download = await request(saved.path);
    assert.match(download.headers.get('cache-control'), /no-store/);
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await download.text(), 'example');
    const metadata = await (await request(saved.metadata)).json();
    assert.deepEqual(metadata.metadata, { synthetic: true });
    assert.ok(!JSON.stringify(metadata).includes('private-name'));
  });
  for (const mode of ['pilot', 'clinical']) {
    await withShell(mode, async request => {
      assert.equal((await request(`/uploads/${id}/example`)).status, 404);
      assert.equal((await request('/api/biomedparse/v1/health')).status, 404);
      assert.equal((await request('/api/upload', upload())).status, 403);
      assert.equal((await request('/api/analyze', upload())).status, 403);
      assert.equal((await request(saved.path)).status, 403);
      assert.equal((await request(saved.metadata)).status, 403);
    });
  }
});
