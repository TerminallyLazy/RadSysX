import type { AppMode } from "./contracts";
export type { AppMode } from "./contracts";

const DEFAULT_BACKEND_URL = "http://localhost:8000";

function normalizeMode(value: string | undefined): AppMode {
  const mode = (value ?? "research").trim().toLowerCase();
  if (mode === "research" || mode === "pilot" || mode === "clinical") {
    return mode;
  }
  throw new Error("RADSYSX_APP_MODE must be research, pilot, or clinical.");
}

function readProcessEnv(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }
  return process.env[name];
}

function readPublicAppModeEnv(): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }
  return process.env.NEXT_PUBLIC_RADSYSX_APP_MODE;
}

function readPublicBackendUrlEnv(): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }
  return process.env.NEXT_PUBLIC_BACKEND_URL;
}

function readPublicViewerUrlEnv(): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }
  return process.env.NEXT_PUBLIC_VIEWER_BASE_URL;
}

export function getAppMode(): AppMode {
  return normalizeMode(
    readProcessEnv("RADSYSX_APP_MODE") ?? readPublicAppModeEnv(),
  );
}

export function getPublicAppMode(): AppMode {
  return normalizeMode(readPublicAppModeEnv());
}

export function isResearchMode(): boolean {
  return getAppMode() === "research";
}

export const isExperimentalImagingEnabled = isResearchMode;

export function getBackendBaseUrl(): string {
  const explicit = readPublicBackendUrlEnv() ?? readProcessEnv("NEXT_PUBLIC_BACKEND_URL");
  if (explicit) {
    return explicit.replace(/\/$/, "");
  }

  if (typeof window !== "undefined") {
    return "";
  }

  return DEFAULT_BACKEND_URL;
}

export function getViewerBaseUrl(): string {
  const explicit = readPublicViewerUrlEnv() ?? readProcessEnv("NEXT_PUBLIC_VIEWER_BASE_URL");
  return (explicit ?? "/viewer").replace(/\/$/, "");
}

export function getLoginReturnPath(next: string | null, origin: string): string {
  if (!next?.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/worklist";
  try {
    const url = new URL(next, origin);
    if (url.origin === origin && !url.pathname.startsWith("//")) {
      return url.pathname + url.search + url.hash;
    }
  } catch {
    // Invalid destinations return to the authenticated worklist.
  }
  return "/worklist";
}
