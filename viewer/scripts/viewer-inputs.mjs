import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const copiedAssets = [
  "radsysx-bootstrap.js",
  "radsysx-fhir-extension.js",
  "radsysx-ohif-extension.js",
  "radsysx-ohif-mode.js",
  "radsysx-viewer.css",
];
export const runtimeAssets = [
  ...copiedAssets,
  "radsysx-fhir-datasource.js",
  "radsysx-live.js",
  "radsysx-audio-worklet.js",
];

export function viewerRuntimeFingerprint(root, env) {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([env.RADSYSX_FHIR_SERVER_URL, env.RADSYSX_FHIR_CLIENT_ID, env.RADSYSX_FHIR_SCOPE]));
  const sources = fs.globSync([
    "RadSysX-Logo*.png",
    "viewer/assets/**/*.{js,ts,css}",
    "viewer/vendor/ohif-fhir-viewer/src/**/*",
    "viewer/scripts/{build-ohif-dist.mjs,build-live.mjs,viewer-inputs.mjs,live-contracts.ts}",
    "viewer/tsconfig*.json",
    "packages/clinical-web/src/**/*.ts",
  ], { cwd: root });
  for (const name of sources.sort()) {
    const file = path.join(root, name);
    if (fs.statSync(file).isFile()) hash.update(name).update("\0").update(fs.readFileSync(file)).update("\0");
  }
  return hash.digest("hex");
}
