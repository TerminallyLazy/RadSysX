import assert from "node:assert/strict";
import test from "node:test";

import { createClinicalApi } from "../src/client.ts";
import { getLoginReturnPath } from "../src/env.ts";

test("login only redirects to a local destination, including the viewer handoff", () => {
  const local = "https://local.invalid";
  assert.equal(getLoginReturnPath("/viewer/", local), "/viewer/");
  assert.equal(getLoginReturnPath("/worklist?active=1#top", local), "/worklist?active=1#top");
  for (const next of [null, "", "//other.invalid", "/\\other.invalid", "/dir/..//other.invalid", "/\n/other.invalid", "https://other.invalid"]) {
    assert.equal(getLoginReturnPath(next, local), "/worklist", next);
  }
});

test("cancelled worklist requests propagate the signal and include session credentials", async t => {
  const api = createClinicalApi({ baseUrl: "https://local.invalid" });
  const controller = new AbortController();
  const { signal } = controller;
  controller.abort();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.signal, signal);
    assert.equal(init.credentials, "include");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers, undefined);
    signal.throwIfAborted();
  });
  for (const call of [
    () => api.getSession(signal), () => api.getPlatformConfig(signal), () => api.getWorklist(signal),
    () => api.getBiomedParseDemoCapabilities(signal),
    () => api.getLocalImagingStudyAssets("1.2", signal), () => api.getLocalImagingStudyAnalysis("1.2", signal),
  ]) await assert.rejects(call, { name: "AbortError" });
});

test("clinical failures never display raw responses or multipart input", async t => {
  const api = createClinicalApi({ baseUrl: "https://local.invalid" });
  t.mock.method(globalThis, "fetch", async () => new Response("sensitive-input", { status: 413 }));
  await assert.rejects(api.getWorklist(), error => !error.message.includes("sensitive-input"));
  await assert.rejects(api.importLocalImaging([]), /smaller batch/);
});
