import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { pythonCommand } from "../src/python.mjs";
import { createRequire } from "node:module";
import { smokeEnvironment } from "./smoke-environment.mjs";

const __filename = fileURLToPath(import.meta.url);
const desktopRoot = path.resolve(path.dirname(__filename), "..");
const workspaceRoot = path.resolve(desktopRoot, "..");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "radsysx-desktop-ui-import-smoke-"));
const fixtureRoot = path.join(tmpRoot, "fixtures");
const realCodexAcceptance = process.argv.includes('--real-codex');
// A fresh disposable DB beside the signed-in desktop DB reuses its OS-keyring
// namespace. Neither credential values nor the user's application DB are read.
const dbPath = realCodexAcceptance ? path.join(path.resolve(process.env.RADSYSX_CODEX_ACCEPTANCE_ACCOUNT_DIR ?? path.join(workspaceRoot, 'backend')), path.basename(tmpRoot)+'.db') : path.join(tmpRoot, "clinical.db");
const maxStartupMs = Number.parseInt(process.env.RADSYSX_UI_IMPORT_SMOKE_STARTUP_MS ?? "120000", 10);
const manyDicomCount = 32;
const smokeMode = resolveSmokeMode();
const aiViewerSmoke = smokeMode === "local-start" && process.argv.includes("--ai-live");
const audioPlaybackSmoke = process.argv.includes("--audio-playback");
const studyInventorySmoke = process.argv.includes("--study-inventory");
const studyExplorationSmoke = process.argv.includes("--study-exploration");
const visionSmoke = process.argv.includes("--vision");
const evidenceReviewSmoke = process.argv.includes("--evidence-review");
const credentialsSmoke = process.argv.includes("--credentials");
const realOpenAiAcceptance = process.argv.includes("--real-openai");
const aiProviderId = process.argv.includes("--openai") || realOpenAiAcceptance ? "openai" : "gemini";
const pickerSmokeModes = new Set([
  "local-start-nondicom",
  "picker-files",
  "picker-folder",
  "picker-large-folder",
  "picker-many-folder",
]);

let desktopProcess = null;
let desktopPublicBaseUrl = null;

function resolveSmokeMode() {
  if (process.argv.includes("--local-start-nondicom")) {
    return "local-start-nondicom";
  }
  if (process.argv.includes("--local-start-drop")) {
    return "local-start-drop";
  }
  if (process.argv.includes("--local-start")) {
    return "local-start";
  }
  if (process.argv.includes("--viewer-launch")) {
    return "viewer-launch";
  }
  if (process.argv.includes("--picker-many-folder")) {
    return "picker-many-folder";
  }
  if (process.argv.includes("--picker-large-folder")) {
    return "picker-large-folder";
  }
  if (process.argv.includes("--picker-files")) {
    return "picker-files";
  }
  if (process.argv.includes("--picker-folder")) {
    return "picker-folder";
  }
  return "drag-drop";
}

async function main() {
  try {
    if (realCodexAcceptance && (!studyExplorationSmoke || smokeMode !== 'local-start' || visionSmoke || aiViewerSmoke || realOpenAiAcceptance)) throw Error('--real-codex requires --local-start --study-exploration without fixture or voice flags.');
    if (studyInventorySmoke && (!visionSmoke || realOpenAiAcceptance)) throw new Error("--study-inventory requires synthetic --local-start --vision.");
    if (visionSmoke && (smokeMode !== "local-start" || realOpenAiAcceptance || aiViewerSmoke)) throw new Error("--vision requires synthetic --local-start without voice.");
    if (evidenceReviewSmoke && (!aiViewerSmoke || realOpenAiAcceptance)) throw new Error("--evidence-review requires synthetic --local-start --ai-live.");
    if (audioPlaybackSmoke && (smokeMode !== "local-start" || realOpenAiAcceptance)) throw new Error("--audio-playback requires --local-start and is synthetic-only.");
    if (credentialsSmoke && (!aiViewerSmoke || realOpenAiAcceptance)) throw new Error("--credentials requires --local-start --ai-live and is synthetic-only.");
    if (realOpenAiAcceptance && smokeMode !== "viewer-launch") throw new Error("--real-openai requires --viewer-launch and uses a real provider with synthetic data.");
    if (aiProviderId === "openai" && !aiViewerSmoke && !realOpenAiAcceptance) throw new Error("--openai requires --local-start --ai-live.");
    fs.mkdirSync(fixtureRoot, { recursive: true });

    generateFixtures(fixtureRoot, {
      largePayload: smokeMode === "picker-large-folder",
      manyDicomCount: smokeMode === "picker-many-folder" ? manyDicomCount : 0,
    });
    if(studyExplorationSmoke){const built=spawnSync(pythonCommand(workspaceRoot),[path.join(desktopRoot,'scripts/study-exploration-fixtures.py'),'--output',path.join(fixtureRoot,'study')],{encoding:'utf8'});if(built.status!==0)throw Error('Synthetic study generation failed');}
    const runtime = await startDesktopRuntime();
    if (aiViewerSmoke || studyInventorySmoke) await compileAdapterProbe();
    if (audioPlaybackSmoke) await compileAudioProbe();
    const result = await runUiImportSmoke(runtime.publicBaseUrl, runtime.debugPort);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  } finally {
    await stopDesktopRuntime();
    if (realCodexAcceptance) for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath+suffix, {force:true});
    if (process.env.RADSYSX_KEEP_UI_IMPORT_SMOKE_TMP === "1") {
      console.log(`Kept UI smoke workspace at ${tmpRoot}`);
    } else {
      fs.rmSync(tmpRoot, { force: true, recursive: true });
    }
  }
}

function electronCommand() {
  return path.join(
    workspaceRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "electron.cmd" : "electron",
  );
}

async function findAvailablePort(preferredPort, usedPorts = new Set()) {
  for (let candidate = preferredPort; candidate < preferredPort + 100; candidate += 1) {
    if (usedPorts.has(candidate)) {
      continue;
    }
    if (await canListen(candidate)) {
      usedPorts.add(candidate);
      return candidate;
    }
  }

  throw new Error(`Unable to find an available local port near ${preferredPort}.`);
}

