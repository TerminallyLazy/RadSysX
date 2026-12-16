import { getBackendBaseUrl } from "@radsysx/clinical-web/env";
import type {
  EvidencePrepareRequest, EvidenceStartRequest, EvidenceRetryRequest, EvidenceReviewDetail, EvidenceReviewList,
  AIJobRecord,
  AIJobRequest,
  AICredentialSaveRequest,
  AIResearchSettings,
  AIResearchModels,
  ResearchProviderId,
  AICredentialStatusResponse,
  AIProviderCredentialStatus,
  AISidebarCapabilities,
  AISidebarMessageRequest,
  AISidebarSessionCreateRequest,
  AISidebarSessionResponse,
  AISidebarTurnResponse,
  AuditStudyResponse,
  BiomedParseDemoCapabilities,
  BiomedParseDemoRunRequest,
  BiomedParseDemoRunResponse,
  ClinicalPlatformConfig,
  DerivedResultRequest,
  DerivedResultResponse,
  DerivedResultStowRequest,
  ImagingLaunchRequest,
  ImagingLaunchResolveResponse,
  ImagingLaunchResponse,
  LocalImagingImportResponse,
  LocalImagingStudyAnalysisResponse,
  LocalImagingStudyAssetsResponse,
  LocalLoginRequest,
  LocalLoginResponse,
  ReportDraftRequest,
  ReportRecord,
  SessionResponse,
  StudyWorkspace,
  WorklistResponse,
} from "./contracts";

type ClinicalApiOptions = {
  baseUrl?: string;
};

