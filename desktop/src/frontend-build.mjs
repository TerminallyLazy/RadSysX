import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function frontendBuildFingerprint(workspaceRoot, env) {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([
    env.NEXT_PUBLIC_BACKEND_URL,
    env.NEXT_PUBLIC_BP_API_BASE,
    env.NEXT_PUBLIC_VIEWER_BASE_URL,
    env.NEXT_PUBLIC_RADSYSX_APP_MODE,
  ]));
  const sources = fs.globSync([
    "package-lock.json",
    "RadSysX-Logo-Light.png",
    "frontend/{app,components,hooks,lib,public,styles,types}/**/*",
    "frontend/{package.json,tsconfig.json,proxy.ts,empty-module.js,*.config.*}",
    "packages/clinical-web/{package.json,src/**/*}",
  ], { cwd: workspaceRoot, exclude: ["frontend/public/uploads/**"] });
  for (const name of sources.sort()) {
    const file = path.join(workspaceRoot, name);
    if (fs.statSync(file).isFile()) hash.update(name).update("\0").update(fs.readFileSync(file)).update("\0");
  }
  return hash.digest("hex");
}
