import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { publicChildEnvironment } from "../src/environment.mjs";
import { venvPython } from "../src/python.mjs";
import { inspectAiDependencies } from "./ai-dependencies.mjs";
import { npmInstallEnvironment } from "./npm-environment.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDir, "..");
const workspaceRoot = path.resolve(desktopRoot, "..");
const checkOnly = process.argv.includes("--check");
const pythonPath = venvPython(workspaceRoot);
const requirementsPath = path.join(workspaceRoot, "backend", "requirements-ai.txt");

async function main() {
  if (checkOnly) {
    await checkBootstrap();
    return;
  }

  // Preserve a working repo interpreter when the host's default Python changes.
  if (!fs.existsSync(pythonPath)) {
    const python = findPython();
    if (!python) throw new Error("Install Python 3.12 or set RADSYSX_DESKTOP_PYTHON to a virtual environment interpreter.");
    await run("python", python.command, [...python.args, "-m", "venv", ".venv"]);
  }
  await run("pip", pythonPath, ["-m", "pip", "--require-virtualenv", "install", "--upgrade", "pip"]);
  await run("python-deps", pythonPath, ["-m", "pip", "--require-virtualenv", "install", "-r", requirementsPath]);
  await run("python-consistency", pythonPath, ["-m", "pip", "check"]);
  await run("npm", npmCommand(), ["install", "--legacy-peer-deps"]);
  await run("doctor", npmCommand(), ["run", "desktop:doctor"]);

  console.log("");
  console.log("RadSysX desktop bootstrap complete.");
  console.log("Next: npm run desktop");
}

async function checkBootstrap() {
  console.log(`Python runtime: ${pythonPath}`);
  assertFile(requirementsPath, "Desktop AI and clinical requirements file");
  assertFile(pythonPath, "Virtualenv Python");
  assertDirectory(path.join(workspaceRoot, "node_modules"), "Workspace node_modules");
  assertDirectory(path.join(workspaceRoot, "node_modules", "electron"), "Electron dependency");
  assertDirectory(path.join(workspaceRoot, "node_modules", "@openai", "codex"), "Codex subscription runtime");
  const { mismatches } = inspectAiDependencies(pythonPath, workspaceRoot);
  if (mismatches.length) throw new Error(`Python AI dependencies do not match the repository pins: ${mismatches.join("; ")}. Run npm run desktop:bootstrap.`);
  await run("python-imports", pythonPath, [
    "-c",
    "import fastapi, pydicom, sqlalchemy, uvicorn; from deepagents import create_deep_agent; from langgraph.graph.state import CompiledStateGraph; from langchain_nvidia_ai_endpoints import ChatNVIDIA; from langchain_google_genai import ChatGoogleGenerativeAI; from google import genai; print('clinical, DeepAgents/LangGraph, Gemini and NVIDIA imports ready')",
  ]);
  await run("python-consistency", pythonPath, ["-m", "pip", "check"]);
  await run("npm-version", npmCommand(), ["--version"]);
  console.log("RadSysX desktop bootstrap check passed.");
}

function findPython() {
  const configured = process.env.RADSYSX_DESKTOP_PYTHON || process.env.PYTHON;
  const candidates = configured ? [[configured]] : process.platform === "win32"
    ? [["py", "-3.12"], ["python"], ["python3"]]
    : [["python3.12"], ["python3"], ["python"]];

  for (const [command, ...args] of candidates) {
    const probe = spawnSync(command, [
      ...args,
      "-c",
      "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)",
    ], {
      cwd: workspaceRoot,
      env: publicChildEnvironment(process.env),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (probe.status === 0) {
      return { command, args };
    }
  }
  return null;
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function assertFile(filePath, label) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`${label} was not found at ${filePath}`);
  }
}

function assertDirectory(directoryPath, label) {
  if (!fs.existsSync(directoryPath) || !fs.statSync(directoryPath).isDirectory()) {
    throw new Error(`${label} was not found at ${directoryPath}`);
  }
}

function run(label, command, args) {
  console.log(`[${label}] ${command} ${args.join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: workspaceRoot,
      env: label === "doctor" ? process.env : label === "npm"
        ? npmInstallEnvironment(process.env, workspaceRoot, command) : publicChildEnvironment(process.env),
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} exited with ${code ?? "unknown status"}.`));
      }
    });
  });
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