function canListen(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

function generateFixtures(outputDir, { largePayload = false, manyDicomCount = 0 } = {}) {
  const python = spawnSync(
    pythonCommand(workspaceRoot),
    [
      "-c",
      `
import base64
import gzip
import struct
import sys
import zipfile
from pathlib import Path

import pydicom
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian, MediaStorageDirectoryStorage, generate_uid

root = Path(sys.argv[1])
large_payload = sys.argv[2] == "large"
many_dicom_count = int(sys.argv[3])
root.mkdir(parents=True, exist_ok=True)

study_uid = "1.2.826.0.1.3680043.10.54321.910"
series_uid = "1.2.826.0.1.3680043.10.54321.911"
sop_uid = "1.2.826.0.1.3680043.10.54321.912"

file_meta = FileMetaDataset()
file_meta.MediaStorageSOPClassUID = CTImageStorage
file_meta.MediaStorageSOPInstanceUID = sop_uid
file_meta.TransferSyntaxUID = ExplicitVRLittleEndian

dataset = FileDataset(None, {}, file_meta=file_meta, preamble=b"\\0" * 128)
dataset.SOPClassUID = CTImageStorage
dataset.SOPInstanceUID = sop_uid
dataset.StudyInstanceUID = study_uid
dataset.SeriesInstanceUID = series_uid
dataset.Modality = "CT"
dataset.PatientID = "SMOKE-DO-NOT-LOG"
dataset.Rows = 2
dataset.Columns = 2
dataset.SamplesPerPixel = 1
dataset.PhotometricInterpretation = "MONOCHROME2"
dataset.BitsAllocated = 8
dataset.BitsStored = 8
dataset.HighBit = 7
dataset.PixelRepresentation = 0
dataset.PixelData = bytes([0, 1, 2, 3])
dataset.save_as(root / "SCAN1DCM", enforce_file_format=True)

if many_dicom_count:
    many_root = root / "nested-dicom" / "series-a"
    many_root.mkdir(parents=True, exist_ok=True)
    many_series_uid = "1.2.826.0.1.3680043.10.54321.913"
    for index in range(1, many_dicom_count + 1):
        many_sop_uid = f"1.2.826.0.1.3680043.10.54321.{2000 + index}"
        many_meta = FileMetaDataset()
        many_meta.MediaStorageSOPClassUID = CTImageStorage
        many_meta.MediaStorageSOPInstanceUID = many_sop_uid
        many_meta.TransferSyntaxUID = ExplicitVRLittleEndian

        many_dataset = FileDataset(None, {}, file_meta=many_meta, preamble=b"\\0" * 128)
        many_dataset.SOPClassUID = CTImageStorage
        many_dataset.SOPInstanceUID = many_sop_uid
        many_dataset.StudyInstanceUID = study_uid
        many_dataset.SeriesInstanceUID = many_series_uid
        many_dataset.Modality = "CT"
        many_dataset.PatientID = "SMOKE-DO-NOT-LOG"
        many_dataset.InstanceNumber = index + 1
        many_dataset.Rows = 2
        many_dataset.Columns = 2
        many_dataset.SamplesPerPixel = 1
        many_dataset.PhotometricInterpretation = "MONOCHROME2"
        many_dataset.BitsAllocated = 8
        many_dataset.BitsStored = 8
        many_dataset.HighBit = 7
        many_dataset.PixelRepresentation = 0
        many_dataset.PixelData = bytes(((index + offset) % 256 for offset in range(4)))
        many_dataset.save_as(many_root / f"IM{index:06d}", enforce_file_format=True)

directory_meta = FileMetaDataset()
directory_meta.MediaStorageSOPClassUID = MediaStorageDirectoryStorage
directory_meta.MediaStorageSOPInstanceUID = generate_uid()
directory_meta.TransferSyntaxUID = ExplicitVRLittleEndian

dicomdir = FileDataset(None, {}, file_meta=directory_meta, preamble=b"\\0" * 128)
dicomdir.SOPClassUID = MediaStorageDirectoryStorage
dicomdir.SOPInstanceUID = directory_meta.MediaStorageSOPInstanceUID
record = Dataset()
record.DirectoryRecordType = "IMAGE"
record.ReferencedFileID = ["SCAN1DCM"]
dicomdir.DirectoryRecordSequence = Sequence([record])
dicomdir.save_as(root / "DICOMDIR", enforce_file_format=True)

header = bytearray(352)
header[0:4] = (348).to_bytes(4, "little")
header[40:56] = struct.pack("<8h", 3, 2, 3, 4, 1, 1, 1, 1)
header[70:72] = (2).to_bytes(2, "little", signed=True)
header[72:74] = (8).to_bytes(2, "little", signed=True)
header[108:112] = struct.pack("<f", 352.0)
header[344:348] = b"n+1\\0"
voxels = bytes(range(24))
(root / "volume.nii").write_bytes(bytes(header) + voxels)
(root / "volume.nii.gz").write_bytes(gzip.compress(bytes(header) + voxels))
paired_header = bytearray(header)
paired_header[108:112] = struct.pack("<f", 0.0)
paired_header[344:348] = b"ni1\\0"
(root / "paired.hdr").write_bytes(bytes(paired_header))
(root / "paired.img").write_bytes(voxels)
nrrd_bytes = (
    b"NRRD0005\\n"
    b"# synthetic PHI-free local imaging UI smoke volume\\n"
    b"type: uint8\\n"
    b"dimension: 3\\n"
    b"sizes: 2 3 4\\n"
    b"encoding: raw\\n"
    b"endian: little\\n\\n"
    + voxels
)
(root / "segmentation.nrrd").write_bytes(nrrd_bytes)
if large_payload:
    large_header = bytearray(352)
    large_header[0:4] = (348).to_bytes(4, "little")
    large_header[40:56] = struct.pack("<8h", 3, 256, 256, 128, 1, 1, 1, 1)
    large_header[70:72] = (2).to_bytes(2, "little", signed=True)
    large_header[72:74] = (8).to_bytes(2, "little", signed=True)
    large_header[108:112] = struct.pack("<f", 352.0)
    large_header[344:348] = b"n+1\\0"
    pattern = bytes(range(256))
    remaining = 256 * 256 * 128
    with (root / "large-volume.nii").open("wb") as handle:
        handle.write(bytes(large_header))
        while remaining > 0:
            chunk = pattern[: min(len(pattern), remaining)]
            handle.write(chunk)
            remaining -= len(chunk)
png_bytes = (
    b"\\x89PNG\\r\\n\\x1a\\n"
    b"\\x00\\x00\\x00\\rIHDR"
    b"\\x00\\x00\\x00\\x01\\x00\\x00\\x00\\x01\\x08\\x02\\x00\\x00\\x00"
    b"\\x90wS\\xde"
    b"\\x00\\x00\\x00\\x0cIDATx\\x9cc\\xf8\\xff\\xff?\\x00\\x05\\xfe\\x02\\xfe"
    b"\\xdc\\xccY\\xe7"
    b"\\x00\\x00\\x00\\x00IEND\\xaeB\\x60\\x82"
)
(root / "slice.png").write_bytes(png_bytes)
(root / "slice.jpeg").write_bytes(base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUG"
    "CQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA"
    "/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEA"
    "AD8AVN//2Q=="
))
tiff_entries = [
    struct.pack("<HHI", 256, 4, 1) + struct.pack("<I", 2),
    struct.pack("<HHI", 257, 4, 1) + struct.pack("<I", 3),
    struct.pack("<HHI", 258, 3, 1) + struct.pack("<H", 8) + b"\\x00\\x00",
]
(root / "slice.tiff").write_bytes(
    b"II"
    + struct.pack("<HI", 42, 8)
    + struct.pack("<H", len(tiff_entries))
    + b"".join(tiff_entries)
    + struct.pack("<I", 0)
)
with zipfile.ZipFile(root / "archive.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("zipped-volume.nii", bytes(header) + voxels)
    archive.writestr("zipped-slice.png", png_bytes)
`,
      outputDir,
      largePayload ? "large" : "standard",
      String(manyDicomCount),
    ],
    {
      cwd: workspaceRoot,
      encoding: "utf-8",
    },
  );

  if (python.status !== 0) {
    throw new Error(
      [
        "Unable to generate local imaging UI smoke fixtures.",
        python.stdout,
        python.stderr,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
}

async function startDesktopRuntime() {
  const usedPorts = new Set();
  const appPort = await findAvailablePort(
    Number.parseInt(process.env.RADSYSX_DESKTOP_PORT ?? "37100", 10),
    usedPorts,
  );
  const frontendPort = await findAvailablePort(
    Number.parseInt(process.env.RADSYSX_DESKTOP_FRONTEND_PORT ?? "37110", 10),
    usedPorts,
  );
  const backendPort = await findAvailablePort(
    Number.parseInt(process.env.RADSYSX_DESKTOP_BACKEND_PORT ?? "37180", 10),
    usedPorts,
  );
  const debugPort = await findAvailablePort(
    Number.parseInt(process.env.RADSYSX_DESKTOP_DEBUG_PORT ?? "37190", 10),
    usedPorts,
  );

  const env = {
    ...smokeEnvironment(tmpRoot, dbPath),
    RADSYSX_DESKTOP_PORT: String(appPort),
    RADSYSX_DESKTOP_FRONTEND_PORT: String(frontendPort),
    RADSYSX_DESKTOP_BACKEND_PORT: String(backendPort),
    RADSYSX_LOCAL_IMAGING_ENABLED: "true",
    RADSYSX_DESKTOP_SMOKE_HIDDEN: studyExplorationSmoke ? "1" : process.env.RADSYSX_DESKTOP_SMOKE_HIDDEN ?? "0",
    ...(aiViewerSmoke || audioPlaybackSmoke || visionSmoke ? {
      RADSYSX_APP_MODE: "pilot", RADSYSX_AI_ENABLED: "true", RADSYSX_GEMINI_API_KEY: "synthetic-unused-key",
      RADSYSX_OPENAI_API_KEY: "synthetic-unused-key",
      RADSYSX_TYPESAFE_AI_API_KEY: "synthetic-unused-key", RADSYSX_NVIDIA_API_KEY: "synthetic-unused-key",
      RADSYSX_RESEARCH_PROVIDER: "gemini",
      RADSYSX_DESKTOP_VISION_FIXTURE: visionSmoke ? "1" : "0",
      RADSYSX_DESKTOP_EVIDENCE_FIXTURE: evidenceReviewSmoke ? "1" : "0",
      RADSYSX_DESKTOP_BACKEND_APP: "backend.clinical.ai_fixture_server:app",
    } : {}),
    ...(realOpenAiAcceptance || realCodexAcceptance ? { RADSYSX_APP_MODE: "pilot", RADSYSX_AI_ENABLED: "true", RADSYSX_DESKTOP_BACKEND_APP: "backend.server:app" } : {}),
    ...(pickerSmokeModes.has(smokeMode)
      ? { RADSYSX_DESKTOP_PICKER_TEST_PATHS: JSON.stringify(pickerTestPathsForSmokeMode()) }
      : {}),
  };

  return new Promise((resolve, reject) => {
    desktopProcess = spawn(
      electronCommand(),
      [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(tmpRoot, "profile")}`,
        ...(aiViewerSmoke || audioPlaybackSmoke || visionSmoke || realOpenAiAcceptance ? ["--use-fake-device-for-media-stream"] : []), desktopRoot],
      {
        cwd: workspaceRoot,
        detached: process.platform !== "win32",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const startedAt = Date.now();
    let settled = false;
    const logs = [];
    const timeout = setInterval(() => {
      if (settled) {
        return;
      }
      if (Date.now() - startedAt > maxStartupMs) {
        settled = true;
        clearInterval(timeout);
        reject(new Error(`Desktop runtime did not become ready.\n${logs.slice(-80).join("\n")}`));
      }
    }, 500);
    timeout.unref();

    const handleOutput = (scope, chunk) => {
      const lines = String(chunk).split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        const entry = `[${scope}] ${line}`;
        logs.push(entry);
        console.log(entry);
        const match = line.match(/RadSysX desktop is ready at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match && !settled) {
          settled = true;
          desktopPublicBaseUrl = match[1];
          clearInterval(timeout);
          resolve({ publicBaseUrl: match[1], debugPort });
        }
      }
    };

    desktopProcess.stdout?.on("data", (chunk) => handleOutput("desktop", chunk));
    desktopProcess.stderr?.on("data", (chunk) => handleOutput("desktop", chunk));
    desktopProcess.once("error", (error) => {
      if (!settled) {
        settled = true;
        clearInterval(timeout);
        reject(error);
      }
    });
    desktopProcess.once("exit", (code, signal) => {
      if (!settled) {
        settled = true;
        clearInterval(timeout);
        reject(new Error(`Desktop runtime exited early with ${signal ?? code ?? "unknown"}.`));
      }
    });
  });
}

async function runUiImportSmoke(publicBaseUrl, debugPort) {
  const target = await waitForDebugTarget(debugPort);
  const cdp = await CdpClient.connect(target.webSocketDebuggerUrl);

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    const cloudMedia = { audioBytes: 0, audioFrames: 0, audioMarkers: 0, assistantTranscripts: 0, screenFrames: 0 };
    if (realOpenAiAcceptance) {
      const liveSockets = new Set();
      cdp.on("Network.webSocketCreated", event => {
        if (new URL(event.url).pathname.startsWith('/api/ai/sidebar/sessions/')) liveSockets.add(event.requestId);
      });
      cdp.on("Network.webSocketFrameReceived", event => {
        if (!liveSockets.has(event.requestId)) return;
        const { opcode, payloadData } = event.response;
        if (opcode === 2) {
          // Count transient PCM without retaining, printing or writing its payload.
          cloudMedia.audioFrames++;
          cloudMedia.audioBytes += Math.floor(payloadData.length * 3 / 4) - (payloadData.endsWith('==') ? 2 : payloadData.endsWith('=') ? 1 : 0);
        } else if (opcode === 1) {
          const message = JSON.parse(payloadData);
          if (message.kind === 'audio_chunk') cloudMedia.audioMarkers++;
          if (message.kind === 'transcript' && message.role === 'assistant' && message.text) cloudMedia.assistantTranscripts++;
        }
      });
      cdp.on("Network.webSocketFrameSent", event => {
        if (liveSockets.has(event.requestId) && event.response.opcode === 1 && JSON.parse(event.response.payloadData).kind === 'screen') cloudMedia.screenFrames++;
      });
      await cdp.send("Network.enable");
    }
    await cdp.send('Page.enable');
    let rendererExceptions = 0, contextLosses = 0;
    cdp.on('Runtime.consoleAPICalled', params => {
      const text = params.args?.[0]?.value;
      if (typeof text !== 'string') return;
      if (text.startsWith('study-phase:')) console.log(text);
      if (text.startsWith('CornerstoneRender: WebGL context lost')) contextLosses++;
    });
    cdp.on("Inspector.detached", params => console.log('[smoke] inspector detached:', params.reason));
    cdp.on("Page.frameNavigated", params => { if (!params.frame.parentId) console.log('[smoke] main frame:', new URL(params.frame.url).pathname); });
    cdp.on("Runtime.exceptionThrown", (params) => {
      rendererExceptions++;
      const details = params.exceptionDetails;
      const location = details?.url
        ? `${details.url}:${(details.lineNumber ?? 0) + 1}:${(details.columnNumber ?? 0) + 1}`
        : "";
      const description = details?.exception?.description ?? details?.text;
      if (description) {
        console.log(`[renderer:exception] ${location} ${description}`.trim());
      }
    });
    await waitForRendererCondition(
      cdp,
      `window.location.origin === ${JSON.stringify(publicBaseUrl)} &&
        document.readyState !== "loading"`,
      "settled desktop renderer",
    );

    if (smokeMode === "local-start") {
      const localStartResult = await runLocalStartSmoke(cdp, publicBaseUrl);
      if (credentialsSmoke) await evaluateInRenderer(cdp, `(${exerciseCredentials.toString()})("before")`, 45000);
      let credentialScreenshotPath;
      if (credentialsSmoke && process.env.RADSYSX_KEEP_UI_IMPORT_SMOKE_TMP === "1") {
        await evaluateInRenderer(cdp, `document.querySelector('radsysx-ai-chat-panel [data-action="credentials"]').click()`);
        await waitForRendererCondition(cdp, `!document.querySelector('radsysx-ai-chat-panel [data-action="reload-credentials"]').disabled`, "settled credential settings");
        credentialScreenshotPath = path.join(tmpRoot, "synthetic-api-key-settings.png");
        const screenshot = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(credentialScreenshotPath, Buffer.from(screenshot.data, "base64"));
        await evaluateInRenderer(cdp, `document.querySelector('radsysx-ai-chat-panel [data-action="close-credentials"]').click()`);
      }
      const studyExploration = studyExplorationSmoke ? await evaluateInRenderer(cdp, `(${exerciseStudyExploration.toString()})(${realCodexAcceptance})`, realCodexAcceptance ? 660000 : 150000) : undefined;
      if (realCodexAcceptance) {
        const marker = Number(fs.readFileSync(path.join(fixtureRoot, 'study/expected-marker.txt'), 'utf8'));
        if (!new RegExp('Marker count:\\s*'+marker+'\\b', 'i').test(studyExploration.answer)) throw Error('The real model did not identify the private random marker count.');
        studyExploration.pixelMarkerVerified = true;
      }
      const visionState = visionSmoke && !studyExplorationSmoke ? await evaluateInRenderer(cdp, `(${exerciseVisionWithoutVoice.toString()})()`, 45000) : undefined;
      const textState = evidenceReviewSmoke ? await evaluateInRenderer(cdp, `(${exerciseTextWithoutVoice.toString()})()`, 45000) : undefined;
      if (aiViewerSmoke) console.log('[smoke] actual sidebar live path');
      const aiLiveState = aiViewerSmoke ? await evaluateInRenderer(cdp, `(${exerciseLiveViewer.toString()})(${JSON.stringify(aiProviderId)}, ${evidenceReviewSmoke})`, 45000) : undefined;
      let evidenceState;
      if (evidenceReviewSmoke) {
        const prepared = await evaluateInRenderer(cdp, `(${exerciseEvidenceReview.toString()})("prepare")`, 45000);
        await cdp.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9 });
        await cdp.send('Input.dispatchKeyEvent', { type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9 });
        const keyboardReady = await evaluateInRenderer(cdp, `document.activeElement?.dataset.evidenceAction === 'start'`);
        if (!keyboardReady) throw new Error('Keyboard Tab did not reach Start Jev review from confirmation');
        evidenceState = await evaluateInRenderer(cdp, `(${exerciseEvidenceReview.toString()})("run", ${JSON.stringify(prepared)})`, 55000);
        const clip = await evaluateInRenderer(cdp, `(()=>{const r=document.querySelector('radsysx-ai-chat-panel').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()`);
        const capture = await cdp.send('Page.captureScreenshot', { format:'png', clip });
        const evidenceScreenshot = path.join(tmpRoot, 'synthetic-jev-review.png');
        fs.writeFileSync(evidenceScreenshot, Buffer.from(capture.data,'base64'));
        const cleanup = await evaluateInRenderer(cdp, `(${exerciseEvidenceReview.toString()})("delete", ${JSON.stringify(evidenceState)})`, 20000);
        evidenceState = { ...evidenceState, ...cleanup, keyboardReady, evidenceScreenshot };
      }
      const credentialsState = credentialsSmoke ? await evaluateInRenderer(cdp, `(${exerciseCredentials.toString()})("after")`, 45000) : undefined;
      let studyInventory;
      if (studyInventorySmoke) {
        await evaluateInRenderer(cdp, fs.readFileSync(path.join(tmpRoot, "adapter-probe.js"), "utf8"), 30000);
        studyInventory = await evaluateInRenderer(cdp, `(() => {
          const managers=window.__RADSYSX_OHIF_MANAGERS__;
          const adapter=new window.__RadSysXSmokeAdapter.OHIFAdapter();adapter.bind(managers);
          const services=managers.servicesManager.services;
          const buttons=services.toolbarService.state.buttons;
          const active=services.viewportGridService.getActiveViewportId();
          const group=services.toolGroupService.getToolGroupForViewport(active);
          return {controls:Object.values(buttons).map(b=>({id:b.id,enabled:b.props?.disabled!==true,visible:b.props?.visible!==false})),
            nativeTools:Object.keys(group?.getToolInstances?.()??{})};
        })()`, 30000);
        studyInventory.capabilities = await evaluateInRenderer(cdp, `(async()=>{const a=new window.__RadSysXSmokeAdapter.OHIFAdapter();a.bind(window.__RADSYSX_OHIF_MANAGERS__);return (await a.execute('viewer_get_capabilities',{})).capabilities;})()`, 30000);
        if(studyExplorationSmoke) studyInventory.targetedActions = await evaluateInRenderer(cdp, `(${exerciseTargetedReading.toString()})()`, 30000);
      }
      let adapterState;
      if (aiViewerSmoke) {
        await evaluateInRenderer(cdp, fs.readFileSync(path.join(tmpRoot, "adapter-probe.js"), "utf8"), 30000);
        adapterState = await evaluateInRenderer(cdp, `(${exerciseAdapter.toString()})()`, 45000);
      }
      let audioPlaybackState;
      if (audioPlaybackSmoke) {
        await evaluateInRenderer(cdp, fs.readFileSync(path.join(tmpRoot, "audio-probe.js"), "utf8"), 30000);
        audioPlaybackState = await evaluateInRenderer(cdp, `(${exerciseAudioPlayback.toString()})()`, 60000, true);
      }
      let screenshotPath;
      if (process.env.RADSYSX_KEEP_UI_IMPORT_SMOKE_TMP === "1") {
        screenshotPath = path.join(tmpRoot, "synthetic-viewer-sidebar.png");
        const screenshot = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(screenshotPath, Buffer.from(screenshot.data, "base64"));
      }
      if (studyExplorationSmoke) {
        await evaluateInRenderer(cdp, `setTimeout(() => document.querySelector('a[aria-label="RadSysX home"]').click(), 50); true`);
        await waitForRendererCondition(cdp, `location.pathname === '/viewer/local' && !!document.querySelector('input[type="file"]')`, "logo returns to local loader");
        studyExploration.logoReturnsHome = true;
        if (rendererExceptions || contextLosses) {
          throw new Error(`Study exploration had ${rendererExceptions} renderer exceptions and ${contextLosses} WebGL context losses.`);
        }
      }
      return {
        ok: true,
        smokeMode,
        publicBaseUrl,
        ...localStartResult,
        ...(screenshotPath ? { screenshotPath } : {}),
        ...(credentialScreenshotPath ? { credentialScreenshotPath } : {}),
        ...(aiLiveState ? { aiLiveState } : {}),
        ...(evidenceState ? { evidenceState } : {}),
        ...(visionState ? { visionState } : {}),
        ...(textState ? { textState } : {}),
        ...(credentialsState ? { credentialsState } : {}),
        ...(adapterState ? { adapterState } : {}),
        ...(studyInventory ? { studyInventory } : {}),
        ...(studyExploration ? {studyExploration}:{}),
        ...(audioPlaybackState ? { audioPlaybackState } : {}),
      };
    }
    if (smokeMode === "local-start-drop") {
      const localStartResult = await runLocalStartDropSmoke(cdp, publicBaseUrl);
      return {
        ok: true,
        smokeMode,
        publicBaseUrl,
        ...localStartResult,
      };
    }
    if (smokeMode === "local-start-nondicom") {
      const localStartResult = await runLocalStartNonDicomSmoke(cdp, publicBaseUrl);
      return {
        ok: true,
        smokeMode,
        publicBaseUrl,
        ...localStartResult,
      };
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
    await evaluateInRenderer(
      cdp,
      `fetch("/api/auth/local-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username: "demo-radiologist" })
      }).then(async (response) => {
        if (!response.ok) {
          throw new Error(await response.text());
        }
        return response.status;
      })`,
      30000,
    );
    await evaluateInRenderer(
      cdp,
      `window.location.assign("/worklist")`,
      30000,
    );
    await waitForRendererCondition(
      cdp,
      `window.location.pathname === "/worklist" &&
        Boolean(document.querySelector('[data-testid="local-import-panel"]'))`,
      "hydrated worklist local import panel",
    );

    const result = await evaluateInRenderer(
      cdp,
      `(${uiSmokeInRenderer.toString()})(${JSON.stringify(readFixturePayloads())}, ${JSON.stringify(smokeMode)})`,
      120000,
    );
    const viewerLaunch = smokeMode === "viewer-launch"
      ? await verifyImportedDicomViewerLaunch(cdp, result.dicomStudyUid)
      : null;
    let liveAcceptance;
    if (realOpenAiAcceptance) {
      await verifyAiChatPanel(cdp);
      liveAcceptance = await evaluateInRenderer(cdp, `(${exerciseRealOpenAiViewer.toString()})()`, 180000);
      liveAcceptance.approvalScreenshotPath = path.join(tmpRoot, 'real-openai-report-approval.png');
      const approvalScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(liveAcceptance.approvalScreenshotPath, Buffer.from(approvalScreenshot.data, 'base64'));
      Object.assign(liveAcceptance, await evaluateInRenderer(cdp, `(${approveRealOpenAiReport.toString()})(${JSON.stringify(liveAcceptance.reportProposalId)})`, 90000));
      if (!cloudMedia.audioBytes || cloudMedia.audioMarkers !== cloudMedia.audioFrames || !cloudMedia.assistantTranscripts || !cloudMedia.screenFrames) throw new Error(`Real OpenAI media evidence incomplete: ${JSON.stringify(cloudMedia)}`);
      liveAcceptance.media = cloudMedia;
      liveAcceptance.screenshotPath = path.join(tmpRoot, 'real-openai-synthetic-viewer.png');
      const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(liveAcceptance.screenshotPath, Buffer.from(screenshot.data, 'base64'));
    }

    return {
      ok: true,
      smokeMode,
      publicBaseUrl,
      ...result,
      ...(viewerLaunch ? { viewerLaunch } : {}),
      ...(liveAcceptance ? { liveAcceptance } : {}),
    };
  } finally {
    cdp.close();
  }
}

async function runLocalStartSmoke(cdp, publicBaseUrl) {
  const localViewerState = await waitForStandaloneLocalViewer(cdp, publicBaseUrl);
  console.log("[smoke] importing synthetic local study");
  const importState = await evaluateInRenderer(
    cdp,
    `(${loadOhifLocalDicomInputInRenderer.toString()})(${JSON.stringify(readDicomFixturePayloads())})`,
    30000,
  ).catch(error=>{if(String(error.message).includes("navigated or closed"))return {navigationDuringImport:true};throw error;});

  console.log("[smoke] waiting for rendered synthetic study");
  const viewerState = await verifyStandaloneLocalDicomViewer(cdp);
  return {
    importPath: "ohif-local-input",
    localViewerState,
    importState,
    viewerState,
  };
}

async function runLocalStartDropSmoke(cdp, publicBaseUrl) {
  const localViewerState = await waitForStandaloneLocalViewer(cdp, publicBaseUrl);
  const dropState = await evaluateInRenderer(
    cdp,
    `(${dispatchOhifLocalDicomDropInRenderer.toString()})(${JSON.stringify(readDicomFixturePayloads())})`,
    30000,
  );

  const viewerState = await verifyStandaloneLocalDicomViewer(cdp);
  return {
    importPath: "ohif-local-drop",
    localViewerState,
    dropState,
    viewerState,
  };
}

async function runLocalStartNonDicomSmoke(cdp, publicBaseUrl) {
  const localViewerState = await waitForStandaloneLocalViewer(cdp, publicBaseUrl);
  await evaluateInRenderer(
    cdp,
    `fetch("/api/auth/local-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username: "demo-radiologist" })
    }).then(async (response) => {
      if (!response.ok) {
        throw new Error(await response.text());
      }
      window.location.assign("/worklist");
      return response.status;
    })`,
    30000,
  );

  await waitForRendererCondition(
    cdp,
    `window.location.pathname === "/worklist" &&
      Boolean(document.querySelector('[data-testid="local-import-panel"]'))`,
    "local-start non-DICOM worklist import panel",
    90000,
  );
  await evaluateInRenderer(cdp, `(${clickWorklistImportFilesInRenderer.toString()})()`, 30000);
  await waitForRendererCondition(
    cdp,
    `window.location.pathname === "/worklist" &&
      Array.from(document.querySelectorAll('[data-testid="worklist-row"]'))
        .some((row) => row.innerText.includes("Local NIFTI import") &&
          Boolean(row.querySelector('[data-testid="inspect-local-study"]')) &&
          !row.querySelector('[data-testid="open-viewer"]'))`,
    "inspection-only non-DICOM worklist row",
    90000,
  );
  await evaluateInRenderer(cdp, `(${clickLocalNiftiInspectInRenderer.toString()})()`, 30000);
  await waitForRendererCondition(
    cdp,
    `window.location.pathname === "/worklist" &&
      Boolean(document.querySelector('[data-testid="local-assets-panel"]'))`,
    "local-start non-DICOM worklist inspection panel",
    90000,
  );

  const inspection = await evaluateInRenderer(
    cdp,
    `(${localStartNonDicomInspectionInRenderer.toString()})()`,
    120000,
  );

  return {
    importPath: "ohif-local-to-worklist-nondicom",
    localViewerState,
    inspection,
  };
}

async function waitForStandaloneLocalViewer(cdp, publicBaseUrl) {
  await waitForRendererCondition(
    cdp,
    `window.location.origin === ${JSON.stringify(publicBaseUrl)} &&
      window.location.pathname === "/viewer/local" &&
      window.__RADSYSX_LOCAL_VIEWER_READY__ === true &&
      !document.getElementById("radsysx-loader") &&
      document.body.innerText.includes("Drag and drop your DICOM files")`,
    "desktop standalone OHIF local viewer",
    90000,
  );

  const localViewerState = await evaluateInRenderer(
    cdp,
    `(() => ({
      href: window.location.href,
      pathname: window.location.pathname,
      documentTitle: document.title,
      localQueryPresent: new URL(window.location.href).searchParams.has("local"),
      loaderPresent: Boolean(document.getElementById("radsysx-loader")),
      localViewerReady: window.__RADSYSX_LOCAL_VIEWER_READY__ === true,
      localViewer: window.__RADSYSX_LOCAL_VIEWER__ === true,
      launchPresent: Boolean(window.__RADSYSX_LAUNCH__),
      localStartCardPresent: Boolean(document.querySelector('[data-testid="radsysx-local-start-card"]')),
      localShellBackdropPresent: Boolean(document.getElementById("radsysx-local-shell-backdrop")),
      localUploadModalPresent: Boolean(document.querySelector('[data-radsysx-local-upload-modal="true"]')),
      loadFilesPresent: Array.from(document.querySelectorAll("button"))
        .some((button) => button.innerText.trim() === "Load files"),
      loadFoldersPresent: Array.from(document.querySelectorAll("button"))
        .some((button) => button.innerText.trim() === "Load folders"),
      bodyText: document.body.innerText.slice(0, 800)
    }))()`,
    30000,
  );

  const isolated = await evaluateInRenderer(cdp, `
    typeof window.radsysxDesktop?.importLocalImaging === "function" &&
    typeof window.require === "undefined" && !window.process?.versions?.node
  `, 5000);
  if (!isolated) throw new Error("Desktop bridge or renderer isolation check failed.");
  if (localViewerState.localQueryPresent) {
    throw new Error(`Local query was not stripped from the visible viewer URL: ${localViewerState.href}`);
  }
  if (localViewerState.documentTitle !== "RadSysX") {
    throw new Error(`Viewer document title was not RadSysX: ${JSON.stringify(localViewerState)}`);
  }
  if (localViewerState.loaderPresent || localViewerState.localStartCardPresent) {
    throw new Error(`Desktop local viewer is still blocked by an intermediate overlay: ${JSON.stringify(localViewerState)}`);
  }
  if (!localViewerState.localShellBackdropPresent || !localViewerState.localUploadModalPresent) {
    throw new Error(`Desktop local viewer did not show the branded upload modal shell: ${JSON.stringify(localViewerState)}`);
  }
  if (!localViewerState.localViewerReady || !localViewerState.localViewer) {
    throw new Error(
      `Desktop local viewer did not expose standalone OHIF local state: ${JSON.stringify(localViewerState)}`,
    );
  }
  if (localViewerState.launchPresent) {
    throw new Error(`Desktop local viewer unexpectedly created a governed launch: ${JSON.stringify(localViewerState)}`);
  }
  if (!localViewerState.loadFilesPresent || !localViewerState.loadFoldersPresent) {
    throw new Error(`Desktop local viewer did not show OHIF local loading controls: ${JSON.stringify(localViewerState)}`);
  }
  return localViewerState;
}

function loadOhifLocalDicomInputInRenderer(fixtures) {
  const makeFile = (payload) => {
    const binary = atob(payload.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const file = new File([bytes], payload.name, { type: payload.type });
    Object.defineProperty(file, "radsysxRelativePath", {
      configurable: true,
      value: payload.relativePath,
    });
    return file;
  };

  const input = Array.from(document.querySelectorAll('input[type="file"]'))
    .find((candidate) => !candidate.webkitdirectory);
  if (!input) {
    throw new Error("OHIF local file input was missing.");
  }

  const transfer = new DataTransfer();
  for (const payload of fixtures) {
    transfer.items.add(makeFile(payload));
  }

  Object.defineProperty(input, "files", {
    configurable: true,
    value: transfer.files,
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));

  return {
    fileCount: transfer.files.length,
    inputCount: document.querySelectorAll('input[type="file"]').length,
    bodyText: document.body.innerText.slice(0, 500),
  };
}

function dispatchOhifLocalDicomDropInRenderer(fixtures) {
  const makeFile = (payload) => {
    const binary = atob(payload.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const file = new File([bytes], payload.name, { type: payload.type });
    Object.defineProperty(file, "radsysxRelativePath", {
      configurable: true,
      value: payload.relativePath,
    });
    return file;
  };

  const dropTarget = Array.from(document.querySelectorAll("div"))
    .find((candidate) => candidate.innerText?.includes("Drag and drop your DICOM files"));
  if (!dropTarget) {
    throw new Error("OHIF local DICOM drop target was missing.");
  }
  const targets = [];
  for (let node = dropTarget; node; node = node.parentElement) {
    targets.push(node);
    if (node === document.body) {
      break;
    }
  }

  const transfer = new DataTransfer();
  for (const payload of fixtures) {
    transfer.items.add(makeFile(payload));
  }
  transfer.dropEffect = "copy";
  transfer.effectAllowed = "copy";

  for (const target of targets) {
    target.dispatchEvent(new DragEvent("dragenter", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
    target.dispatchEvent(new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
    target.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
  }

  return {
    fileCount: transfer.files.length,
    targetCount: targets.length,
    targetText: dropTarget.innerText.slice(0, 500),
  };
}

function clickWorklistImportFilesInRenderer() {
  const textMatches = (value, needle) => value.toLowerCase().includes(needle.toLowerCase());
  const importPanel = document.querySelector('[data-testid="local-import-panel"]');
  if (!importPanel) {
    throw new Error("Worklist local import panel was missing.");
  }
  const button = Array.from(importPanel.querySelectorAll("button"))
    .find((candidate) => textMatches(candidate.innerText, "Import files"));
  if (!button) {
    throw new Error("Worklist Import files button was missing.");
  }
  button.click();
  return true;
}

function clickLocalNiftiInspectInRenderer() {
  const row = Array.from(document.querySelectorAll('[data-testid="worklist-row"]'))
    .find((candidate) => candidate.innerText.includes("Local NIFTI import"));
  const button = row?.querySelector('[data-testid="inspect-local-study"]');
  if (!button) {
    throw new Error("Local NIFTI inspect action was missing.");
  }
  button.click();
  return true;
}

async function verifyStandaloneLocalDicomViewer(cdp) {
  await waitForRendererCondition(
    cdp,
    `window.location.pathname === "/viewer/dicomlocal" &&
      new URL(window.location.href).searchParams.has("StudyInstanceUIDs") &&
      window.__RADSYSX_LOCAL_VIEWER__ === true &&
      !window.__RADSYSX_LAUNCH__ &&
      !document.getElementById("radsysx-loader")`,
    "standalone OHIF local DICOM viewer",
    90000,
  );

  const viewerState = await evaluateInRenderer(
    cdp,
    `(() => ({
      href: window.location.href,
      pathname: window.location.pathname,
      documentTitle: document.title,
      studyInstanceUIDs: new URL(window.location.href).searchParams.getAll("StudyInstanceUIDs"),
      datasources: new URL(window.location.href).searchParams.get("datasources"),
      localViewer: window.__RADSYSX_LOCAL_VIEWER__ === true,
      localViewerReady: window.__RADSYSX_LOCAL_VIEWER_READY__ === true,
      launchPresent: Boolean(window.__RADSYSX_LAUNCH__),
      loaderPresent: Boolean(document.getElementById("radsysx-loader")),
      workspacePanelPresent: Boolean(document.querySelector("radsysx-workspace-panel")),
      workspaceUnavailableTextSeen: document.body.innerText.includes("Viewer launch context is unavailable")
    }))()`,
    30000,
  );

  if (viewerState.launchPresent || viewerState.loaderPresent || viewerState.workspacePanelPresent) {
    throw new Error(`Standalone local viewer retained governed UI state: ${JSON.stringify(viewerState)}`);
  }
  if (viewerState.documentTitle !== "RadSysX") {
    throw new Error(`Standalone local viewer title was not RadSysX: ${JSON.stringify(viewerState)}`);
  }
  if (viewerState.workspaceUnavailableTextSeen) {
    throw new Error("Standalone local viewer showed governed workspace-unavailable copy.");
  }

  const renderProbe = await waitForViewerRenderProbe(cdp);
  const aiChatState = await verifyAiChatPanel(cdp);
  return {
    ...viewerState,
    renderProbe,
    aiChatState,
  };
}

async function compileAdapterProbe() {
  return compileLiveProbe('ohif', 'adapter-probe.js', '__RadSysXSmokeAdapter');
}

async function compileAudioProbe() {
  return compileLiveProbe('audio', 'audio-probe.js', '__RadSysXSmokeAudio');
}

async function compileLiveProbe(moduleName, filename, library) {
  // Bundle the same compiled module as production solely into this test workspace.
  // The application itself exposes no controller/adapter/audio debug global.
  const webpack = createRequire(path.join(workspaceRoot, "viewer/package.json"))("webpack");
  await new Promise((resolve, reject) => {
    const compiler = webpack({ mode: "production", target: "web", devtool: false,
      entry: path.join(workspaceRoot, `viewer/.cache/live-runtime/${moduleName}.js`),
      output: { path: tmpRoot, filename, library: { name: library, type: "var" } },
    });
    compiler.run((error, stats) => compiler.close(() => error || stats?.hasErrors()
      ? reject(error ?? new Error(stats.toString({ errors: true, warnings: false }))) : resolve()));
  });
}

async function exerciseAudioPlayback() {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const audio = new window.__RadSysXSmokeAudio.LiveAudio();
  audio.configure(24000, 24000);
  const overflows = [], receipts = [], sources = [];
  audio.onOverflow = reason => overflows.push(String(reason ?? 'overflow'));
  audio.onPlaybackStopped = items => receipts.push(...items);
  let allocations = 0;
  await audio.prepare();
  const context = audio.context;
  assert(context?.state === 'running', 'The real Electron AudioContext did not start');
  const createBuffer = context.createBuffer.bind(context), createSource = context.createBufferSource.bind(context);
  context.createBuffer = (...args) => { allocations++; return createBuffer(...args); };
  context.createBufferSource = (...args) => {
    const node = createSource(...args), record = { ended: false, stopped: false };
    sources.push(record);
    node.addEventListener('ended', () => { record.ended = true; }, { once: true });
    const stop = node.stop.bind(node);
    node.stop = (...values) => { record.stopped = true; return stop(...values); };
    return node;
  };
  const burst = (seconds, itemId) => {
    const began = performance.now();
    for (let index = 0; index < seconds * 10; index++) audio.play(new ArrayBuffer(4800), { itemId, contentIndex: 0 });
    return performance.now() - began;
  };
  try {
    const fullStart = performance.now();
    const twentySecondBurstMs = burst(20, 'complete-twenty');
    assert(twentySecondBurstMs < 1000, 'Twenty seconds of PCM did not arrive within one second');
    assert(overflows.length === 0, 'A normal twenty-second model burst triggered playback overflow');
    assert(audio.queuedMilliseconds > 19000, 'Normal speech was not buffered completely');
    while (audio.queuedMilliseconds > 0 && performance.now() - fullStart < 25000) await sleep(100);
    await sleep(200);
    const fullElapsedMs = performance.now() - fullStart;
    const fullPosition = audio.playbackPosition().find(item => item.itemId === 'complete-twenty');
    assert(fullElapsedMs >= 19500 && fullElapsedMs < 23000, 'Twenty-second PCM did not play at its normal duration');
    assert(audio.queuedMilliseconds === 0 && sources.every(source => source.ended), 'Natural playback did not finish every real audio source');
    assert(fullPosition?.audioEndMs >= 19900 && fullPosition.audioEndMs <= 20000, 'Completed audible position did not match twenty seconds');
    audio.stopOutput();

    const interruptStart = performance.now(), firstLongSource = sources.length;
    const fortyFiveSecondBurstMs = burst(45, 'interrupt-forty-five');
    assert(fortyFiveSecondBurstMs < 1000, 'Forty-five seconds of PCM did not arrive within one second');
    assert(overflows.length === 0, 'A normal forty-five-second model burst triggered playback overflow');
    const queuedAtArrivalMs = audio.queuedMilliseconds;
    assert(queuedAtArrivalMs > 44000, 'The complete forty-five-second speech burst was not queued');
    await sleep(2200);
    const actualElapsedMs = performance.now() - interruptStart, queuedBeforeStopMs = audio.queuedMilliseconds;
    audio.stopOutput();
    const interrupted = receipts.find(item => item.itemId === 'interrupt-forty-five');
    assert(interrupted?.audioEndMs > 1500 && interrupted.audioEndMs < actualElapsedMs + 100 && Math.abs(interrupted.audioEndMs - actualElapsedMs) < 600, 'Interruption acknowledged queued speech instead of actual audible time');
    assert(queuedBeforeStopMs > 41000 && audio.queuedMilliseconds === 0, 'Interruption did not clear queued speech immediately');
    assert(sources.slice(firstLongSource).every(source => source.ended || source.stopped), 'Interruption left a real audio source running');

    const beforeOversize = allocations;
    audio.play(new ArrayBuffer(61 * 24000 * 2), { itemId: 'reject-sixty-one', contentIndex: 0 });
    assert(allocations === beforeOversize && overflows.length === 1, 'More than sixty seconds must be rejected before AudioBuffer allocation');
    const beforeInclusive = allocations;
    audio.play(new ArrayBuffer(59 * 24000 * 2), { itemId: 'reject-inclusive', contentIndex: 0 });
    assert(allocations === beforeInclusive + 1 && audio.queuedMilliseconds > 58000, 'A bounded fifty-nine-second buffer should be accepted');
    audio.play(new ArrayBuffer(2 * 24000 * 2), { itemId: 'reject-inclusive', contentIndex: 0 });
    assert(allocations === beforeInclusive + 1 && overflows.length === 2, 'The sixty-second limit must include the incoming chunk before allocation');
    assert(audio.queuedMilliseconds === 0 && sources.every(source => source.ended || source.stopped), 'Hard-limit handling left audio sources running');
    return { source: 'Actual compiled LiveAudio in Electron with silent synthetic PCM; no cloud or microphone', pcmSampleRate: 24000,
      outputDeviceContextSampleRate: context.sampleRate, twentySecondBurstMs: Math.round(twentySecondBurstMs),
      fullPlaybackElapsedMs: Math.round(fullElapsedMs), fullAudibleMs: fullPosition.audioEndMs,
      fortyFiveSecondBurstMs: Math.round(fortyFiveSecondBurstMs), queuedAtArrivalMs: Math.round(queuedAtArrivalMs),
      actualElapsedBeforeStopMs: Math.round(actualElapsedMs), acknowledgedAudibleMs: interrupted.audioEndMs,
      unplayedBeforeStopMs: Math.round(queuedBeforeStopMs), normalBurstOverflows: 0, allSourcesStopped: true,
      oversizeRejectedBeforeAllocation: true, incomingChunkIncludedInLimit: true };
  } finally { audio.close(); await context.close(); }
}

async function exerciseAdapter() {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 5000;
    while (!predicate() && Date.now() < deadline) await sleep(50);
    assert(predicate(), message);
  };
  const managers = window.__RADSYSX_OHIF_MANAGERS__;
  const adapter = new window.__RadSysXSmokeAdapter.OHIFAdapter();
  adapter.bind(managers);
  const services = managers.servicesManager.services;
  const viewport = () => services.cornerstoneViewportService.getCornerstoneViewport(services.viewportGridService.getActiveViewportId());
  const close = (a, b) => Math.abs(a - b) < 0.1;
  const results = [];
  await adapter.execute('viewer_set_view', { zoom: 2, panX: 25, panY: -15, rotation: 90, invert: true, flipHorizontal: true, flipVertical: true });
  let state = adapter.context().state;
  assert(close(state.zoom, 2) && close(state.panX, 25) && close(state.panY, -15) && close(state.rotation, 90) && state.invert && state.flipHorizontal && state.flipVertical, 'Actual zoom/pan/rotation/flip/invert did not match: ' + JSON.stringify(state));
  results.push('zoom', 'pan', 'rotation', 'flip', 'invert');
  await adapter.execute('viewer_set_view', { reset: true });
  state = adapter.context().state;
  assert(close(state.zoom, 1) && close(state.panX, 0) && close(state.panY, 0) && close(state.rotation, 0) && !state.invert && !state.flipHorizontal && !state.flipVertical, 'Actual viewport reset failed: ' + JSON.stringify(state));
  results.push('reset');
  await adapter.execute('viewer_jump_to_slice', { index: 0 });
  assert(adapter.context().state.index === 0, 'Synthetic single slice jump failed');
  results.push('slice');
  await adapter.execute('viewer_set_tool', { tool: 'Length' });
  const group = services.toolGroupService.getToolGroupForViewport(viewport().id);
  assert(group.getActivePrimaryMouseButtonTool() === 'Length', 'Actual Length tool did not become active');
  await adapter.execute('viewer_set_tool', { tool: 'WindowLevel' });
  results.push('active-tool');
  await adapter.execute('viewer_set_layout', { rows: 1, columns: 2 });
  await waitFor(() => services.viewportGridService.getState().layout.numCols === 2, 'Actual two-column layout failed');
  await adapter.execute('viewer_set_layout', { rows: 1, columns: 1 });
  await waitFor(() => services.viewportGridService.getState().layout.numCols === 1 && viewport()?.element?.isConnected && viewport()?.getImageIds?.()?.length === 1, 'Actual layout restore failed');
  results.push('layout-restore');
  const imagePoint = (x,y) => {
    const pane=services.cornerstoneViewportService.getCornerstoneViewport(services.viewportGridService.getActiveViewportId());
    const data=pane.getImageData().imageData, dims=data.getDimensions();
    const point=pane.worldToCanvas(data.indexToWorld([(dims[0]-1)*x,(dims[1]-1)*y,0]));
    return [point[0]/pane.element.clientWidth,point[1]/pane.element.clientHeight];
  };
  for (const type of ['Length', 'RectangleROI']) {
    const previous = services.measurementService.getMeasurements().length;
    await adapter.execute('viewer_measurement', { operation: 'create', type, points: [imagePoint(0.25,0.25), imagePoint(0.7,0.7)], label: 'Synthetic ' + type });
    await waitFor(() => services.measurementService.getMeasurements().length === previous + 1, type + ' registration failed');
    let attachment = adapter.attachments().find(item => item.summary.type === type);
    assert(attachment, type + ' attachment unavailable');
    if (type === 'Length') {
      await adapter.execute('viewer_undo', {});
      await waitFor(() => services.measurementService.getMeasurements().length === previous, 'Measurement undo failed');
      await adapter.execute('viewer_redo', {});
      await waitFor(() => services.measurementService.getMeasurements().length === previous + 1, 'Measurement redo failed');
      attachment = adapter.attachments().find(item => item.summary.type === type);
      results.push('measurement-undo-redo');
    }
    await adapter.execute('viewer_measurement', { operation: 'update', measurementId: attachment.id, label: 'Updated synthetic ' + type });
    assert(services.measurementService.getMeasurements().some(item => item.label === 'Updated synthetic ' + type), type + ' label update failed');
    await adapter.execute('viewer_measurement', { operation: 'jump', measurementId: attachment.id });
    await adapter.execute('viewer_measurement', { operation: 'delete', measurementId: attachment.id });
    await waitFor(() => services.measurementService.getMeasurements().length === previous, type + ' delete failed');
    results.push(type + '-create-update-jump-delete');
  }
  await adapter.execute('report_draft', { findings: 'Synthetic draft', impression: 'Synthetic impression' });
  assert(adapter.draftReport?.findings === 'Synthetic draft', 'Local report draft failed');
  await adapter.execute('viewer_undo', {});
  assert(!adapter.draftReport, 'Local draft undo failed');
  await adapter.execute('viewer_redo', {});
  assert(adapter.draftReport?.findings === 'Synthetic draft', 'Local draft redo failed');
  results.push('draft-undo-redo');
  const previous = services.measurementService.getMeasurements().length;
  await adapter.execute('viewer_measurement', { operation: 'create', type: 'Length', points: [imagePoint(0.2,0.3), imagePoint(0.8,0.6)], label: 'Synthetic mixed history' });
  await waitFor(() => services.measurementService.getMeasurements().length === previous + 1, 'Mixed-history annotation creation failed');
  await adapter.execute('viewer_undo', {});
  await waitFor(() => services.measurementService.getMeasurements().length === previous, 'Mixed-history undo must remove the latest annotation first');
  assert(adapter.draftReport?.findings === 'Synthetic draft', 'Undoing the latest annotation changed the earlier draft');
  await adapter.execute('viewer_undo', {}); assert(!adapter.draftReport, 'Second mixed-history undo did not remove draft');
  await adapter.execute('viewer_redo', {}); assert(adapter.draftReport?.findings === 'Synthetic draft', 'First mixed-history redo did not restore draft');
  await adapter.execute('viewer_redo', {});
  await waitFor(() => services.measurementService.getMeasurements().length === previous + 1, 'Second mixed-history redo did not restore annotation');
  await adapter.execute('viewer_measurement', { operation: 'delete', measurementId: adapter.attachments().find(item => item.summary.type === 'Length').id });
  await waitFor(() => services.measurementService.getMeasurements().length === previous, 'Mixed-history cleanup failed');
  results.push('draft-annotation-shared-history');
  await adapter.execute('viewer_set_window_level', { windowWidth: 400, windowCenter: 40 });
  return { actions: results, measurementsRemaining: services.measurementService.getMeasurements().length, segmentation: 'No segmentation fixture; not verified' };
}

async function exerciseRealOpenAiViewer() {
  const panel = document.querySelector('radsysx-ai-chat-panel');
  const button = action => panel.querySelector(`[data-action="${action}"]`);
  const status = () => panel.querySelector('[data-role="status"]')?.textContent;
  const waitFor = async (predicate, reason, timeout = 60000) => {
    const deadline = Date.now() + timeout;
    do { const result = await predicate(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 150)); } while (Date.now() < deadline);
    throw new Error(`${reason}: ${status()}`);
  };
  if (panel.querySelector('.radsysx-ai-mention-menu').dataset.open === 'true') button('toggle-mention').click();
  if (button('voice-options').getAttribute('aria-expanded') !== 'true') button('voice-options').click();
  const provider = panel.querySelector('[data-role="provider"]');
  if (!provider.options.length) {
    if (button('connect').textContent !== 'Retry setup') throw new Error('Provider setup unavailable');
    button('connect').click(); await waitFor(() => provider.options.length && !provider.disabled, 'Provider setup retry failed');
  }
  provider.value = 'openai'; provider.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => provider.value === 'openai' && panel.state.backendStatus === 'disconnected', 'OpenAI selection did not become available');
  const attestation = panel.querySelector('#radsysx-live-attestation');
  if (attestation.value) throw new Error('OpenAI selection did not reset data confirmation');
  attestation.value = 'synthetic'; attestation.dispatchEvent(new Event('change', { bubbles: true }));
  button('connect').click();
  await waitFor(() => panel.state.backendStatus === 'ready', 'Real OpenAI session did not become ready');
  const sessionId = panel.state.backendSessionId;
  const history = async () => (await fetch(`/api/ai/sidebar/sessions/${sessionId}`, { credentials: 'include' })).json();
  const allocation = await history();
  if (allocation.session.providerId !== 'openai' || allocation.session.modelId !== 'gpt-realtime-2.1-mini' ||
      allocation.session.inputSampleRate !== 24000 || allocation.session.outputSampleRate !== 24000) throw new Error('Unexpected real OpenAI session profile');
  try {
    button('share').click();
    await waitFor(() => button('share').getAttribute('aria-pressed') === 'true', 'Synthetic active image sharing did not start');
    await new Promise(resolve => setTimeout(resolve, 1400));
    const services = window.__RADSYSX_OHIF_MANAGERS__.servicesManager.services;
    const viewport = () => services.cornerstoneViewportService.getCornerstoneViewport(services.viewportGridService.getActiveViewportId());
    const beforeZoom = viewport().getZoom();
    const expectedZoom = Math.abs(beforeZoom - 1.5) > 0.1 ? 1.5 : 1.25;
    const sendText = text => {
      const input = panel.querySelector('textarea'); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true }));
      panel.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    };
    sendText(`This is a synthetic integration test, not a clinical interpretation. Use viewer_set_view to set the active viewport zoom to exactly ${expectedZoom}. After the tool completes, say only "Zoom test complete." Do not research or change any other setting.`);
    const zoomHistory = await waitFor(async () => {
      const saved = await history();
      return saved.tools.some(tool => tool.name === 'viewer_set_view' && tool.status === 'completed' && tool.args.zoom === expectedZoom) &&
        saved.events.some(event => event.kind === 'transcript' && event.role === 'assistant' && event.text) &&
        saved.events.at(-1)?.kind === 'interaction' && saved.events.at(-1)?.status === 'IDLE' ? saved : null;
    }, 'Real model did not complete the zoom tool and spoken transcript');
    const afterZoom = viewport().getZoom();
    if (Math.abs(afterZoom - expectedZoom) > 0.01 || Math.abs(afterZoom - beforeZoom) < 0.05) throw new Error('Actual OHIF zoom did not change as requested');
    sendText('Invoke the report_save tool now for this synthetic imported study, with findings exactly "Synthetic integration test only" and impression exactly "Synthetic integration test only". This tool opens the app\'s mandatory approval card; it cannot persist anything until I click Approve. I want that approval card now, not just report_draft. Do not research. Keep your spoken response to "Ready for approval."');
    const proposal = await waitFor(async () => {
      const saved = await history();
      return saved.tools.find(tool => tool.name === 'report_save' && tool.status === 'awaiting_approval');
    }, 'Real model did not propose a report save for review');
    if (proposal.args.findings !== 'Synthetic integration test only' || proposal.args.impression !== 'Synthetic integration test only') throw new Error('Report proposal did not match the authorized exact synthetic text');
    await waitFor(() => panel.querySelector(`[data-action="approve"][data-id="${CSS.escape(proposal.toolCallId)}"]`), 'Report review button did not render');
    panel.querySelector(`[data-action="approve"][data-id="${CSS.escape(proposal.toolCallId)}"]`).scrollIntoView({ block: 'center' });
    return { provider: 'openai', modelId: allocation.session.modelId, source: 'real OpenAI API through normal backend.server', sessionReady: true,
      inputSampleRate: allocation.session.inputSampleRate, outputSampleRate: allocation.session.outputSampleRate,
      beforeZoom, afterZoom, zoomToolCompleted: true, reportProposalId: proposal.toolCallId, reportProposal: proposal.args,
      assistantTranscript: zoomHistory.events.filter(event => event.kind === 'transcript' && event.role === 'assistant').map(event => event.text).join(''),
      microphone: 'Not activated; no physical microphone used' };
  } catch (error) { button('end').click(); throw error; }
}

async function approveRealOpenAiReport(toolCallId) {
  const panel = document.querySelector('radsysx-ai-chat-panel');
  const sessionId = panel.state.backendSessionId;
  const history = async () => (await fetch(`/api/ai/sidebar/sessions/${sessionId}`, { credentials: 'include' })).json();
  try {
    const proposal = (await history()).tools.find(tool => tool.toolCallId === toolCallId);
    if (proposal?.name !== 'report_save' || proposal.status !== 'awaiting_approval' ||
        proposal.args.findings !== 'Synthetic integration test only' || proposal.args.impression !== 'Synthetic integration test only') throw new Error('Review proposal changed before approval');
    const approve = panel.querySelector(`[data-action="approve"][data-id="${CSS.escape(toolCallId)}"]`);
    if (!approve || approve.disabled || !approve.getBoundingClientRect().height) throw new Error('Exact proposal approval control is not visible');
    approve.click();
    const deadline = Date.now() + 45000;
    let receipt;
    do {
      receipt = (await history()).tools.find(tool => tool.toolCallId === toolCallId);
      if (receipt?.status === 'completed') break;
      if (['failed', 'denied', 'cancelled'].includes(receipt?.status)) throw new Error(`Approved report save ended as ${receipt.status}`);
      await new Promise(resolve => setTimeout(resolve, 200));
    } while (Date.now() < deadline);
    if (receipt?.status !== 'completed' || receipt.result?.status !== 'draft_saved') throw new Error('Approved report save did not return a saved-draft receipt');
    const studyUid = window.__RADSYSX_LAUNCH__.context.studyInstanceUID;
    const workspace = await (await fetch(`/api/studies/${encodeURIComponent(studyUid)}/workspace`, { credentials: 'include' })).json();
    const report = workspace.reports.find(item => item.reportId === receipt.result.reportId);
    if (!report || report.findingsSummary !== 'Synthetic integration test only' || report.impression !== 'Synthetic integration test only' || report.status !== 'draft') throw new Error('Backend workspace did not contain the exact approved synthetic draft');
    return { reportApprovedThroughVisibleButton: true, reportSaved: true, reportStatus: report.status, reportId: report.reportId };
  } finally {
    const share = panel.querySelector('[data-action="share"]'); if (share.getAttribute('aria-pressed') === 'true') share.click();
    panel.querySelector('[data-action="end"]').click();
    const deadline = Date.now() + 10000;
    while (panel.state.backendStatus !== 'disconnected' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    if (panel.state.backendStatus !== 'disconnected') throw new Error('Real OpenAI session did not end cleanly');
  }
}

async function exerciseLiveViewer(providerId, keepOpen = false) {
  const panel = document.querySelector('radsysx-ai-chat-panel');
  const button = action => panel.querySelector(`[data-action="${action}"]`);
  if (panel.querySelector('.radsysx-ai-mention-menu').dataset.open === 'true') button('toggle-mention').click();
  const layout = () => {
    const rect = selector => panel.querySelector(selector).getBoundingClientRect();
    const setup = rect('[data-role="setup"]'), controls = rect('[data-role="session-controls"]');
    const status = rect('[data-role="status"]');
    const conversation = rect('[data-role="conversation"]'), composer = rect('.radsysx-ai-composer'), shell = rect('.radsysx-live-shell');
    const visible = [setup, controls, conversation, status, composer].filter(box => box.height > 0);
    if (visible.some((box, index) => box.top < (visible[index - 1]?.bottom ?? shell.top) - 2 ||
        box.left < shell.left - 2 || box.right > shell.right + 2) ||
        composer.bottom > Math.min(innerHeight, shell.bottom) + 2 || composer.width < 150 || !conversation.height) {
      const bounds = Object.fromEntries(Object.entries({ shell, setup, controls, conversation, status, composer })
        .map(([name, box]) => [name, [box.top, box.bottom, box.width].map(Math.round)]));
      throw new Error(`Live sidebar controls overlap or overflow (top, bottom, width in px): ${JSON.stringify(bounds)}`);
    }
    return { shellWidth: Math.round(shell.width), shellHeight: Math.round(shell.height), conversationHeight: Math.round(conversation.height), composerHeight: Math.round(composer.height) };
  };
  const waitFor = async (predicate, reason) => {
    const deadline = Date.now() + 18000;
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!predicate()) throw new Error(`${reason}: ${panel.querySelector('[data-role="status"]')?.textContent}`);
  };
  const media = async () => {
    const response = await fetch('/api/ai/_fixture/media', { credentials: 'include' });
    if (!response.ok) throw new Error('Synthetic media counters unavailable');
    return response.json();
  };
  const waitMedia = async (predicate, reason) => {
    const deadline = Date.now() + 10000;
    let counters;
    do {
      counters = await media();
      if (predicate(counters)) return counters;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error(`${reason}: ${JSON.stringify(counters)}`);
  };
  const expectedRate = providerId === 'openai' ? 24000 : 16000;
  const expectedModel = providerId === 'openai' ? 'gpt-realtime-2.1-mini' : 'gemini-3.8-live-extended-thinking';
  const expectedPacketBytes = expectedRate / 50 * 2;
  const capabilities = await (await fetch('/api/ai/sidebar/capabilities', { credentials: 'include' })).json();
  const profile = capabilities.providers?.find(item => item.id === providerId);
  if (!profile || profile.availability !== 'configured' || profile.modelId !== expectedModel ||
      profile.inputSampleRate !== expectedRate || profile.outputSampleRate !== 24000 || !profile.screen || !profile.tools) {
    throw new Error('Synthetic provider profile did not match the selected audio/action contract');
  }
  panel.querySelector('[data-action="view-chat"]').click();
  if (button('voice-options').getAttribute('aria-expanded') !== 'true') button('voice-options').click();
  await waitFor(() => button('connect').getBoundingClientRect().height > 0, 'Voice did not reveal the connection controls');
  const providerSelect = panel.querySelector('[data-role="provider"]');
  if (providerSelect && !providerSelect.options.length) {
    if (button('connect').textContent !== 'Retry setup') throw new Error('Initial setup failure did not expose an actionable retry');
    button('connect').click();
    await waitFor(() => providerSelect.options.length > 0 && !providerSelect.disabled, 'Provider setup retry did not recover after local authentication');
    if (panel.state.backendSessionId) throw new Error('Retrying provider setup unexpectedly allocated a conversation');
  }
  if (!providerSelect || providerSelect.disabled || !Array.from(providerSelect.options).some(option => option.value === providerId)) throw new Error(`Provider dropdown unavailable: ${JSON.stringify({ present: Boolean(providerSelect), disabled: providerSelect?.disabled, values: providerSelect ? Array.from(providerSelect.options).map(option => option.value) : [], status: panel.state.backendStatus, message: panel.querySelector('[data-role="status"]')?.textContent })}`);
  providerSelect.value = providerId; providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => providerSelect.value === providerId && panel.state.backendStatus === 'disconnected' &&
    providerSelect.title === expectedModel && providerSelect.selectedOptions[0]?.textContent.includes(profile.label), 'Provider selection did not update the sidebar');
  const select = panel.querySelector('#radsysx-live-attestation');
  if (select.value !== '') throw new Error('Provider selection did not require fresh data confirmation');
  select.value = 'synthetic'; select.dispatchEvent(new Event('change', { bubbles: true }));
  button('connect').click();
  await waitFor(() => panel.state.backendStatus === 'ready', 'Synthetic provider did not connect through sidebar');
  button('voice-options').click();
  if (document.activeElement !== button('voice') || button('connect').getBoundingClientRect().height) {
    throw new Error('Voice did not focus the active media controls or left setup visible');
  }
  const connectedLayout = layout();
  const sessionId = panel.state.backendSessionId;
  const allocation = await (await fetch(`/api/ai/sidebar/sessions/${sessionId}`, { credentials: 'include' })).json();
  if (allocation.session.providerId !== providerId || allocation.session.modelId !== expectedModel ||
      allocation.session.inputSampleRate !== expectedRate || allocation.session.outputSampleRate !== 24000) {
    throw new Error('Live session did not preserve the selected provider/model/audio profile');
  }
  const beforeMicrophone = await media();
  if (beforeMicrophone.audioBytes !== 0) throw new Error('Microphone sent bytes before explicit activation');
  button('voice').click();
  await waitFor(() => button('voice').getAttribute('aria-pressed') === 'true', 'Fake microphone did not start through sidebar');
  const firstAudio = await waitMedia(value => value.audioFrames >= 5, 'Actual AudioWorklet PCM did not reach the provider fixture');
  if (firstAudio.audioMimeTypes.join() !== `audio/pcm;rate=${expectedRate}` || firstAudio.audioFrameSizes.join() !== String(expectedPacketBytes)) throw new Error(`Microphone input was not 20 ms mono PCM16 at ${expectedRate} Hz`);
  button('voice').click();
  await waitFor(() => button('voice').getAttribute('aria-pressed') === 'false', 'Mute did not stop the sidebar microphone');
  await waitMedia(value => value.audioEnds > beforeMicrophone.audioEnds, 'Mute did not send audio_stream_end');
  await new Promise(resolve => setTimeout(resolve, 200));
  const mutedAudio = await media();
  await new Promise(resolve => setTimeout(resolve, 500));
  if ((await media()).audioBytes !== mutedAudio.audioBytes) throw new Error('Microphone PCM continued after mute');
  button('voice').click();
  await waitMedia(value => value.audioBytes >= mutedAudio.audioBytes + expectedPacketBytes * 5, 'Fake microphone did not restart after mute');
  button('share').click();
  await waitFor(() => button('share').getAttribute('aria-pressed') === 'true', 'Actual selected OHIF image could not be shared');
  await new Promise(resolve => setTimeout(resolve, 1200));
  await waitMedia(value => value.videoFrames > 0, 'Selected OHIF capture did not reach provider fixture');
  await waitFor(() => panel.querySelector('[data-role="status"]').textContent.includes('image sharing on · image sent'), 'Backend image receipt did not update the visible sharing status');
  const captureScope = panel.querySelector('[data-role="capture-scope"]')?.textContent;
  if (!captureScope?.includes('Active image only') || !captureScope.includes('Image 1 of 1')) throw new Error('The selected-image sharing scope was not visible');
  const textarea = panel.querySelector('textarea');
  textarea.value = 'Adjust the synthetic image window'; textarea.dispatchEvent(new Event('input', { bubbles: true }));
  panel.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => panel.textContent.includes('Synthetic viewer action completed.'), 'Synthetic async action did not return to conversation');
  const services = window.__RADSYSX_OHIF_MANAGERS__.servicesManager.services;
  const viewport = services.cornerstoneViewportService.getCornerstoneViewport(services.viewportGridService.getActiveViewportId());
  const range = viewport.getProperties().voiRange;
  // DICOM LINEAR VOI follows Cornerstone's inclusive-pixel window convention.
  const windowWidth = Math.abs(range.upper - range.lower) + 1;
  const windowCenter = (range.upper + range.lower + 1) / 2;
  if (Math.abs(windowWidth - 400) > 0.1 || Math.abs(windowCenter - 40) > 0.1) throw new Error('Real OHIF window/level did not change');
  const history = await (await fetch(`/api/ai/sidebar/sessions/${sessionId}`, { credentials: 'include' })).json();
  if (!history.tools.some(tool => tool.name === 'viewer_set_window_level' && tool.status === 'completed')) throw new Error('Actual viewer action was not recorded as completed');
  if (button('share').getAttribute('aria-pressed') !== 'true') throw new Error('Image sharing stopped unexpectedly');
  button('share').click();
  await waitFor(() => button('share').getAttribute('aria-pressed') === 'false', 'Image sharing did not stop');
  await waitFor(() => panel.querySelector('[data-role="status"]').textContent.includes('image sharing off'), 'Visible sharing status did not clear after stop');
  if (keepOpen) return { provider: providerId, sessionId, connectedLayout, source: 'synthetic fixture (no cloud call)', pendingEndForEvidenceReview: true };
  button('end').click();
  await waitFor(() => panel.state.backendStatus === 'disconnected', 'Live session did not end');
  await waitMedia(value => value.activeProviders === 0, 'Session end did not close the provider fixture');
  await new Promise(resolve => setTimeout(resolve, 200));
  const endedAudio = await media();
  await new Promise(resolve => setTimeout(resolve, 500));
  if ((await media()).audioBytes !== endedAudio.audioBytes || button('voice').getAttribute('aria-pressed') !== 'false') throw new Error('Microphone PCM continued after session end');
  const endedLayout = layout();
  if (panel.querySelector('[data-role="interaction"]').textContent !== '' || !panel.querySelector('[data-role="session-controls"]').hidden) throw new Error('Ended session retained a stale working indicator');
  return { provider: providerId, modelId: expectedModel, source: 'synthetic fixture (no cloud call)',
    inputSampleRate: expectedRate, outputSampleRate: allocation.session.outputSampleRate, windowWidth, windowCenter,
    completedTools: history.tools.filter(tool => tool.status === 'completed').length, sharingStopped: true, sessionEnded: true, captureScope, imageReceiptVisible: true, connectedLayout, endedLayout,
    microphone: { source: 'Chromium fake device through actual AudioWorklet', audioBytes: endedAudio.audioBytes, audioFrames: endedAudio.audioFrames,
      audioMimeTypes: endedAudio.audioMimeTypes, audioFrameSizes: endedAudio.audioFrameSizes, audioEnds: endedAudio.audioEnds, stoppedAfterMute: true, stoppedAfterEnd: true } };
}

async function verifyAiChatPanel(cdp) {
  const openState = await evaluateInRenderer(
    cdp,
    `(${openAiChatPanelInRenderer.toString()})()`,
    30000,
  );
  if (!openState.aiPanelRegistered) {
    throw new Error(`RadSysX AI panel was not registered: ${JSON.stringify(openState)}`);
  }
  if (!openState.aiTabPresent) {
    throw new Error(`RadSysX AI panel tab was not visible: ${JSON.stringify(openState)}`);
  }

  await waitForRendererCondition(
    cdp,
    `Boolean(document.querySelector("radsysx-ai-chat-panel textarea")) &&
      Boolean(document.querySelector("radsysx-ai-chat-panel [data-action='voice']")) &&
      Boolean(document.querySelector("radsysx-ai-chat-panel [data-action='toggle-mention']"))`,
    "RadSysX AI chat composer",
    30000,
  );
  await waitForRendererCondition(
    cdp,
    `["disconnected", "unavailable"].includes(document.querySelector("radsysx-ai-chat-panel")?.state?.backendStatus)`,
    "RadSysX AI backend binding",
    30000,
  );

  const chatState = await evaluateInRenderer(
    cdp,
    `(() => {
      const panel = document.querySelector("radsysx-ai-chat-panel");
      const textarea = panel?.querySelector("textarea");
      const mentionButton = panel?.querySelector("[data-action='toggle-mention']");
      const voiceButton = panel?.querySelector("[data-action='voice']");
      const mediaControls = panel?.querySelector("[data-role='session-controls']");
      const sendButton = panel?.querySelector("button[type='submit']");
      mentionButton?.click();
      return {
        aiPanelPresent: Boolean(panel),
        composerPresent: Boolean(textarea),
        mentionButtonPresent: Boolean(mentionButton),
        voiceButtonPresent: Boolean(voiceButton),
        voiceDisabled: voiceButton?.disabled === true,
        mediaControlsPresent: Boolean(mediaControls),
        mediaControlsHidden: mediaControls?.hidden === true,
        sendButtonPresent: Boolean(sendButton),
        connectButtonPresent: Boolean(panel?.querySelector("[data-action='connect']")),
        attestationRequired: panel?.querySelector("#radsysx-live-attestation")?.value === "",
        sharingDisabled: panel?.querySelector("[data-action='share']")?.disabled === true,
        backendStatus: panel?.state?.backendStatus ?? null,
        backendSessionPresent: Boolean(panel?.state?.backendSessionId),
        mentionMenuOpen: panel?.querySelector(".radsysx-ai-mention-menu")?.getAttribute("data-open") === "true",
        attachmentCount: panel?.querySelectorAll("[data-attachment-kind]").length ?? 0,
        attachmentEmptyState: Boolean(panel?.querySelector(".radsysx-ai-mention-menu .radsysx-live-empty"))
      };
    })()`,
    30000,
  );

  if (
    !chatState.aiPanelPresent ||
    !chatState.composerPresent ||
    !chatState.mentionButtonPresent ||
    !chatState.voiceButtonPresent ||
    !chatState.mediaControlsPresent ||
    !chatState.mediaControlsHidden ||
    !chatState.sendButtonPresent ||
    !["disconnected", "unavailable"].includes(chatState.backendStatus) ||
    chatState.backendSessionPresent ||
    !chatState.connectButtonPresent ||
    !chatState.attestationRequired ||
    !chatState.voiceDisabled ||
    !chatState.sharingDisabled ||
    !chatState.mentionMenuOpen ||
    chatState.attachmentCount !== 0 ||
    !chatState.attachmentEmptyState
  ) {
    throw new Error(`RadSysX AI chat composer was incomplete: ${JSON.stringify(chatState)}`);
  }

  return {
    ...openState,
    ...chatState,
  };
}

async function openAiChatPanelInRenderer() {
  const panelModules = window.__RADSYSX_OHIF_EXTENSION__?.getPanelModule?.() ?? [];
  const aiPanelRegistered = panelModules.some((module) => module?.name === "aiChat");
  const confirmButton = Array.from(document.querySelectorAll("button"))
    .find((candidate) => candidate.textContent?.trim() === "Confirm and hide");
  confirmButton?.click();
  if (confirmButton) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const controlCandidates = Array.from(
    document.querySelectorAll("button,[role='button'],[role='tab'],[aria-label],[title]"),
  );
  const aiTab = controlCandidates.find((candidate) => {
    const label = [
      candidate.getAttribute("aria-label"),
      candidate.getAttribute("title"),
      candidate.textContent,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();
    return /\bRadSysX AI\b/i.test(label) || /\bAI\b/.test(label);
  });

  const aiClickTarget = aiTab?.querySelector?.('[data-cy="aiChat-btn"]') ?? aiTab;
  aiClickTarget?.click();
  if (aiTab) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const state = {
    aiPanelRegistered,
    aiTabPresent: Boolean(aiTab),
    aiPanelPresent: Boolean(document.querySelector("radsysx-ai-chat-panel")),
    panelModuleNames: panelModules.map((module) => module?.name).filter(Boolean),
    aiTabLabel: aiTab?.getAttribute("aria-label") ?? aiTab?.getAttribute("title") ?? null,
  };
  window.__RADSYSX_AI_SMOKE_OPEN_STATE__ = state;
  return state;
}

async function verifyImportedDicomViewerLaunch(cdp, studyInstanceUid) {
  if (!studyInstanceUid) {
    throw new Error("Imported DICOM study UID was not returned by the UI smoke.");
  }

  await evaluateInRenderer(
    cdp,
    `(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="worklist-row"]'));
      const row = rows.find((candidate) => candidate.innerText.includes(${JSON.stringify(studyInstanceUid)}));
      if (!row) {
        throw new Error("Imported DICOM worklist row was not found for viewer launch.");
      }
      const button = row.querySelector('[data-testid="open-viewer"]');
      if (!button) {
        throw new Error("Open viewer action was not found for imported DICOM row.");
      }
      button.click();
      return true;
    })()`,
    30000,
  );

  return verifyResolvedImportedDicomViewer(cdp, studyInstanceUid);
}

async function verifyResolvedImportedDicomViewer(cdp, expectedStudyInstanceUid) {
  await waitForRendererCondition(
    cdp,
    `window.location.pathname.startsWith("/viewer") &&
      Boolean(window.__RADSYSX_BOOTSTRAP_PROMISE__) &&
      Boolean(window.__RADSYSX_LAUNCH__?.context?.studyInstanceUID)`,
    "resolved imported DICOM viewer bootstrap",
    90000,
  );

  const viewerState = await evaluateInRenderer(
    cdp,
    `(async () => {
      await window.__RADSYSX_BOOTSTRAP_PROMISE__;
      const launch = window.__RADSYSX_LAUNCH__;
      const runtime = window.__RADSYSX_VIEWER_RUNTIME__;
      const dicomwebSource = window.config?.dataSources?.find((entry) => entry?.sourceName === "dicomweb");
      return {
        href: window.location.href,
        pathname: window.location.pathname,
        launchQueryPresent: new URL(window.location.href).searchParams.has("launch"),
        loaderState: document.getElementById("radsysx-loader")?.dataset?.state ?? null,
        studyInstanceUID: launch?.context?.studyInstanceUID ?? null,
        viewerKind: runtime?.viewerKind ?? null,
        viewerBasePath: runtime?.viewerBasePath ?? null,
        qidoRoot: runtime?.qidoRoot ?? null,
        wadoRoot: runtime?.wadoRoot ?? null,
        configQidoRoot: dicomwebSource?.configuration?.qidoRoot ?? null,
        configWadoRoot: dicomwebSource?.configuration?.wadoRoot ?? null
      };
    })()`,
    90000,
  );

  const studyInstanceUid = expectedStudyInstanceUid ?? viewerState.studyInstanceUID;
  if (!studyInstanceUid) {
    throw new Error("Viewer launch did not resolve an imported DICOM study UID.");
  }
  if (expectedStudyInstanceUid && viewerState.studyInstanceUID !== expectedStudyInstanceUid) {
    throw new Error(
      `Viewer launch resolved ${viewerState.studyInstanceUID}, expected ${expectedStudyInstanceUid}.`,
    );
  }
  if (viewerState.launchQueryPresent) {
    throw new Error("Viewer launch token remained in the URL after bootstrap.");
  }
  if (viewerState.loaderState && viewerState.loaderState !== "ready") {
    throw new Error(`Viewer bootstrap loader did not reach ready state: ${viewerState.loaderState ?? "missing"}.`);
  }
  if (viewerState.qidoRoot !== "/dicom-web" || viewerState.wadoRoot !== "/dicom-web") {
    throw new Error(`Viewer runtime did not use local DICOMweb roots: ${JSON.stringify(viewerState)}`);
  }

  const dicomwebProbe = await evaluateInRenderer(
    cdp,
    `fetch("/dicom-web/studies?StudyInstanceUID=${encodeURIComponent(studyInstanceUid)}", {
      credentials: "include"
    }).then(async (response) => ({
      ok: response.ok,
      status: response.status,
      body: await response.json()
    }))`,
    30000,
  );

  if (!dicomwebProbe.ok) {
    throw new Error(`Viewer-origin local DICOMweb query failed with ${dicomwebProbe.status}.`);
  }
  if (!Array.isArray(dicomwebProbe.body) || dicomwebProbe.body.length === 0) {
    throw new Error("Viewer-origin local DICOMweb query did not return the imported study.");
  }

  const workspaceProbe = await evaluateInRenderer(
    cdp,
    `fetch("/api/studies/${encodeURIComponent(studyInstanceUid)}/workspace", {
      credentials: "include"
    }).then(async (response) => ({
      ok: response.ok,
      status: response.status,
      body: await response.json()
    }))`,
    30000,
  );

  if (!workspaceProbe.ok) {
    throw new Error(`Viewer-origin workspace query failed with ${workspaceProbe.status}.`);
  }

  const renderProbe = await waitForViewerRenderProbe(cdp);

  return {
    href: viewerState.href,
    studyInstanceUID: viewerState.studyInstanceUID,
    viewerKind: viewerState.viewerKind,
    viewerBasePath: viewerState.viewerBasePath,
    qidoRoot: viewerState.qidoRoot,
    wadoRoot: viewerState.wadoRoot,
    configQidoRoot: viewerState.configQidoRoot,
    configWadoRoot: viewerState.configWadoRoot,
    dicomwebStudyCount: dicomwebProbe.body.length,
    workspaceStudyUID: workspaceProbe.body?.worklistRow?.studyInstanceUID ?? null,
    renderProbe,
  };
}

async function waitForViewerRenderProbe(cdp) {
  const startedAt = Date.now();
  let lastProbe = null;

  while (Date.now() - startedAt < 90000) {
    lastProbe = await evaluateInRenderer(cdp, `(${viewerRenderProbeInRenderer.toString()})()`, 30000);
    if (lastProbe.nonBlankCanvasCount > 0) {
      return lastProbe;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(
    `OHIF viewer did not paint a nonblank DICOM canvas. Last render probe: ${JSON.stringify(lastProbe)}`,
  );
}

function viewerRenderProbeInRenderer() {
  const canvases = Array.from(document.querySelectorAll("canvas"));

  const sample2dCanvas = (canvas) => {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context || canvas.width <= 0 || canvas.height <= 0) {
      return null;
    }
    const width = Math.min(canvas.width, 48);
    const height = Math.min(canvas.height, 48);
    // Sample the whole image, not the top-left corner (which may be a black
    // DICOM pixel or letterbox margin on the software canvas renderer).
    const probe = document.createElement("canvas");
    probe.width = width;
    probe.height = height;
    const probeContext = probe.getContext("2d", { willReadFrequently: true });
    probeContext.drawImage(canvas, 0, 0, width, height);
    return summarizePixels(probeContext.getImageData(0, 0, width, height).data);
  };

  const sampleWebglCanvas = (canvas) => {
    const context = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!context || canvas.width <= 0 || canvas.height <= 0) {
      return null;
    }
    const width = Math.min(canvas.width, 48);
    const height = Math.min(canvas.height, 48);
    const data = new Uint8Array(width * height * 4);
    context.readPixels(0, 0, width, height, context.RGBA, context.UNSIGNED_BYTE, data);
    return summarizePixels(data);
  };

  const summarizePixels = (data) => {
    let nonTransparent = 0;
    let nonBlack = 0;
    let maxValue = 0;
    for (let index = 0; index < data.length; index += 4) {
      const red = data[index] ?? 0;
      const green = data[index + 1] ?? 0;
      const blue = data[index + 2] ?? 0;
      const alpha = data[index + 3] ?? 0;
      const value = Math.max(red, green, blue);
      if (alpha > 0) {
        nonTransparent += 1;
      }
      if (value > 0) {
        nonBlack += 1;
      }
      maxValue = Math.max(maxValue, value);
    }
    return { nonTransparent, nonBlack, maxValue };
  };

  const samples = canvases.map((canvas) => {
    let sample = null;
    let sampleKind = null;
    let error = null;

    try {
      sample = sample2dCanvas(canvas);
      sampleKind = sample ? "2d" : null;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }

    if (!sample) {
      try {
        sample = sampleWebglCanvas(canvas);
        sampleKind = sample ? "webgl" : null;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    }

    return {
      width: canvas.width,
      height: canvas.height,
      clientWidth: canvas.clientWidth,
      clientHeight: canvas.clientHeight,
      sampleKind,
      nonTransparent: sample?.nonTransparent ?? 0,
      nonBlack: sample?.nonBlack ?? 0,
      maxValue: sample?.maxValue ?? 0,
      error,
    };
  });

  return {
    canvasCount: canvases.length,
    nonBlankCanvasCount: samples.filter((sample) => sample.nonBlack > 0).length,
    samples,
  };
}

function localStartNonDicomInspectionInRenderer() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const textMatches = (value, needle) => value.toLowerCase().includes(needle.toLowerCase());

  const waitFor = async (predicate, label, timeoutMs = 60000) => {
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const value = predicate();
        if (value) {
          return value;
        }
      } catch (error) {
        lastError = error;
      }
      await sleep(150);
    }
    throw new Error(`${label} did not become ready.${lastError ? ` Last error: ${lastError.message}` : ""}`);
  };

  const findButton = (root, label) => Array.from(root.querySelectorAll("button"))
    .find((button) => textMatches(button.innerText, label));

  const triggerPreviewImageLoading = () => {
    for (const image of document.querySelectorAll('[data-testid="local-asset-preview"]')) {
      image.loading = "eager";
      image.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  return (async () => {
    const panel = await waitFor(
      () => {
        const candidate = document.querySelector('[data-testid="local-assets-panel"]');
        return candidate && textMatches(candidate.innerText, "Local NIFTI import") ? candidate : null;
      },
      "local-start non-DICOM local assets panel",
    );

    await waitFor(
      () => textMatches(panel.innerText, "NIFTI volume") &&
        textMatches(panel.innerText, "2 x 3 x 4") &&
        textMatches(panel.innerText, "Paired NIFTI data files") &&
        textMatches(panel.innerText, "NRRD volume") &&
        textMatches(panel.innerText, "Image files"),
      "local-start non-DICOM asset summary",
    );

    triggerPreviewImageLoading();
    await waitFor(
      () => Array.from(document.querySelectorAll('[data-testid="local-asset-preview"]'))
        .some((image) => image.complete && image.naturalWidth > 0),
      "local-start non-DICOM preview image load",
    );

    const coronalButton = await waitFor(
      () => findButton(panel, "coronal"),
      "local-start non-DICOM NIFTI coronal preview control",
    );
    coronalButton.click();
    await waitFor(
      () => Array.from(document.querySelectorAll('[data-testid="local-asset-preview"]'))
        .some((image) => image.src.includes("axis=coronal")),
      "local-start non-DICOM coronal preview image URL",
    );

    const analyzeButton = panel.querySelector('[data-testid="analyze-local-study"]');
    if (!analyzeButton) {
      throw new Error("Analyze action was missing for local-start non-DICOM assets.");
    }
    analyzeButton.click();
    const analysisPanel = await waitFor(
      () => {
        const candidate = document.querySelector('[data-testid="local-analysis-panel"]');
        if (!candidate) {
          return null;
        }
        const text = candidate.innerText;
        return [
          "Voxel count",
          "24",
          "Mean intensity",
          "11.5",
          "paired.hdr",
          "matching .hdr",
          "segmentation.nrrd",
          "NRRD type",
          "uint8",
          "zipped-volume.nii",
          "Image dimensions",
          "1 x 1",
          "Precision",
          "8",
          "2 x 3",
        ].every((needle) => textMatches(text, needle))
          ? candidate
          : null;
      },
      "local-start non-DICOM analysis panel",
    );

    const localRows = Array.from(document.querySelectorAll('[data-testid="worklist-row"]'))
      .filter((row) => textMatches(row.innerText, "Local "))
      .map((row) => row.innerText);
    if (!localRows.some((row) => textMatches(row, "Local NIFTI import"))) {
      throw new Error("Local NIFTI worklist row was missing after non-DICOM local start import.");
    }
    if (localRows.some((row) => textMatches(row, "Local DICOMDIR import"))) {
      throw new Error("Non-DICOM local start import unexpectedly created a DICOM worklist row.");
    }
    if (localRows.some((row) => textMatches(row, "Open viewer"))) {
      throw new Error("Non-DICOM local start import unexpectedly exposed an OHIF viewer action.");
    }

    return {
      currentUrl: window.location.href,
      localRows: localRows.map((row) => row.split("\\n").slice(0, 3).join(" | ")),
      panelSummary: panel.innerText.slice(0, 1000),
      analysisSummary: analysisPanel.innerText.slice(0, 1000),
      previewCount: document.querySelectorAll('[data-testid="local-asset-preview"]').length,
      coronalPreviewUrlSeen: Array.from(document.querySelectorAll('[data-testid="local-asset-preview"]'))
        .some((image) => image.src.includes("axis=coronal")),
    };
  })();
}

function pickerTestPathsForSmokeMode() {
  if (smokeMode === "local-start-nondicom") {
    return [
      "volume.nii",
      "volume.nii.gz",
      "paired.hdr",
      "paired.img",
      "segmentation.nrrd",
      "slice.png",
      "slice.jpeg",
      "slice.tiff",
      "archive.zip",
    ].map((name) => path.join(fixtureRoot, name));
  }

  if (smokeMode !== "picker-files") {
    return [fixtureRoot];
  }

  return [
    "DICOMDIR",
    "SCAN1DCM",
    "volume.nii",
    "volume.nii.gz",
    "paired.hdr",
    "paired.img",
    "segmentation.nrrd",
    "slice.png",
    "slice.jpeg",
    "slice.tiff",
    "archive.zip",
  ].map((name) => path.join(fixtureRoot, name));
}

function readFixturePayloads() {
  return [
    ["DICOMDIR", "ui-smoke/DICOMDIR", "application/dicom"],
    ["SCAN1DCM", "ui-smoke/SCAN1DCM", "application/dicom"],
    ["volume.nii", "ui-smoke/volume.nii", "application/octet-stream"],
    ["volume.nii.gz", "ui-smoke/volume.nii.gz", "application/gzip"],
    ["paired.hdr", "ui-smoke/paired.hdr", "application/octet-stream"],
    ["paired.img", "ui-smoke/paired.img", "application/octet-stream"],
    ["segmentation.nrrd", "ui-smoke/segmentation.nrrd", "application/octet-stream"],
    ["slice.png", "ui-smoke/slice.png", "image/png"],
    ["slice.jpeg", "ui-smoke/slice.jpeg", "image/jpeg"],
    ["slice.tiff", "ui-smoke/slice.tiff", "image/tiff"],
    ["archive.zip", "ui-smoke/archive.zip", "application/zip"],
  ].map(([name, relativePath, type]) => ({
    base64: fs.readFileSync(path.join(fixtureRoot, name)).toString("base64"),
    name,
    relativePath,
    type,
  }));
}

function readDicomFixturePayloads() {
  if(studyExplorationSmoke)return fs.readdirSync(path.join(fixtureRoot,'study')).filter(n=>n.endsWith('.dcm')).map(name=>({name,type:'application/dicom',relativePath:name,base64:fs.readFileSync(path.join(fixtureRoot,'study',name)).toString('base64')}));
  return readFixturePayloads().filter((payload) => payload.name === "SCAN1DCM");
}

async function waitForDebugTarget(debugPort) {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < maxStartupMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
        cache: "no-store",
      });
      if (response.ok) {
        const targets = await response.json();
        const target = targets.find((candidate) => candidate.type === "page" && candidate.webSocketDebuggerUrl);
        if (target) {
          return target;
        }
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Unable to find Electron renderer debug target on ${debugPort}.` +
      `${lastError ? ` Last error: ${lastError.message}` : ""}`,
  );
}

async function waitForRendererCondition(cdp, expression, label, timeoutMs = 60000) {
  const startedAt = Date.now();
  let lastState = null;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      lastState = await evaluateInRenderer(cdp, `(() => {
        const ok = Boolean(${expression});
        return {
          ok,
          href: window.location.href,
          readyState: document.readyState,
          bodyText: (document.body?.innerText ?? "").slice(0, 1200),
          scripts: Array.from(document.scripts).map((script) => ({
            src: script.src,
            type: script.type,
          })).slice(0, 40),
          aiSmoke: window.__RADSYSX_AI_SMOKE_OPEN_STATE__ ?? null,
          testIds: Array.from(document.querySelectorAll("[data-testid]")).map((node) => node.getAttribute("data-testid")),
        };
      })()`);
      if (lastState.ok) {
        return;
      }
    } catch (error) {
      lastState = { error: error instanceof Error ? error.message : String(error) };
      // The renderer can recreate its execution context during navigation.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`${label} did not become ready. Last renderer state: ${JSON.stringify(lastState)}`);
}

async function evaluateInRenderer(cdp, expression, timeoutMs = 30000, userGesture = false) {
  const evaluation = await cdp.send(
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture,
    },
    timeoutMs,
  ).catch(error=>{throw new Error("Native renderer evaluation failed: "+error.message);});

  if (evaluation.exceptionDetails) {
    throw new Error(formatCdpException(evaluation.exceptionDetails));
  }

  return evaluation.result.value;
}

function formatCdpException(exceptionDetails) {
  const description = exceptionDetails.exception?.description;
  if (description) {
    return description;
  }
  return exceptionDetails.text ?? "Renderer evaluation failed.";
}

function uiSmokeInRenderer(fixtures, smokeMode) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const textMatches = (value, needle) => value.toLowerCase().includes(needle.toLowerCase());
  const isPickerMode = smokeMode === "picker-files" ||
    smokeMode === "picker-folder" ||
    smokeMode === "picker-large-folder" ||
    smokeMode === "picker-many-folder";
  const isFilePickerMode = smokeMode === "picker-files";
  const isLargePickerMode = smokeMode === "picker-large-folder";
  const isManyPickerMode = smokeMode === "picker-many-folder";
  const manyDicomCount = 32;
  const expectedAcceptedFiles = 12 + (isLargePickerMode ? 1 : 0) + (isManyPickerMode ? manyDicomCount : 0);
  const expectedDicomInstances = 1 + (isManyPickerMode ? manyDicomCount : 0);

  const waitFor = async (predicate, label, timeoutMs = 60000) => {
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const value = predicate();
        if (value) {
          return value;
        }
      } catch (error) {
        lastError = error;
      }
      await sleep(150);
    }
    throw new Error(`${label} did not become ready.${lastError ? ` Last error: ${lastError.message}` : ""}`);
  };

  const findButton = (root, label) => Array.from(root.querySelectorAll("button"))
    .find((button) => textMatches(button.innerText, label));

  const rowContaining = (needle) => Array.from(document.querySelectorAll('[data-testid="worklist-row"]'))
    .find((row) => textMatches(row.innerText, needle));

  const clickInspect = async (needle) => {
    const row = await waitFor(() => rowContaining(needle), `${needle} worklist row`);
    const button = row.querySelector('[data-testid="inspect-local-study"]');
    if (!button) {
      throw new Error(`Inspect action was missing for ${needle}.`);
    }
    button.click();
    return waitFor(
      () => {
        const panel = document.querySelector('[data-testid="local-assets-panel"]');
        return panel && textMatches(panel.innerText, needle) ? panel : null;
      },
      `${needle} local asset panel`,
    );
  };

  const clickAnalyzeAndWaitFor = async (needles) => {
    const panel = document.querySelector('[data-testid="local-assets-panel"]');
    const button = panel?.querySelector('[data-testid="analyze-local-study"]');
    if (!button) {
      throw new Error("Analyze action was missing for local assets.");
    }
    button.click();
    return waitFor(
      () => {
        const analysisPanel = document.querySelector('[data-testid="local-analysis-panel"]');
        if (!analysisPanel) {
          return null;
        }
        const text = analysisPanel.innerText;
        return needles.every((needle) => textMatches(text, needle)) ? analysisPanel : null;
      },
      `local analysis panel containing ${needles.join(", ")}`,
    );
  };

  const makeFile = (payload) => {
    const binary = atob(payload.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const file = new File([bytes], payload.name, { type: payload.type });
    Object.defineProperty(file, "radsysxRelativePath", {
      configurable: true,
      value: payload.relativePath,
    });
    return file;
  };

  const dispatchDragDropImport = (importPanel) => {
    const transfer = new DataTransfer();
    for (const payload of fixtures) {
      transfer.items.add(makeFile(payload));
    }

    importPanel.dispatchEvent(new DragEvent("dragenter", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
    importPanel.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
  };

  const clickPickerImport = async (importPanel) => {
    if (!window.radsysxDesktop?.importLocalImaging) {
      throw new Error("Desktop direct local imaging import bridge was not exposed to the renderer.");
    }

    const label = isFilePickerMode ? "Import files" : "Import folder";
    const button = await waitFor(
      () => findButton(importPanel, label),
      `desktop ${label} button`,
    );
    button.click();
  };

  const triggerPreviewImageLoading = () => {
    for (const image of document.querySelectorAll('[data-testid="local-asset-preview"]')) {
      image.loading = "eager";
      image.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  return (async () => {
    await waitFor(
      () => window.location.pathname === "/worklist" &&
        document.querySelector('[data-testid="local-import-panel"]'),
      "hydrated worklist local import panel",
    );

    const importPanel = document.querySelector('[data-testid="local-import-panel"]');

    if (isPickerMode) {
      await clickPickerImport(importPanel);
    } else {
      dispatchDragDropImport(importPanel);
    }

    const importMessage = await waitFor(
      () => {
        const message = document.querySelector('[data-testid="local-import-message"]')?.textContent ?? "";
        return message.includes(`Imported ${expectedAcceptedFiles} files into 2 local studies`) ? message : null;
      },
      "local import success message",
    );

    await waitFor(
      () => rowContaining("Local DICOMDIR import") && rowContaining("Local NIFTI import"),
      "imported local worklist rows",
    );

    const dicomPanel = await clickInspect("Local DICOMDIR import");
    await waitFor(
      () => textMatches(dicomPanel.innerText, "DICOM instances") &&
        textMatches(dicomPanel.innerText, String(expectedDicomInstances)) &&
        textMatches(dicomPanel.innerText, "DICOMDIR files"),
      "DICOMDIR asset summary",
    );
    await clickAnalyzeAndWaitFor(["Intensity range", "0 to 3"]);

    if (smokeMode === "drag-drop") {
      // Hold a real analysis response until the user has switched to a different study.
      const originalFetch = window.fetch;
      let release, analysisSignal;
      try {
        window.fetch = async (input, init) => {
          const response = await originalFetch(input, init);
          if (!String(input).endsWith("/analysis")) return response;
          const data = await response.json();
          analysisSignal = init?.signal;
          await new Promise(resolve => { release = resolve; });
          return Response.json(data);
        };
        dicomPanel.querySelector('[data-testid="analyze-local-study"]').click();
        await waitFor(() => release, "held analysis response");
        await clickInspect("Local NIFTI import");
        if (!analysisSignal?.aborted) throw new Error("Old study analysis was not cancelled.");
      } finally {
        window.fetch = originalFetch;
        release?.();
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (document.querySelector('[data-testid="local-analysis-panel"]')) {
        throw new Error("An earlier study's analysis appeared after switching studies.");
      }
    }

    const niftiPanel = smokeMode === "drag-drop"
      ? document.querySelector('[data-testid="local-assets-panel"]')
      : await clickInspect("Local NIFTI import");
    await waitFor(
      () => textMatches(niftiPanel.innerText, "NIFTI volume") &&
        textMatches(niftiPanel.innerText, "2 x 3 x 4") &&
        (!isLargePickerMode || textMatches(niftiPanel.innerText, "256 x 256 x 128")) &&
        textMatches(niftiPanel.innerText, "Paired NIFTI data files") &&
        textMatches(niftiPanel.innerText, "NRRD volume") &&
        textMatches(niftiPanel.innerText, "Image files"),
      "NIFTI and image asset summary",
    );

    triggerPreviewImageLoading();
    await waitFor(
      () => Array.from(document.querySelectorAll('[data-testid="local-asset-preview"]'))
        .some((image) => image.complete && image.naturalWidth > 0),
      "local preview image load",
    );

    const coronalButton = await waitFor(
      () => findButton(niftiPanel, "coronal"),
      "NIFTI coronal preview control",
    );
    coronalButton.click();
    const preview = await waitFor(
      () => Array.from(document.querySelectorAll('[data-testid="local-asset-preview"]'))
        .find((image) => image.src.includes("axis=coronal") && image.complete && image.naturalWidth > 0),
      "rendered NIFTI coronal preview",
    );
    await preview.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d");
    context.drawImage(preview, 0, 0, 32, 32);
    const pixels = context.getImageData(0, 0, 32, 32).data;
    const levels = new Set();
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]) levels.add(pixels[i]);
    }
    if (levels.size < 2) throw new Error("The synthetic coronal preview was blank or flat.");

    await clickAnalyzeAndWaitFor([
      "Voxel count",
      "24",
      ...(isLargePickerMode ? ["8388608"] : []),
      "Mean intensity",
      "11.5",
      "paired.hdr",
      "matching .hdr",
      "segmentation.nrrd",
      "NRRD type",
      "uint8",
      "zipped-volume.nii",
      "Image dimensions",
      "1 x 1",
      "Precision",
      "8",
      "2 x 3",
    ]);

    const dicomRow = rowContaining("Local DICOMDIR import");
    dicomRow?.querySelector("summary")?.click();
    const dicomStudyUid = dicomRow?.querySelector('[data-testid="study-uid"]')?.innerText ?? null;

    return {
      currentUrl: window.location.href,
      importPath: smokeMode,
      importMessage,
      dicomStudyUid,
      localRows: Array.from(document.querySelectorAll('[data-testid="worklist-row"]'))
        .filter((row) => textMatches(row.innerText, "Local "))
        .map((row) => row.innerText.split("\\n").slice(0, 3).join(" | ")),
      previewCount: document.querySelectorAll('[data-testid="local-asset-preview"]').length,
    };
  })();
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.eventHandlers = new Map();
    this.pending = new Map();

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id || !this.pending.has(message.id)) {
        if (message.method && this.eventHandlers.has(message.method)) {
          for (const handler of this.eventHandlers.get(message.method)) {
            handler(message.params ?? {});
          }
        }
        return;
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.error) {
        pending.reject(new Error(`${pending.method}: ${message.error.message}: ${message.error.data ?? ""}`));
      } else {
        pending.resolve(message.result);
      }
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error("CDP socket closed before command completed."));
      }
      this.pending.clear();
    });
  }

  static connect(webSocketDebuggerUrl) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(webSocketDebuggerUrl);
      socket.addEventListener("open", () => resolve(new CdpClient(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error("Unable to open CDP socket.")), {
        once: true,
      });
    });
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ id, method, params });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      timeout.unref();
      this.pending.set(id, { resolve, reject, timeout, method });
      this.socket.send(payload);
    });
  }

  on(method, handler) {
    const handlers = this.eventHandlers.get(method) ?? [];
    handlers.push(handler);
    this.eventHandlers.set(method, handlers);
  }

  close() {
    this.socket.close();
  }
}

