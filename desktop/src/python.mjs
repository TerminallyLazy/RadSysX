import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { publicChildEnvironment } from "./environment.mjs";

export function isDesktopPython(command, args = []) {
  return spawnSync(command, [
    ...args, "-I", "-c", "import sys; sys.exit(sys.version_info[:2] != (3, 12))",
  ], { env: publicChildEnvironment(process.env), stdio: "ignore" }).status === 0;
}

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
  const interpreter = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const primary = path.join(workspaceRoot, ".venv", interpreter);
  const desktop = path.join(workspaceRoot, ".venv-ai", interpreter);
  // A clinical-only checkout can already own .venv with a different Python.
  if (fs.existsSync(primary)) return isDesktopPython(primary) ? primary : desktop;
  return fs.existsSync(desktop) ? desktop : primary;
}

export function pythonCommand(workspaceRoot) {
  const python = venvPython(workspaceRoot);
  if (fs.existsSync(python)) return python;
  return process.env.RADSYSX_DESKTOP_PYTHON || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
}
