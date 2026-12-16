import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { frontendBuildFingerprint } from "../src/frontend-build.mjs";
import { viewerRuntimeFingerprint } from "../../viewer/scripts/viewer-inputs.mjs";
import { venvPython } from "../src/python.mjs";
import { smokeEnvironment } from "../scripts/smoke-environment.mjs";

function temporaryDirectory(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "radsysx-startup-test-")));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

test("desktop setup leaves an incompatible clinical interpreter alone", t => {
  const root = temporaryDirectory(t);
  const suffix = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const primary = path.join(root, ".venv", suffix);
  const desktop = path.join(root, ".venv-ai", suffix);
  fs.mkdirSync(path.dirname(primary), { recursive: true });
  fs.writeFileSync(primary, "unavailable interpreter");
  assert.equal(venvPython(root, {}), desktop);
  assert.equal(fs.readFileSync(primary, "utf8"), "unavailable interpreter");
  assert.equal(fs.existsSync(desktop), false);
});

test("an unsandboxed preload never publishes desktop IPC", () => {
  const script = fs.readFileSync(new URL("../src/preload.cjs", import.meta.url), "utf8");
  const require = () => ({ contextBridge: { exposeInMainWorld: () => assert.fail("published IPC") } });
  assert.throws(() => vm.runInNewContext(script, { require, process: { versions: {} } }), /sandboxed renderer/);
});

test("preflight and launch consistently resolve virtual environments relative to the repo", t => {
  const root = temporaryDirectory(t);
  const system = process.platform === "win32" ? "python" : "python3";
  const suffix = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const repoPython = path.join(root, ".venv", suffix);
  assert.equal(venvPython(root, {}), repoPython);
  execFileSync(system, ["-m", "venv", "--without-pip", "custom"], { cwd: root });
  const selected = path.join("custom", suffix);
  assert.equal(venvPython(root, { ...process.env, PYTHON: "missing", RADSYSX_DESKTOP_PYTHON: selected }), path.join(root, selected));
  assert.equal(venvPython(root, { ...process.env, PYTHON: selected, RADSYSX_DESKTOP_PYTHON: "" }), path.join(root, selected));
  const base = execFileSync(system, ["-c", "import sys; print(sys._base_executable)"], { encoding: "utf8" }).trim();
  assert.equal(venvPython(root, { ...process.env, RADSYSX_DESKTOP_PYTHON: base }), repoPython);
  assert.throws(() => venvPython(root, { RADSYSX_DESKTOP_PYTHON: "missing/python" }), /configured desktop Python/);
});

test("smoke runs keep clinical, imaging, credential and evidence data in their disposable workspace", t => {
  const root = temporaryDirectory(t);
  const env = smokeEnvironment(root);
  assert.equal(env.RADSYSX_CLINICAL_DATABASE_URL, `sqlite:///${root.replaceAll("\\", "/")}/clinical.db`);
  for (const key of ["RADSYSX_LOCAL_IMAGING_STORAGE_DIR", "RADSYSX_AI_KEY_STORE_DIR", "RADSYSX_AI_EVIDENCE_DIR"]) {
    assert.equal(path.dirname(env[key]), root);
  }
  assert.equal(env.RADSYSX_APP_MODE, "pilot");
  assert.equal(env.RADSYSX_OPENAI_API_KEY, undefined);
});

test("viewer freshness tracks public SMART settings and inputs even with older file times", t => {
  const root = temporaryDirectory(t);
  const original = viewerRuntimeFingerprint(root, {});
  assert.equal(viewerRuntimeFingerprint(root, { RADSYSX_SESSION_SECRET: "ignored" }), original);
  for (const key of ["RADSYSX_FHIR_SERVER_URL", "RADSYSX_FHIR_CLIENT_ID", "RADSYSX_FHIR_SCOPE"]) {
    assert.notEqual(viewerRuntimeFingerprint(root, { [key]: "configured" }), original);
  }
  for (const name of ["viewer/assets/radsysx-fhir-extension.js", "viewer/assets/live/audio.ts",
    "viewer/vendor/ohif-fhir-viewer/src/index.js", "viewer/scripts/build-ohif-dist.mjs", "RadSysX-Logo.png"]) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "changed");
    fs.utimesSync(file, 1, 1);
    assert.notEqual(viewerRuntimeFingerprint(root, {}), original, name);
    fs.unlinkSync(file);
  }
});

test("the desktop stamp tracks shell and shared sources without reading generated files or uploads", t => {
  const root = temporaryDirectory(t);
  const write = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), value);
  };
  const fingerprint = env => frontendBuildFingerprint(root, { NEXT_PUBLIC_RADSYSX_APP_MODE: "pilot", ...env });
  const original = fingerprint();
  for (const name of ["frontend/.next/static/file.js", "frontend/public/uploads/example.dcm", "frontend/.env.local"]) {
    write(name, "ignored");
  }
  assert.equal(fingerprint({ RADSYSX_DESKTOP_PORT: "3400" }), original);
  assert.notEqual(fingerprint({ NEXT_PUBLIC_RADSYSX_APP_MODE: "clinical" }), original);
  assert.notEqual(fingerprint({ NEXT_PUBLIC_BP_API_BASE: "/different" }), original);
  for (const name of ["RadSysX-Logo-Light.png", "frontend/app/worklist/page.tsx", "frontend/next.config.mjs", "frontend/proxy.ts", "frontend/public/logo.png", "packages/clinical-web/src/client.ts", "package-lock.json"]) {
    write(name, "first");
    const first = fingerprint();
    assert.notEqual(first, original, name);
    write(name, "other");
    assert.notEqual(fingerprint(), first, name);
    fs.unlinkSync(path.join(root, name));
    assert.equal(fingerprint(), original, name);
  }
});
