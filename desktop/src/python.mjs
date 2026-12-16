import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { publicChildEnvironment } from "./environment.mjs";

export function venvPython(workspaceRoot, env = process.env) {
  const configured = env.RADSYSX_DESKTOP_PYTHON || env.PYTHON;
  if (configured) {
    // A base interpreter can create .venv, but must never receive pip installs.
    const probe = spawnSync(configured, [
      "-c", "import sys; print(sys.executable if sys.prefix != sys.base_prefix else '')",
    ], { cwd: workspaceRoot, encoding: "utf8", env: publicChildEnvironment(env) });
    if (probe.status !== 0) throw new Error("Cannot run the configured desktop Python interpreter.");
    const executable = probe.stdout.trim();
    if (executable) return executable;
  }
  return process.platform === "win32"
    ? path.join(workspaceRoot, ".venv", "Scripts", "python.exe")
    : path.join(workspaceRoot, ".venv", "bin", "python");
}

export function pythonCommand(workspaceRoot) {
  const python = venvPython(workspaceRoot);
  if (fs.existsSync(python)) return python;
  return process.env.RADSYSX_DESKTOP_PYTHON || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
}