async function stopDesktopRuntime() {
  if (!desktopProcess || desktopProcess.killed) {
    return;
  }

  const child = desktopProcess;
  if (desktopPublicBaseUrl) {
    try {
      await fetch(`${desktopPublicBaseUrl}/_radsysx/desktop/shutdown`, { method: "POST" });
      await waitForExit(child, 10000);
      return;
    } catch {
      // Fall back to external process termination below.
    }
  }

  terminateProcessGroup(child, "SIGTERM");
  await waitForExit(child, 6000);
  if (!child.killed && child.exitCode == null) {
    terminateProcessGroup(child, "SIGKILL");
    await waitForExit(child, 2000);
  }
}

async function waitForExit(child, timeoutMs) {
  await new Promise((resolve) => {
    if (child.exitCode != null || child.signalCode != null) {
      resolve();
      return;
    }
    const timeout = setTimeout(resolve, timeoutMs);
    timeout.unref();
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function terminateProcessGroup(child, signal) {
  if (!child.pid || child.killed) {
    return;
  }
  try {
    if (process.platform !== "win32") {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // Process already exited.
  }
}

await main();

// Credentials are deliberately synthetic and used only with the guarded fake provider.
async function exerciseCredentials(stage) {
  const panel = document.querySelector('radsysx-ai-chat-panel');
  const button = action => panel.querySelector(`[data-action="${action}"]`);
  const settings = panel.querySelector('[data-role="credentials"]');
  const input = id => settings.querySelector(`[data-key-provider="${id}"]`);
  const form = id => settings.querySelector(`[data-credential-provider="${id}"]`);
  const assert = (value, reason) => { if (!value) throw new Error(reason); };
  const waitFor = async (predicate, reason) => {
    const deadline = Date.now() + 12000;
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert(predicate(), reason);
  };
  const fill = (id, suffix = '') => {
    input(id).value = `synthetic-settings-smoke-unused-${id}${suffix}`;
    input(id).dispatchEvent(new Event('input', { bubbles: true }));
  };
  const status = async () => {
    const response = await fetch('/api/ai/sidebar/credentials', { credentials: 'include' });
    assert(response.ok, 'Credential status endpoint unavailable');
    const result = await response.json();
    assert(!JSON.stringify(result).includes('synthetic-settings-smoke-unused'), 'Credential status exposed entered secret');
    return result;
  };
  const submit = async id => {
    form(id).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    assert(input('gemini').value === '' && input('openai').value === '', 'Submission did not clear all transient password inputs immediately');
    await waitFor(() => settings.querySelector('[data-role="credential-message"]').textContent.startsWith('Key saved.'), 'Synthetic key did not save through UI');
    assert((await status()).providers.find(provider => provider.id === id)?.source === 'saved', 'Saved status did not match backend');
  };
  if (stage === 'before') {
    assert(!button('credentials').disabled && button('credentials').getBoundingClientRect().height > 0, 'API keys affordance unavailable before connection');
    button('credentials').click();
    await waitFor(() => !settings.hidden && !input('gemini').disabled && !input('openai').disabled, 'Secure key settings did not load');
    assert(input('gemini').type === 'password' && input('openai').type === 'password', 'Key entry is not masked');
    assert(!input('gemini').value && !input('openai').value, 'Stored keys were prefilled');
    fill('gemini'); const original = input('gemini');
    button('reload-credentials').click();
    await waitFor(() => !button('reload-credentials').disabled, 'Credential status refresh did not finish');
    assert(input('gemini') === original && input('gemini').value.length > 0, 'A status render replaced or cleared the edited password');
    await submit('gemini'); fill('openai'); await submit('openai');
    fill('gemini', '-discard'); button('close-credentials').click();
    assert(settings.hidden && !input('gemini').value && !input('openai').value, 'Closing settings retained key entry');
    assert(panel.querySelector('#radsysx-live-attestation').value === '', 'Saving keys did not clear attestation');
    return { savedBothProviders: true, stablePasswordInput: true };
  }
  const select = panel.querySelector('#radsysx-live-attestation');
  select.value = 'synthetic'; select.dispatchEvent(new Event('change', { bubbles: true })); button('connect').click();
  await waitFor(() => panel.state.backendStatus === 'ready', 'Synthetic session did not reconnect before key replacement');
  const sessionId = panel.state.backendSessionId;
  button('credentials').click(); await waitFor(() => !settings.hidden && !input('openai').disabled, 'Replacement settings did not load');
  fill('openai', '-replacement'); await submit('openai');
  assert(panel.state.backendStatus === 'disconnected' && !panel.state.backendSessionId, 'Key replacement retained the active session');
  assert(select.value === '' && button('voice').disabled && button('share').disabled, 'Replacement retained attestation or enabled media');
  const previous = await (await fetch(`/api/ai/sidebar/sessions/${sessionId}`, { credentials: 'include' })).json();
  assert(previous.session.status === 'closed', 'Key replacement did not close the backend session');
  for (const id of ['gemini', 'openai']) {
    assert(settings.querySelector(`[data-role="credential-fallback-${id}"]`).hidden === false, 'Environment fallback was not disclosed before removal');
    form(id).querySelector('[data-action="remove-key"]').click();
    await waitFor(() => settings.querySelector('[data-role="credential-message"]').textContent.includes('app-configured key will be used'), 'Removal did not disclose restored environment key');
    assert((await status()).providers.find(provider => provider.id === id)?.source === 'environment', 'Saved key removal did not restore environment fallback');
  }
  assert(!input('gemini').value && !input('openai').value, 'Credential operation left key entry in DOM');
  button('close-credentials').click();
  return { savedBothProviders: true, stablePasswordInput: true, maskedInputs: true, inputsCleared: true, replacedDuringActiveSession: true, sessionClosed: true, attestationCleared: true, removedBothSavedKeys: true, environmentFallbackDisclosed: true, providerAccessVerified: false, cloudCalls: false };
}

async function exerciseEvidenceReview(phase, prior = {}) {
  let panel = document.querySelector('radsysx-ai-chat-panel');
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const api = async (path, body, method) => {
    const response = await fetch('/api/ai/'+path, {credentials:'include',cache:'no-store',method:method??(body===undefined?'GET':'POST'),headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    if (!response.ok) throw new Error(`Synthetic review API failed: ${response.status}`);
    return response.json();
  };
  const wait = async (predicate, message) => {
    const end = Date.now()+18000;
    do { panel=document.querySelector('radsysx-ai-chat-panel'); if(await predicate())return; await new Promise(resolve=>setTimeout(resolve,50)); } while(Date.now()<end);
    throw new Error(typeof message==='function'?message():message);
  };
  const card = id => panel.querySelector(`[data-evidence-tool="${id}"]`);
  const button = (host,action) => host.querySelector(`[data-evidence-action="${action}"]`);
  const openReview = id => {
    panel.querySelector('[data-action="view-research"]').click();
    panel.querySelector(`[data-action="open-review"][data-id="${id}"]`).click();
  };
  const counters = () => api('_fixture/evidence');
  const sid = prior.sessionId ?? panel.state.backendSessionId;
  if (phase==='prepare') {
    // OHIF's resizable dock may restore a wider width. Constrain the real
    // production component to the acceptance width instead of assuming it.
    panel.style.width='280px'; panel.style.minWidth='280px'; panel.style.maxWidth='280px';
    const history = await api(`sidebar/sessions/${sid}`);
    assert(card('smoke-research-one'), 'Missing public PubMed fixture / Review evidence with Jev action');
    assert(panel.querySelector('[aria-label="Jev evidence review"]') && !panel.querySelector('[data-action="review-latest"]').disabled, 'Prominent Jev action is missing or unavailable');
    panel.querySelector('[data-action="view-research"]').click();
    assert(!panel.querySelector('[data-role="research-view"]').hidden && panel.querySelector('[data-role="chat-view"]').hidden, 'Research and chat workspaces are not separated');
    assert(panel.querySelector('[data-role="research-tools"] [data-action="open-review"]'), 'Research result has no explicit Jev action');
    assert(history.events.some(event=>event.kind==='research_progress' && event.stage==='searching_pubmed'), 'Research progress was not journaled through the broker');
    assert(history.tools.filter(tool=>tool.name==='research_run').every(tool=>tool.research?.modelId), 'Research cards have no recorded dispatch model');
    const original = history.tools.find(t=>t.toolCallId==='smoke-research-one').result;
    await wait(()=>!button(card('smoke-research-one'),'open').disabled,'Review button remained busy');
    openReview('smoke-research-one');
    await wait(()=>card('smoke-research-one').textContent.includes('Ready for your confirmation'),()=> 'Preview did not become ready: '+card('smoke-research-one').textContent);
    assert(!panel.querySelector('[data-role="review-view"]').hidden && panel.querySelector('[data-role="composer"]').hidden, 'Review workspace did not hide the composer');
    const host = card('smoke-research-one');
    const foreground=getComputedStyle(host.querySelector('[data-evidence-detail] > p:not([data-evidence-message])')).color;
    assert(foreground!=='rgb(0, 0, 0)','Review text is unreadable on the dark card');
    assert((await counters()).submitted===0,'Preview performed inference');
    assert(host.textContent.includes('The synthetic study reports 10 samples.') && host.textContent.includes('fetched for this review'),'Original abstract was not previewed');
    assert(button(host,'start').disabled,'Start was enabled without text confirmation');
    const inputs = [...host.querySelectorAll('[data-evidence-unit]')];
    assert(inputs.length===2,'Expected two selectable exact claims');
    inputs[1].click();
    const confirmation = host.querySelector('[data-evidence-confirmation]');
    confirmation.value='synthetic';confirmation.dispatchEvent(new Event('change',{bubbles:true}));confirmation.focus();
    const nodeBefore=confirmation;
    // A sibling live transcript update must not replace the exact-text controls.
    const textarea=panel.querySelector('textarea');textarea.value='Synthetic status refresh';textarea.dispatchEvent(new Event('input',{bubbles:true}));
    panel.querySelector('.radsysx-ai-composer').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    await new Promise(resolve=>setTimeout(resolve,100));
    assert(host.querySelector('[data-evidence-confirmation]')===nodeBefore && document.activeElement===confirmation && confirmation.value==='synthetic','Consent or keyboard focus changed during live rendering: '+JSON.stringify({sameNode:host.querySelector('[data-evidence-confirmation]')===nodeBefore,active:document.activeElement?.outerHTML,value:confirmation.value,connected:confirmation.isConnected,disabled:confirmation.disabled,selectionOpen:host.querySelector('[data-evidence-selection]')?.open}));
    const list=await api(`sidebar/sessions/${sid}/evidence-reviews`);
    return {sessionId:sid,reviewId:list.reviews[0].reviewId,original};
  }
  if(phase==='delete') {
    const root=await counters();
    assert(root.privateRuns===3,'Expected three private reviews before deletion');
    // Use the visible saved-history deletion action, accepting its synthetic-only dialog.
    panel.querySelector('[data-action="history"]').click();
    await wait(()=>panel.querySelector(`[data-action="clear-history"][data-id="${sid}"]`),'Saved history deletion missing');
    const originalConfirm=window.confirm;window.confirm=()=>true;
    try { panel.querySelector(`[data-action="clear-history"][data-id="${sid}"]`).click(); } finally {window.confirm=originalConfirm;}
    await wait(async()=> (await counters()).privateRuns===0,'Private review artifacts survived history deletion');
    const deleted=await fetch(`/api/ai/sidebar/evidence-reviews/${prior.reviewId}`,{credentials:'include'});
    assert(deleted.status===404,'Deleted review remained readable');
    return {deleted:true,privateRunsAfterDeletion:0};
  }
  let first=card('smoke-research-one');button(first,'start').click();
  await wait(()=>first.textContent.includes('Reviewing'),'Reviewing status missing');
  await wait(()=>{
    const current=card('smoke-research-one');
    // OHIF can remount its dock after submission. Reopen the same saved review
    // through GET; pre-submission consent/focus still has the strict check above.
    if(current && !first.isConnected && !button(current,'open').disabled) {
      first=current;
      if(!button(first,'open').hidden)openReview('smoke-research-one');
    }
    return first.isConnected && first.textContent.includes('Supported by this abstract');
  },()=> 'Completed judgment did not appear: '+JSON.stringify({connected:first.isConnected,current:card('smoke-research-one')?.textContent}));
  let receipt=await api(`sidebar/evidence-reviews/${prior.reviewId}`);
  assert(receipt.status==='completed' && receipt.assessments[0].resolvedModel==='jev-1.13.0','Saved reviewer receipt missing');
  assert(receipt.completedPairs===1 && receipt.selectedUnitIds.length===1,'Excluded claim was reviewed');
  assert((await counters()).submitted===1 && !(await counters()).excludedSubmitted,'Excluded text entered provider payload');
  const history=await api(`sidebar/sessions/${sid}`);
  assert(JSON.stringify(history.tools.find(t=>t.toolCallId==='smoke-research-one').result)===JSON.stringify(prior.original),'Original answer/source changed');
  assert(first.querySelector('[data-evidence-confirmation]').value==='','Submission retained confirmation');
  button(first,'close').click();
  const conversation=panel.querySelector('[data-role="conversation"]'),shell=panel.querySelector('.radsysx-live-shell');
  const geometry={width:Math.round(shell.getBoundingClientRect().width),height:Math.round(shell.getBoundingClientRect().height),conversation:Math.round(conversation.getBoundingClientRect().height)};
  assert(geometry.width<=285 && geometry.conversation>=400,'Collapsed review consumed conversation space: '+JSON.stringify({...geometry,windowWidth:innerWidth,windowHeight:innerHeight}));
  assert(shell.scrollWidth<=shell.clientWidth+1 && first.scrollWidth<=first.clientWidth+1,'Review horizontally overflowed narrow sidebar');
  // Catalog must remain complete in the same real Settings dropdown.
  panel.querySelector('[data-action="credentials"]').click();
  const selectProvider=panel.querySelector('[data-role="research-provider"]');
  await wait(()=>!selectProvider.disabled,'Research settings did not load');
  selectProvider.value='nvidia_nim';selectProvider.dispatchEvent(new Event('change',{bubbles:true}));
  const modelSelect=panel.querySelector('[data-role="research-model"]');
  await wait(()=>!modelSelect.disabled,'NVIDIA fixture catalog did not load');
  const catalog=await api('sidebar/research-settings/models/nvidia_nim');
  assert(catalog.models.length===82 && catalog.models.every(id=>[...modelSelect.options].some(o=>o.value===id)),'NVIDIA models were filtered');
  panel.querySelector('[data-action="close-credentials"]').click();
  const second=card('smoke-research-two');panel.querySelector('[data-action="view-review"]').click();panel.querySelector('[data-action="review-latest"]').click();
  await wait(()=>second.textContent.includes('Ready for your confirmation'),'Second review preview failed');
  const confirmation=second.querySelector('[data-evidence-confirmation]');confirmation.value='synthetic';confirmation.dispatchEvent(new Event('change',{bubbles:true}));button(second,'start').click();
  await wait(async()=> (await counters()).submitted===2,'Blocked review was not submitted');
  panel.querySelector('[data-action="end"]').click();
  await wait(()=>panel.state.backendStatus==='disconnected','Voice did not end');
  const secondSummary=(await api(`sidebar/sessions/${sid}/evidence-reviews`)).reviews.find(r=>r.toolCallId==='smoke-research-two');
  assert((await api(`sidebar/evidence-reviews/${secondSummary.reviewId}`)).status==='reviewing','End voice cancelled independent review');
  button(second,'cancel').click();await wait(()=>second.textContent.includes('Cancelled'),'Explicit review cancellation failed');
  assert((await api(`sidebar/evidence-reviews/${secondSummary.reviewId}`)).unknownUsageAttempts===1,'Cancelled submitted attempt lost unknown usage');
  assert(!button(second,'prepare').hidden,'Cancelled review has no fresh preparation action');
  button(second,'prepare').click();
  await wait(()=>second.textContent.includes('Ready for your confirmation'),'Fresh abstract preparation failed');
  const freshSummary=(await api(`sidebar/sessions/${sid}/evidence-reviews`)).reviews.find(r=>r.toolCallId==='smoke-research-two');
  assert(freshSummary.reviewId!==secondSummary.reviewId,'Fresh preparation reused cancelled review');
  assert((await api(`sidebar/evidence-reviews/${secondSummary.reviewId}`)).status==='cancelled','Fresh preparation replaced prior receipt');
  assert(second.querySelector('[data-evidence-confirmation]').value==='' && button(second,'start').disabled,'Fresh preview inherited text confirmation');
  assert((await counters()).submitted===2,'Fresh abstract preparation inferred before confirmation');
  panel.querySelector('[data-action="history"]').click();await wait(()=>panel.querySelector(`[data-action="read-history"][data-id="${sid}"]`),'History action missing');
  panel.querySelector(`[data-action="read-history"][data-id="${sid}"]`).click();
  await wait(()=>panel.querySelector('[data-role="status"]').textContent.includes('Saved conversation'),'Saved history did not open');
  await wait(()=>!button(card('smoke-research-one'),'open').disabled,'Saved review summaries did not load');
  // Delay a genuine owned GET across a history switch, even after its abort.
  const other=await api('sidebar/sessions',{});
  const originalFetch=window.fetch;let releaseOld;
  window.fetch=async (...args)=>{
    const response=await originalFetch(...args);
    if(String(args[0]).endsWith(`/evidence-reviews/${prior.reviewId}`) && args[1]?.method==='GET') {
      return new Promise(resolve=>{releaseOld=()=>resolve(response);});
    }
    return response;
  };
  openReview('smoke-research-one');await wait(()=>releaseOld,'Saved review GET was not captured');
  panel.querySelector('[data-action="history"]').click();await wait(()=>panel.querySelector(`[data-action="read-history"][data-id="${other.sessionId}"]`),'Other history missing');
  panel.querySelector(`[data-action="read-history"][data-id="${other.sessionId}"]`).click();await wait(()=>!card('smoke-research-one'),'History did not switch');
  window.fetch=originalFetch;releaseOld();await new Promise(resolve=>setTimeout(resolve,100));
  assert(!card('smoke-research-one') && !panel.textContent.includes('Supported by this abstract'),'Late review replaced the new conversation');
  panel.querySelector('[data-action="history"]').click();await wait(()=>panel.querySelector(`[data-action="read-history"][data-id="${sid}"]`),'Original history missing');
  panel.querySelector(`[data-action="read-history"][data-id="${sid}"]`).click();await wait(()=>card('smoke-research-one') && !button(card('smoke-research-one'),'open').disabled,'Original review card did not reload');
  await api(`sidebar/sessions/${other.sessionId}`,undefined,'DELETE');
  openReview('smoke-research-one');await wait(()=>card('smoke-research-one').textContent.includes('Supported by this abstract'),'Saved receipt was not restored');
  assert((await counters()).submitted===2,'Reopen triggered inference');
  // Keep technical details collapsed in the final reading-flow screenshot.
  card('smoke-research-one').scrollIntoView({block:'start'});
  return {...prior,status:receipt.status,resolvedModel:receipt.assessments[0].resolvedModel,submitted:2,completedPairs:1,excludedSubmitted:false,unknownUsageAttempts:1,unchangedAnswer:true,reopenWithoutInference:true,repreparedWithoutInference:true,endVoiceIndependent:true,staleHistoryReplyDiscarded:true,geometry,nvidiaModelCount:catalog.models.length};
}


async function exerciseTextWithoutVoice() {
  const panel = () => document.querySelector('radsysx-ai-chat-panel');
  const wait = async (fn) => { const end=Date.now()+18000; while(Date.now()<end) {if(await fn())return;await new Promise(r=>setTimeout(r,50));} throw Error('Text-only desktop acceptance timed out: '+panel().innerText); };
  const api=async(path)=>{const r=await fetch('/api/ai/'+path,{credentials:'include',cache:'no-store'});if(!r.ok)throw Error('Synthetic text API failure');return r.json();};
  await wait(()=>panel()?.querySelector('[data-action="research"]'));
  if((await api('_fixture/media')).activeProviders!==0)throw Error('Voice was active before text test');
  const confirmation=panel().querySelector('#radsysx-live-attestation');confirmation.value='synthetic';confirmation.dispatchEvent(new Event('change',{bubbles:true}));
  const fill=text=>{const input=panel().querySelector('textarea');input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));};
  fill('Discuss this synthetic CT series without voice.');
  panel().querySelector('.radsysx-ai-composer').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  await wait(()=>panel().querySelector('[data-role="thread"]').textContent.includes('Synthetic text reply without a Realtime connection'));
  const sid=panel().state.backendSessionId;
  const chat=await api('sidebar/sessions/'+sid);
  if(chat.session.mode!=='text' || chat.session.liveUrl!==null)throw Error('Text request allocated a voice session');
  panel().querySelector('[data-action="view-research"]').click();
  fill('Find public literature for synthetic research one.');panel().querySelector('[data-action="research"]').click();
  await wait(async()=> (await api('sidebar/sessions/'+sid)).tools.some(t=>t.name==='research_run' && t.status==='completed'));
  await wait(()=> !panel().querySelector('[data-action="review-latest"]').disabled);
  const completed=await api('sidebar/sessions/'+sid);
  if(!completed.events.some(e=>e.kind==='research_progress'&&e.stage==='searching_pubmed'))throw Error('Text-only research omitted progress');
  if((await api('_fixture/media')).activeProviders!==0)throw Error('Text or research opened a Realtime connection');
  panel().querySelector('[data-action="end-text"]').click();
  await wait(()=>panel().state.backendStatus==='disconnected');
  panel().querySelector('[data-action="history"]').click();
  await wait(()=>panel().querySelector(`[data-action="clear-history"][data-id="${sid}"]`));
  const originalConfirm=window.confirm;window.confirm=()=>true;
  try {panel().querySelector(`[data-action="clear-history"][data-id="${sid}"]`).click();} finally {window.confirm=originalConfirm;}
  await wait(()=>!panel().state.backendSessionId);
  if(!panel().querySelector('[data-role="history"]').hidden)panel().querySelector('[data-action="history"]').click();
  panel().querySelector('[data-action="view-chat"]').click();
  return {chat:true,research:true,jevEligible:true,voiceConnections:0,modelRecorded:completed.tools.every(t=>Boolean(t.research?.modelId))};
}

async function exerciseVisionWithoutVoice() {
  const panel = document.querySelector('radsysx-ai-chat-panel');
  const button = action => panel.querySelector(`[data-action="${action}"]`);
  const node = role => panel.querySelector(`[data-role="${role}"]`);
  const assert = (value, message) => { if (!value) throw Error(message); };
  const api = async (path, body) => {
    const response = await fetch('/api/ai/' + path, { credentials: 'include', cache: 'no-store',
      method: body ? 'PUT' : 'GET', headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined });
    assert(response.ok, `Synthetic vision request failed (HTTP ${response.status})`);
    return response.json();
  };
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(`Synthetic vision timed out waiting for ${label}`);
  };
  if (node('attachments').dataset.open === 'true') button('toggle-mention').click();
  await api('sidebar/codex/account');
  await api('sidebar/research-settings', { providerId: 'codex', modelId: 'synthetic-vision' });
  button('credentials').click();
  await wait(() => !button('reload-credentials').disabled, 'settings');
  button('reload-credentials').click();
  await wait(() => !node('study-share').hidden || !button('attach-view').hidden, 'image controls');
  button('close-credentials').click();
  const confirmation = panel.querySelector('#radsysx-live-attestation');
  confirmation.value = 'synthetic';
  confirmation.dispatchEvent(new Event('change', { bubbles: true }));

  const scoped = !node('study-share').hidden;
  const select = async value => {
    const scope = node('share-kind');
    scope.value = value;
    scope.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(() => !scope.disabled && scope.value === value, 'image scope');
  };
  const attach = async () => {
    button('attach-view').click();
    await wait(() => !node('view-attachment').hidden, 'local preview');
  };
  if (scoped) {
    assert(node('share-kind').value === 'off', 'Images enabled by default');
    await select('current_image');
    await select('off');
    assert((await api('_fixture/vision')).images === 0, 'Scope selection sent images');
    await select('current_image');
  }

  for (const [index, action] of ['chat', 'research'].entries()) {
    button('view-' + action).click();
    if (!scoped) await attach();
    assert((await api('_fixture/vision')).turns === index, 'Preview sent to provider');
    const input = panel.querySelector('textarea');
    input.value = 'Describe this synthetic active viewport' + (action === 'research' ? ' and find public evidence.' : '.');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // The scoped composer captures a fresh image on Send, then releases it on acknowledgement.
    let preview = node('image-preview').querySelector('img');
    const observer = new MutationObserver(() => { preview ||= node('image-preview').querySelector('img'); });
    observer.observe(node('image-preview'), { childList: true });
    try {
      if (action === 'research') button('research').click();
      else node('composer').requestSubmit();
      await wait(() => panel.state.backendSessionId, 'text session');
      const history = () => api('sidebar/sessions/' + panel.state.backendSessionId);
      const name = action === 'chat' ? 'text_chat' : 'research_run';
      await wait(async () => (await history()).tools.some(t => t.name === name && t.status === 'completed'), action);
      const saved = await history();
      assert(saved.tools.every(t => t.result.imageReceipt?.status === 'submitted'), 'Missing persisted image receipt');
      assert(preview?.src.startsWith('data:image/jpeg;base64,'), 'Missing local JPEG preview');
      await preview.decode();
      assert(preview.naturalWidth > 0 && !JSON.stringify(saved).includes(preview.src.split(',')[1]) &&
        !JSON.stringify(saved).includes('data:image'), 'Invalid preview or persisted image');
      await wait(() => node('view-attachment').hidden && !node('image-preview').childElementCount, 'preview release');
      assert((await api('_fixture/media')).activeProviders === 0, 'Vision opened voice');
    } finally {
      observer.disconnect();
    }
  }
  assert((await api('_fixture/vision')).images === 2, 'Expected exactly two submitted images');
  button('view-chat').click();
  assert(panel.innerText.includes('One viewport image submitted'), 'Chat omitted receipt');
  if (scoped) {
    assert(node('share-kind').value === 'current_image', 'Image scope was silently reset');
    await select('off');
  } else {
    await attach();
    button('remove-view').click();
    assert(node('view-attachment').hidden, 'Remove retained preview');
    await attach();
    node('view-attachment').querySelector('details').open = true;
  }
  assert((await api('_fixture/vision')).images === 2, 'Removal or inspection sent an image');
  return { chat: true, research: true, scoped, localPreview: true, imagesSubmitted: 2,
    voiceConnections: 0, historyContainsPixels: false, cloudCalls: false };
}

async function exerciseStudyExploration(real = false) {
  const panel=()=>document.querySelector('radsysx-ai-chat-panel');
  const button=a=>panel().querySelector(`[data-action="${a}"]`);
  const api=async(path,body)=>{const r=await fetch('/api/ai/'+path,{credentials:'include',cache:'no-store',method:body?'PUT':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});if(!r.ok)throw Error('Study API '+r.status);return r.json();};
  const wait=async(fn,label)=>{const end=Date.now()+(real?610000:120000);while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,500));}throw Error('Study timeout: '+label+' '+panel().querySelector('[data-role="status"]').textContent+' '+panel().querySelector('[data-role="study-progress"]').textContent);};
  console.log('study-phase: model');
  const account = await api('sidebar/codex/account');
  if (real && !account.signedIn) throw Error('Sign in with ChatGPT in the desktop app before real Codex acceptance.');
  await api('sidebar/research-settings',{providerId:'codex',modelId:real?'gpt-6-astra':'synthetic-vision'});
  console.log('study-phase: settings');
  button('credentials').click();await wait(()=>!panel().querySelector('[data-role="research-model"]').disabled,'models');button('close-credentials').click();
  const confirmation=panel().querySelector('#radsysx-live-attestation');confirmation.value='synthetic';confirmation.dispatchEvent(new Event('change',{bubbles:true}));
  const scope=panel().querySelector('[data-role="share-kind"]');scope.value='series';scope.dispatchEvent(new Event('change',{bubbles:true}));
  await wait(()=>!scope.disabled,'scope selection');
  const tools=panel().querySelector('[data-role="share-tools"]');tools.checked=true;tools.dispatchEvent(new Event('change',{bubbles:true}));
  if(panel().querySelector('[data-role="attachments"]').dataset.open==='true')button('toggle-mention').click();
  await wait(()=>!scope.disabled,'tool permission');
  if(!real)button('view-research').click();
  console.log('study-phase: send');
  const input=panel().querySelector('textarea');input.value=real?'Inspect every frame in this synthetic series using your viewer tools. A late frame contains small bright rectangles. Count them from the pixels, not metadata. Navigate to slice index 31, set window width 800 and center 80, and observe the active pane. Fetch technical series metadata too. Also search PubMed once for a recent lung nodule CT radiomics systematic review as a separate public literature check; cite one returned source. In your final answer include the exact line Marker count: N with the number you saw.':'Review every frame in this synthetic series, navigate to its late frame, adjust the window and observe the reading workspace.';input.dispatchEvent(new Event('input',{bubbles:true}));
  panel().querySelector('[data-role="composer"]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  await wait(()=>panel().state.backendSessionId,'owned text session');
  const sid=panel().state.backendSessionId;
  let history;
  await wait(async()=>{history=await api('sidebar/sessions/'+sid);return history.tools.some(t=>t.name===(real?'text_chat':'research_run')&&['completed','failed','cancelled'].includes(t.status));},'result');
  let result=history.tools.find(t=>t.name===(real?'text_chat':'research_run'));
  if(!real){
    if(result.status!=='completed'||result.result.explorationReceipt.coverage[0].delivered.length!==8)throw Error('Expected first batch receipt');
    await wait(()=>button('study-continue')&&!button('study-continue').disabled,'continue available');
    const previous=result.toolCallId;input.value='Keep this unsent draft';input.dispatchEvent(new Event('input',{bubbles:true}));
    button('study-continue').click();
    await wait(async()=>{history=await api('sidebar/sessions/'+sid);result=history.tools.find(t=>t.name==='research_run'&&t.toolCallId!==previous);return result&&['completed','failed','cancelled'].includes(result.status);},'continued research');
    if(input.value!=='Keep this unsent draft')throw Error('Continue replaced draft');
  }
  if(result.status!=='completed')throw Error('Study request failed '+JSON.stringify(result.result));
  const coverage=result.result.explorationReceipt.coverage[0];
  if(coverage.frameCount!==34 || coverage.delivered.length!==34 || coverage.status!=='complete')throw Error('Incomplete study delivery');
  if(JSON.stringify(history).includes('data:image'))throw Error('Persisted pixels');
  if(real&&(!result.result.pubmedSearches?.length||!result.result.sources?.length))throw Error('Real scoped PubMed search did not return sources');
  if (!real) {
    const counters=await api('_fixture/vision');if(counters.studyImages<35||counters.studyActions!==2)throw Error('Missing native observation/action');
    if((await api('_fixture/media')).activeProviders!==0)throw Error('Study review allocated voice');
  }
  await wait(()=>panel().querySelector('[data-role="study-progress"]').textContent.includes('34 of 34 frames sent'),'coverage UI');
  await wait(()=>!panel().querySelector('[aria-label="Send message"]').disabled && panel().querySelector(real?'[data-role="thread"]':'[data-role="research-tools"]').textContent.includes(result.result.summary.split('\n')[0]),'visible completed answer');
  const seriesImages=result.result.explorationReceipt.imagesDelivered;
  if(!real){
    const prior=new Set(history.tools.map(t=>t.toolCallId));
    scope.value='entire_view';scope.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>!scope.disabled,'reading view selection');
    input.value='Inspect the visible reading view';input.dispatchEvent(new Event('input',{bubbles:true}));panel().querySelector('[data-role="composer"]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    await wait(async()=>{history=await api('sidebar/sessions/'+sid);result=history.tools.find(t=>t.name==='research_run'&&!prior.has(t.toolCallId));return result&&['completed','failed','cancelled'].includes(result.status);},'reading view research');
    if(result.status!=='completed'||result.result.explorationReceipt.scopeKind!=='entire_view'||result.result.explorationReceipt.imagesDelivered!==2||result.result.explorationReceipt.coverage.some(c=>c.delivered.length))throw Error('Reading view expanded to offscreen frames');
    await wait(()=>!scope.disabled,'reading view complete');
    scope.value='current_image';scope.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>!scope.disabled,'current image selection');
    prior.add(result.toolCallId);input.value='Inspect this single viewport';input.dispatchEvent(new Event('input',{bubbles:true}));panel().querySelector('[data-role="composer"]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    await wait(async()=>{history=await api('sidebar/sessions/'+sid);result=history.tools.find(t=>t.name==='research_run'&&!prior.has(t.toolCallId));return result&&['completed','failed','cancelled'].includes(result.status);},'single image research');
    if(result.status!=='completed'||!result.result.imageReceipt||result.result.explorationReceipt)throw Error('Current image did not use single image path');
  }
  return {framesDelivered:34,continuedResearch:!real,scopeCounts:real?undefined:{currentImage:1,readingView:2,seriesFrames:34},imagesDelivered:seriesImages,cloudCalls:real,...(real?{answer:result.result.summary}:{nativeActions:2,paneObserved:true,voiceConnections:0})};
}


async function exerciseTargetedReading() {
  const managers=window.__RADSYSX_OHIF_MANAGERS__,services=managers.servicesManager.services;
  const adapter=new window.__RadSysXSmokeAdapter.OHIFAdapter();adapter.bind(managers);
  const wait=async(fn)=>{const end=Date.now()+8000;while(!fn()){if(Date.now()>end)throw Error('Two-pane fixture not ready');await new Promise(r=>setTimeout(r,40));}};
  const displaySetInstanceUID=services.displaySetService.activeDisplaySets[0].displaySetInstanceUID;
  await adapter.execute('viewer_set_layout',{rows:1,columns:2});
  const ids=[...services.viewportGridService.getState().viewports.keys()];
  await managers.commandsManager.runCommand('setDisplaySetsForViewports',{viewportsToUpdate:ids.map(viewportId=>({viewportId,displaySetInstanceUIDs:[displaySetInstanceUID]}))},'CORNERSTONE');
  await wait(()=>ids.every(id=>services.cornerstoneViewportService.getCornerstoneViewport(id)?.getImageIds?.().length===34));
  const panes=adapter.context().state.viewports;
  await adapter.execute('viewer_select_viewport',{viewportId:panes[0].id});
  const first=services.cornerstoneViewportService.getCornerstoneViewport(ids[0]);
  const before=first.getCurrentImageIdIndex();
  await adapter.execute('viewer_jump_to_slice',{viewportId:panes[1].id,index:15});
  await adapter.execute('viewer_set_window_level',{viewportId:panes[1].id,preset:'brain'});
  const state=adapter.context().state;
  if(state.viewportId!==panes[1].id||state.index!==15||state.windowWidth!==80||state.windowCenter!==40||first.getCurrentImageIdIndex()!==before)throw Error('Named pane or native brain preset failed');
  await adapter.execute('viewer_set_layout',{rows:1,columns:1});
  return {targetedSecondPane:true,firstPaneUnchanged:true,index:15,brainWindow:80,brainCenter:40};
}