export function resolveClinicalApiUrl(path: string, options?: ClinicalApiOptions): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  return `${options?.baseUrl ?? getBackendBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

function clinicalError(status: number): string {
  switch (status) {
    case 401: return "Your session has ended. Sign in again.";
    case 403: return "This action is unavailable for your current session.";
    case 404: return "The requested resource is unavailable. Refresh and try again.";
    case 409: return "This request conflicts with an existing study or record.";
    case 413: return "This selection exceeds the import limit. Try a smaller batch.";
    default: return `Clinical request failed (HTTP ${status}).`;
  }
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  options?: ClinicalApiOptions,
): Promise<T> {
  const response = await fetch(resolveClinicalApiUrl(path, options), {
    ...init,
    credentials: "include",
    cache: "no-store",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });

  if (!response.ok) {
    throw new Error(clinicalError(response.status));
  }

  return response.json() as Promise<T>;
}

async function requestEvidence<T>(path: string, init: RequestInit, options?: ClinicalApiOptions): Promise<T> {
  const response = await fetch(resolveClinicalApiUrl(`/api/ai/sidebar${path}`, options), {
    ...init, credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json" },
  });
  if (!response.ok) throw new Error("Evidence review request failed. Refresh the review or sign in again.");
  return response.json() as Promise<T>;
}

async function requestAIText<T>(path: string, init: RequestInit, options?: ClinicalApiOptions): Promise<T> {
  const response = await fetch(resolveClinicalApiUrl(path, options), {
    ...init, credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json" },
  });
  if (!response.ok) throw new Error(`Text/research request failed (${response.status}). Check the model settings and current data confirmation.`);
  return response.json() as Promise<T>;
}

async function requestMultipart<T>(
  path: string,
  form: FormData,
  options?: ClinicalApiOptions,
): Promise<T> {
  const response = await fetch(resolveClinicalApiUrl(path, options), {
    method: "POST",
    body: form,
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error(clinicalError(response.status));
  }

  return response.json() as Promise<T>;
}

async function requestAICredentials(
  path: string, init: RequestInit, options?: ClinicalApiOptions,
): Promise<AICredentialStatusResponse> {
  const response = await fetch(resolveClinicalApiUrl(path, options), {
    ...init, credentials: "include", cache: "no-store",
    headers: { "Content-Type": "application/json" },
  });
  // Credential endpoints must not surface a proxy/server response that could echo
  // submitted input. The backend's detailed logs and history never receive keys.
  if (!response.ok) throw new Error(response.status === 401 ? "Sign in to manage API keys."
    : response.status === 422 ? "Enter a valid API key without spaces."
    : "API key settings could not be updated. Check the connection and try again.");
  return response.json() as Promise<AICredentialStatusResponse>;
}

export function createClinicalApi(options?: ClinicalApiOptions) {
  return {
    getSession(signal?: AbortSignal): Promise<SessionResponse> {
      return requestJson("/api/auth/session", { signal }, options);
    },

    localLogin(payload: LocalLoginRequest): Promise<LocalLoginResponse> {
      return requestJson("/api/auth/local-login", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    logout(): Promise<SessionResponse> {
      return requestJson("/api/auth/logout", { method: "POST" }, options);
    },

    getPlatformConfig(signal?: AbortSignal): Promise<ClinicalPlatformConfig> {
      return requestJson("/api/platform/config", { signal }, options);
    },

    getWorklist(signal?: AbortSignal): Promise<WorklistResponse> {
      return requestJson("/api/worklist", { signal }, options);
    },

    importLocalImaging(files: File[]): Promise<LocalImagingImportResponse> {
      const form = new FormData();
      const relativePaths: string[] = [];
      for (const file of files) {
        const relativePath = readBrowserRelativePath(file);
        relativePaths.push(relativePath);
        form.append("files", file, relativePath);
      }
      form.set("relativePaths", JSON.stringify(relativePaths));
      return requestMultipart("/api/local-imaging/import", form, options);
    },

    getLocalImagingStudyAssets(studyInstanceUID: string, signal?: AbortSignal): Promise<LocalImagingStudyAssetsResponse> {
      return requestJson(
        `/api/local-imaging/studies/${encodeURIComponent(studyInstanceUID)}/assets`,
        { signal },
        options,
      );
    },

    getLocalImagingStudyAnalysis(studyInstanceUID: string, signal?: AbortSignal): Promise<LocalImagingStudyAnalysisResponse> {
      return requestJson(
        `/api/local-imaging/studies/${encodeURIComponent(studyInstanceUID)}/analysis`,
        { signal },
        options,
      );
    },

    getBiomedParseDemoCapabilities(signal?: AbortSignal): Promise<BiomedParseDemoCapabilities> {
      return requestJson("/api/ai/biomedparse-demo/capabilities", { signal }, options);
    },

    runBiomedParseDemo(payload: BiomedParseDemoRunRequest = {}): Promise<BiomedParseDemoRunResponse> {
      return requestJson("/api/ai/biomedparse-demo/run", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    launchImaging(payload: ImagingLaunchRequest): Promise<ImagingLaunchResponse> {
      return requestJson("/api/imaging/launch", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    resolveLaunch(launchToken: string): Promise<ImagingLaunchResolveResponse> {
      const params = new URLSearchParams({ launch: launchToken });
      return requestJson(`/api/imaging/launch/resolve?${params.toString()}`, undefined, options);
    },

    saveDraft(payload: ReportDraftRequest): Promise<ReportRecord> {
      return requestJson("/api/reports/draft", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    createAIJob(payload: AIJobRequest): Promise<AIJobRecord> {
      return requestJson("/api/ai/jobs", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    prepareAIEvidenceReview(sessionId: string, toolCallId: string, request: EvidencePrepareRequest): Promise<EvidenceReviewDetail> {
      return requestEvidence(`/sessions/${encodeURIComponent(sessionId)}/tools/${encodeURIComponent(toolCallId)}/evidence-reviews`, { method: 'POST', body: JSON.stringify(request) }, options);
    },
    listAIEvidenceReviews(sessionId: string): Promise<EvidenceReviewList> {
      return requestEvidence(`/sessions/${encodeURIComponent(sessionId)}/evidence-reviews`, { method: 'GET' }, options);
    },
    getAIEvidenceReview(reviewId: string, signal?: AbortSignal): Promise<EvidenceReviewDetail> {
      return requestEvidence(`/evidence-reviews/${encodeURIComponent(reviewId)}`, { method: 'GET', signal }, options);
    },
    startAIEvidenceReview(reviewId: string, request: EvidenceStartRequest): Promise<EvidenceReviewDetail> {
      return requestEvidence(`/evidence-reviews/${encodeURIComponent(reviewId)}/start`, { method: 'POST', body: JSON.stringify(request) }, options);
    },
    retryAIEvidenceReview(reviewId: string, request: EvidenceRetryRequest): Promise<EvidenceReviewDetail> {
      return requestEvidence(`/evidence-reviews/${encodeURIComponent(reviewId)}/retry`, { method: 'POST', body: JSON.stringify(request) }, options);
    },
    cancelAIEvidenceReview(reviewId: string): Promise<EvidenceReviewDetail> {
      return requestEvidence(`/evidence-reviews/${encodeURIComponent(reviewId)}/cancel`, { method: 'POST' }, options);
    },

    getAISidebarCapabilities(): Promise<AISidebarCapabilities> {
      return requestJson("/api/ai/sidebar/capabilities", undefined, options);
    },

    getAIResearchSettings(): Promise<AIResearchSettings> {
      return requestJson("/api/ai/sidebar/research-settings", { cache: "no-store" }, options);
    },

    getAICodexAccount(): Promise<import("./contracts").AICodexAccount> {
      return requestAIText("/api/ai/sidebar/codex/account", { method: "GET" }, options);
    },

    startAICodexLogin(): Promise<{ authUrl: string }> {
      return requestAIText("/api/ai/sidebar/codex/login", { method: "POST", body: "{}" }, options);
    },

    signOutAICodex(): Promise<import("./contracts").AICodexAccount> {
      return requestAIText("/api/ai/sidebar/codex/logout", { method: "POST", body: "{}" }, options);
    },

    getAIResearchModels(providerId: ResearchProviderId, refresh = false): Promise<AIResearchModels> {
      return requestJson(`/api/ai/sidebar/research-settings/models/${encodeURIComponent(providerId)}${refresh ? '?refresh=true' : ''}`, { cache: "no-store" }, options);
    },

    saveAIResearchSettings(payload: Pick<AIResearchSettings, "providerId" | "modelId">): Promise<AIResearchSettings> {
      return requestJson("/api/ai/sidebar/research-settings", { method: "PUT", body: JSON.stringify(payload), cache: "no-store" }, options);
    },

    getAICredentials(): Promise<AICredentialStatusResponse> {
      return requestAICredentials("/api/ai/sidebar/credentials", { method: "GET" }, options);
    },

    saveAICredential(providerId: AIProviderCredentialStatus["id"], payload: AICredentialSaveRequest): Promise<AICredentialStatusResponse> {
      return requestAICredentials(`/api/ai/sidebar/credentials/${encodeURIComponent(providerId)}`, {
        method: "PUT", body: JSON.stringify(payload),
      }, options);
    },

    deleteAICredential(providerId: AIProviderCredentialStatus["id"]): Promise<AICredentialStatusResponse> {
      return requestAICredentials(`/api/ai/sidebar/credentials/${encodeURIComponent(providerId)}`, { method: "DELETE" }, options);
    },

    createAISidebarSession(payload: AISidebarSessionCreateRequest = {}): Promise<AISidebarSessionResponse> {
      return requestJson("/api/ai/sidebar/sessions", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    createAITextSession(payload: import("./contracts").AITextSessionRequest): Promise<AISidebarSessionResponse> {
      return requestAIText("/api/ai/sidebar/text-sessions", { method: "POST", body: JSON.stringify(payload) }, options);
    },

    submitAITextTurn(sessionId: string, payload: import("./contracts").AITextTurnRequest): Promise<import("./ai-live").AILiveTool> {
      return requestAIText(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/text-turns`, { method: "POST", body: JSON.stringify(payload) }, options);
    },

    submitAISidebarMessage(
      sessionId: string,
      payload: AISidebarMessageRequest,
    ): Promise<AISidebarTurnResponse> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/messages`, {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    listAILiveSessions(): Promise<{ sessions: AISidebarSessionResponse[] }> {
      return requestJson("/api/ai/sidebar/sessions", undefined, options);
    },
    getAILiveHistory(sessionId: string): Promise<import("./ai-live").AILiveHistory> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}`, undefined, options);
    },
    updateAILiveContext(sessionId: string, payload: import("./ai-live").AILiveContextUpdate): Promise<AISidebarSessionResponse> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/context`, {
        method: "POST", body: JSON.stringify(payload),
      }, options);
    },
    closeAILiveSession(sessionId: string): Promise<AISidebarSessionResponse> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/close`, { method: "POST" }, options);
    },
    deleteAILiveHistory(sessionId: string): Promise<{ deleted: boolean }> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }, options);
    },
    decideAILiveTool(sessionId: string, toolId: string, contextVersion: number, approved: boolean): Promise<import("./ai-live").AILiveTool> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/tools/${encodeURIComponent(toolId)}/decision`, {
        method: "POST", body: JSON.stringify({ contextVersion, approved }),
      }, options);
    },
    cancelAILiveTool(sessionId: string, toolId: string): Promise<import("./ai-live").AILiveTool> {
      return requestJson(`/api/ai/sidebar/sessions/${encodeURIComponent(sessionId)}/tools/${encodeURIComponent(toolId)}/cancel`, { method: "POST" }, options);
    },

    storeDerivedResults(payload: DerivedResultRequest): Promise<DerivedResultResponse> {
      return requestJson("/api/derived-results", {
        method: "POST",
        body: JSON.stringify(payload),
      }, options);
    },

    storeDerivedResultsStow(
      payload: DerivedResultStowRequest,
      files: File[],
    ): Promise<DerivedResultResponse> {
      const form = new FormData();
      form.set("studyInstanceUID", payload.studyInstanceUID);
      form.set("objectType", payload.objectType);
      form.set("storageClass", payload.storageClass);
      if (payload.seriesInstanceUID) {
        form.set("seriesInstanceUID", payload.seriesInstanceUID);
      }
      if (payload.sopInstanceUID) {
        form.set("sopInstanceUID", payload.sopInstanceUID);
      }
      form.set("contentType", payload.contentType ?? "application/dicom");
      form.set("metadata", JSON.stringify(payload.metadata ?? {}));
      if (payload.traceId) {
        form.set("traceId", payload.traceId);
      }
      for (const file of files) {
        form.append("files", file, "derived.dcm");
      }
      return requestMultipart("/api/derived-results/stow", form, options);
    },

    getAuditForStudy(studyInstanceUID: string): Promise<AuditStudyResponse> {
      return requestJson(`/api/audit/studies/${encodeURIComponent(studyInstanceUID)}`, undefined, options);
    },

    getStudyWorkspace(studyInstanceUID: string): Promise<StudyWorkspace> {
      return requestJson(`/api/studies/${encodeURIComponent(studyInstanceUID)}/workspace`, undefined, options);
    },
  };
}

function readBrowserRelativePath(file: File): string {
  const maybeRelative = (
    file as File & {
      radsysxRelativePath?: string;
      webkitRelativePath?: string;
    }
  ).radsysxRelativePath ?? (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return maybeRelative && maybeRelative.trim() ? maybeRelative : file.name;
}

export const clinicalApi = createClinicalApi();
