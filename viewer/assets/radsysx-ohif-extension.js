// @ts-check

/** @typedef {import("@radsysx/clinical-web/contracts").ImagingLaunchResolveResponse} ImagingLaunchResolveResponse */
/** @typedef {import("@radsysx/clinical-web/contracts").StudyWorkspace} StudyWorkspace */
/** @typedef {import("@radsysx/clinical-web/contracts").ReportRecord} ReportRecord */

(function radsysxOHIFExtension() {
  const React = window.React;
  if (!React) {
    throw new Error("The RadSysX OHIF extension requires React to be available globally.");
  }

  const EXTENSION_ID = "@radsysx/extension-clinical";
  const DEFAULT_DICOMWEB_NAMESPACE = "@ohif/extension-default.dataSourcesModule.dicomweb";
  const WORKSPACE_PANEL_ID = `${EXTENSION_ID}.panelModule.workspace`;
  const AI_CHAT_PANEL_ID = `${EXTENSION_ID}.panelModule.aiChat`;
  const AI_ATTACHMENT_OPTIONS = [
    {
      kind: "roi",
      label: "ROI",
      body: "Current region context",
    },
    {
      kind: "segmentation",
      label: "Segmentation",
      body: "Visible segment context",
    },
    {
      kind: "measurement",
      label: "Measurement",
      body: "Active measurement context",
    },
  ];

  // OHIF can unmount the panel when switching tabs. Never carry a draft to another launch.
  const drafts = new WeakMap();
  class WorkspaceError extends Error {}

  class RadSysXWorkspacePanel extends HTMLElement {
    connectedCallback() {
      const launch = window.__RADSYSX_LAUNCH__;
      if (this.state && this.state.launch === launch) return;
      this.classList.add("radsysx-panel-root");
      this.state = {
        launch,
        workspace: /** @type {StudyWorkspace | null} */ (null),
        message: /** @type {string | null} */ (null),
        error: /** @type {string | null} */ (null),
        loading: false,
      };
      window.__RADSYSX_CLEAN_VIEWER_URL__?.();
      void this.refreshWorkspace();
    }

    resolvedLaunch() {
      const launch = /** @type {ImagingLaunchResolveResponse | undefined} */ (window.__RADSYSX_LAUNCH__);
      return launch === this.state.launch ? launch : undefined;
    }

    latestReport() {
      return this.state.workspace?.reports?.[0] ?? null;
    }

    get reportDraft() {
      return drafts.get(this.resolvedLaunch());
    }

    setReportDraft(value) {
      const launch = this.resolvedLaunch();
      if (!launch?.context.scopes.includes("report.write") || !launch.viewerRuntime.featureFlags.reportPanel ||
          !this.state.workspace || this.state.loading) return;
      if (value) {
        const base = this.reportDraft ? this.reportDraft.base : this.latestReport();
        drafts.set(launch, { base, findings: value.findings, impression: value.impression });
        this.querySelector("[data-unsaved]")?.removeAttribute("hidden");
      } else {
        drafts.delete(launch);
      }
    }

    async refreshWorkspace(action) {
      const state = this.state;
      const resolved = this.resolvedLaunch();
      if (state.loading) return;
      if (!resolved) {
        this.render();
        return;
      }
      state.loading = true;
      state.message = null;
      state.error = null;
      this.inert = true;
      this.render();
      try {
        if (action) state.message = await action();
        if (this.resolvedLaunch() !== resolved) return;
        const workspace = await requestJson(
          `/api/studies/${encodeURIComponent(resolved.context.studyInstanceUID)}/workspace`,
        );
        if (workspace.worklistRow?.studyInstanceUID !== resolved.context.studyInstanceUID) {
          throw new WorkspaceError("Unable to verify the workspace study.");
        }
        state.workspace = workspace;
      } catch (error) {
        state.error = error instanceof WorkspaceError ? error.message : "The workspace request failed. Refresh to verify.";
      } finally {
        state.loading = false;
        if (state === this.state) {
          this.inert = false;
          this.render();
          document.getElementById("radsysx-loader")?.remove();
        }
      }
    }

    async saveReport(status) {
      const resolved = this.resolvedLaunch();
      if (!resolved?.context.scopes.includes("report.write") || !resolved.viewerRuntime.featureFlags.reportPanel ||
          !this.state.workspace) return;
      const draft = this.reportDraft;
      const report = draft ? draft.base : this.latestReport();
      const closed = report?.status === "final" || report?.status === "amended";
      const state = this.state;
      await this.refreshWorkspace(async () => {
        if (draft && (report?.reportId !== this.latestReport()?.reportId || report?.updatedAt !== this.latestReport()?.updatedAt)) {
          throw new WorkspaceError("The saved report changed. Copy local edits before discarding them to load the latest version.");
        }
        const saved = await requestJson("/api/reports/draft", {
          method: "POST",
          body: JSON.stringify({
            reportId: closed ? undefined : report?.reportId,
            expectedUpdatedAt: closed ? undefined : report?.updatedAt,
            studyInstanceUID: resolved.context.studyInstanceUID,
            status,
            findingsSummary: draft?.findings ?? report?.findingsSummary ?? "",
            impression: draft?.impression ?? report?.impression ?? "",
          }),
        });
        if (saved.studyInstanceUID !== resolved.context.studyInstanceUID || !saved.reportId) {
          throw new WorkspaceError("Report save was not confirmed. Refresh to verify.");
        }
        if (drafts.get(resolved) === draft) drafts.delete(resolved);
        state.workspace.reports = [saved, ...state.workspace.reports.filter(item => item.reportId !== saved.reportId)];
        return status === "final" ? "Report finalized." : "Draft report saved.";
      });
    }

    async queueShadowTriage() {
      const resolved = this.resolvedLaunch();
      if (!resolved?.context.scopes.includes("ai.run") || !resolved.viewerRuntime.featureFlags.aiPanel) return;
      await this.refreshWorkspace(async () => {
        await requestJson("/api/ai/jobs", {
          method: "POST",
          body: JSON.stringify({
            kind: "triage",
            workflowMode: "shadow",
            studyInstanceUID: resolved.context.studyInstanceUID,
            modelId: "triage-model",
            modelVersion: "1.0.0",
            inputHash: `study:${resolved.context.studyInstanceUID}:shadow`,
          }),
        });
        return "Shadow triage queued.";
      });
    }

    async uploadDerived(objectType, storageClass, inputId) {
      const resolved = this.resolvedLaunch();
      if (!resolved?.context.scopes.includes("derived.write") || !resolved.viewerRuntime.featureFlags.derivedPanel) return;
      const input = /** @type {HTMLInputElement | null} */ (this.querySelector(`#${inputId}`));
      const file = input?.files?.[0];
      await this.refreshWorkspace(async () => {
        if (!file) throw new WorkspaceError(`Select a ${storageClass} DICOM file first.`);
        const form = new FormData();
        form.set("studyInstanceUID", resolved.context.studyInstanceUID);
        form.set("objectType", objectType);
        form.set("storageClass", storageClass);
        form.set("metadata", JSON.stringify({ source: "radsysx-ohif-panel" }));
        form.append("files", file, "derived.dcm");
        const response = await fetch("/api/derived-results/stow", {
          method: "POST",
          body: form,
          credentials: "include",
        }).catch(() => null);
        if (!response?.ok) {
          if (response?.status === 503) throw new WorkspaceError("DICOMweb storage is unavailable.");
          if (response?.status === 422) throw new WorkspaceError("Check the DICOM study, instance and storage type.");
          throw new WorkspaceError("Storage was not confirmed. Verify the archive before retrying.");
        }
        const { result } = await response.json().catch(() => ({}));
        if (!Array.isArray(result?.stored) || result.stored.length !== 1 || !result.stored[0]) {
          throw new WorkspaceError("Storage was not confirmed. Verify the archive before retrying.");
        }
        return result.warnings?.length
          ? `${storageClass} stored with a warning. Verify the instance in the archive.`
          : `${storageClass} storage confirmed by the archive.`;
      });
    }

    bindActions() {
      const findings = this.querySelector("#radsysx-findings");
      const impression = this.querySelector("#radsysx-impression");
      const edit = () => this.setReportDraft({ findings: findings.value, impression: impression.value });
      findings?.addEventListener("input", edit);
      impression?.addEventListener("input", edit);
      const bind = (name, action) => this.querySelector(`[data-action='${name}']`)?.addEventListener("click", action);
      bind("refresh", () => this.refreshWorkspace());
      bind("discard-draft", () => {
        if (window.confirm("Discard your unsaved report edits and load the saved version?")) {
          this.setReportDraft(null);
          void this.refreshWorkspace();
        }
      });
      bind("save-draft", () => this.saveReport("draft"));
      bind("finalize-report", () => this.saveReport("final"));
      bind("queue-ai", () => this.queueShadowTriage());
      bind("upload-sr", () => this.uploadDerived("sr", "SR", "radsysx-upload-sr"));
      bind("upload-seg", () => this.uploadDerived("seg", "SEG", "radsysx-upload-seg"));
    }

    render() {
      const resolved = this.resolvedLaunch();
      if (!resolved) {
        this.textContent = "Viewer launch context is unavailable.";
        return;
      }
      const report = this.latestReport();
      const flags = resolved.viewerRuntime.featureFlags;
      const scopes = resolved.context.scopes;
      const workspace = this.state.workspace;
      const canWriteReport = workspace && scopes.includes("report.write");
      const draft = canWriteReport && this.reportDraft;
      const canQueue = flags.aiPanel && scopes.includes("ai.run");
      const canUpload = flags.derivedPanel && scopes.includes("derived.write");
      const auditItems = workspace?.audit?.slice(0, 8) ?? [];
      this.innerHTML = `
        <div class="radsysx-panel-shell">
          <div class="radsysx-panel-header">
            <div>
              <div class="radsysx-panel-kicker">RadSysX Clinical Workspace</div>
              <div class="radsysx-panel-title">${escapeHtml(
                resolved?.context.accessionNumber ?? "Governed viewer session",
              )}</div>
              <div class="radsysx-panel-subtitle">
                ${escapeHtml(resolved?.viewerRuntime.viewerKind ?? "ohif")} runtime
              </div>
            </div>
            <button class="radsysx-ghost-button" data-action="refresh" type="button">
              Refresh
            </button>
          </div>

          ${
            this.state.loading
              ? '<div class="radsysx-status">Loading governed workspace state...</div>'
              : ""
          }
          ${
            this.state.message
              ? `<div class="radsysx-status radsysx-status-success" role="status">${escapeHtml(this.state.message)}</div>`
              : ""
          }
          ${
            this.state.error
              ? `<div class="radsysx-status radsysx-status-error" role="alert">${escapeHtml(this.state.error)}</div>`
              : ""
          }

          ${
            flags.reportPanel && scopes.includes("report.read")
              ? `
                <section class="radsysx-section">
                  <div class="radsysx-section-title">Report</div>
                  <label class="radsysx-field">
                    <span>Findings</span>
                    <textarea id="radsysx-findings" rows="5" ${canWriteReport ? "" : "readonly"}>${escapeHtml(draft?.findings ?? report?.findingsSummary ?? "")}</textarea>
                  </label>
                  <label class="radsysx-field">
                    <span>Impression</span>
                    <textarea id="radsysx-impression" rows="4" ${canWriteReport ? "" : "readonly"}>${escapeHtml(draft?.impression ?? report?.impression ?? "")}</textarea>
                  </label>
                  ${canWriteReport ? `
                    <div class="radsysx-row">
                      <button class="radsysx-primary-button" data-action="save-draft" type="button">Save draft</button>
                      <button class="radsysx-ghost-button" data-action="finalize-report" type="button">Finalize</button>
                    </div>
                    <div data-unsaved ${draft ? "" : "hidden"}>
                      <div class="radsysx-caption" role="status">Unsaved local edits</div>
                      <button class="radsysx-ghost-button" data-action="discard-draft" type="button">Discard local edits</button>
                    </div>
                    ${["final", "amended"].includes(report?.status)
                      ? '<div class="radsysx-caption">Saving creates a new report. The finalized version stays unchanged.</div>'
                      : ""}
                  ` : '<div class="radsysx-caption">Read-only report</div>'}
                  <div class="radsysx-caption">
                    Latest status: ${escapeHtml(report?.status ?? "No report yet")}
                  </div>
                </section>
              `
              : ""
          }

          ${
            canQueue || canUpload
              ? `
                <section class="radsysx-section">
                  <div class="radsysx-section-title">Assistive Actions</div>
                  ${
                    canQueue
                      ? `
                        <div class="radsysx-row radsysx-row-stack">
                          <button class="radsysx-ghost-button" data-action="queue-ai" type="button">
                            Queue shadow triage
                          </button>
                        </div>
                        <div class="radsysx-list">
                          ${renderItems(
                            workspace?.aiJobs?.map((item) => ({
                              title: `${item.kind} · ${item.workflowMode}`,
                              body: `${item.jobId} · ${item.status}`,
                            })),
                            "No governed AI jobs queued.",
                          )}
                        </div>
                      `
                      : ""
                  }
                  ${
                    canUpload
                      ? `
                        <div class="radsysx-upload-block">
                          <label class="radsysx-upload-label">
                            <span>Upload DICOM SR</span>
                            <input id="radsysx-upload-sr" type="file" accept=".dcm,application/dicom" />
                          </label>
                          <button class="radsysx-ghost-button" data-action="upload-sr" type="button">STOW SR</button>
                        </div>
                        <div class="radsysx-upload-block">
                          <label class="radsysx-upload-label">
                            <span>Upload DICOM SEG</span>
                            <input id="radsysx-upload-seg" type="file" accept=".dcm,application/dicom" />
                          </label>
                          <button class="radsysx-ghost-button" data-action="upload-seg" type="button">STOW SEG</button>
                        </div>
                        <div class="radsysx-list">
                          ${renderItems(
                            workspace?.derivedResults?.map((item) => ({
                              title: `${item.objectType} · ${item.storageClass}`,
                              body: item.payloadRef ?? item.id,
                            })),
                            "No derived DICOM objects persisted.",
                          )}
                        </div>
                      `
                      : ""
                  }
                </section>
              `
              : ""
          }

          ${
            flags.auditPanel && scopes.includes("audit.read")
              ? `
                <section class="radsysx-section">
                  <div class="radsysx-section-title">Audit</div>
                  <div class="radsysx-list">
                    ${renderItems(
                      auditItems.map((item) => ({
                        title: item.action,
                        body: `${item.actorUserId} · ${formatDate(item.occurredAt)}`,
                      })),
                      "No audit events recorded yet.",
                    )}
                  </div>
                </section>
              `
              : ""
          }
        </div>
      `;

      this.bindActions();
    }
  }

  if (!customElements.get("radsysx-workspace-panel")) {
    customElements.define("radsysx-workspace-panel", RadSysXWorkspacePanel);
  }

  installAiPanelTabLabeler();

  window.__RADSYSX_OHIF_EXTENSION__ = {
    id: EXTENSION_ID,
    preRegistration(context) {
      // Typed live runtime consumes this bounded host bridge, not arbitrary commands from a model.
      window.__RADSYSX_OHIF_MANAGERS__ = context;
      window.dispatchEvent(new Event("radsysx-ohif-ready"));
    },
    onModeExit() {
      window.dispatchEvent(new Event("radsysx-ohif-exit"));
    },
    getDataSourcesModule() {
      return [
        {
          name: "dicomweb",
          type: "webApi",
          createDataSource(configuration, servicesManager, extensionManager) {
            const defaultModule = extensionManager?.getModuleEntry?.(DEFAULT_DICOMWEB_NAMESPACE);

            if (!defaultModule?.createDataSource) {
              throw new Error("The default OHIF dicomweb data source is unavailable.");
            }

            const runtimeConfiguration = {
              ...(configuration ?? {}),
            };
            const dataSource = defaultModule.createDataSource(
              runtimeConfiguration,
              servicesManager,
              extensionManager,
            );
            const originalInitialize = dataSource.initialize?.bind(dataSource);
            const originalGetStudyInstanceUIDs = dataSource.getStudyInstanceUIDs?.bind(dataSource);
            const originalRetrieveSeriesMetadata =
              dataSource.retrieve?.series?.metadata?.bind(dataSource.retrieve.series);

            if (originalInitialize) {
              dataSource.initialize = async function initialize(initArgs) {
                await window.__RADSYSX_BOOTSTRAP_PROMISE__;
                applyViewerRuntimeToDicomwebConfiguration(runtimeConfiguration);
                return originalInitialize(initArgs);
              };
            }

            if (originalGetStudyInstanceUIDs) {
              dataSource.getStudyInstanceUIDs = function getStudyInstanceUIDs(initArgs) {
                const studyInstanceUIDs = originalGetStudyInstanceUIDs(initArgs);
                const launchStudyUid = getLaunchContext()?.studyInstanceUID;
                return studyInstanceUIDs?.filter(Boolean).length
                  ? studyInstanceUIDs
                  : launchStudyUid
                    ? [launchStudyUid]
                    : studyInstanceUIDs;
              };
            }

            if (dataSource.retrieve?.series && originalRetrieveSeriesMetadata) {
              dataSource.retrieve.series.metadata = function metadata(args) {
                return originalRetrieveSeriesMetadata(injectLaunchSeriesFilters(args));
              };
            }

            return dataSource;
          },
        },
      ];
    },
    getPanelModule() {
      return [
        {
          name: "workspace",
          iconName: "tab-studies",
          iconLabel: "Workspace",
          label: "RadSysX Workspace",
          component: () => React.createElement("radsysx-workspace-panel"),
        },
        {
          name: "aiChat",
          iconName: "AI",
          iconLabel: "AI",
          label: "RadSysX AI",
          component: () => React.createElement("radsysx-ai-chat-panel"),
        },
      ];
    },
  };

  function renderAiMessage(message) {
    const role = message.role === "user" ? "You" : "RadSysX AI";
    return `
      <article class="radsysx-ai-message" data-role="${escapeHtml(message.role)}">
        <div class="radsysx-ai-message-role">${escapeHtml(role)}</div>
        <div class="radsysx-ai-message-body">${escapeHtml(message.text)}</div>
        ${renderAttachmentChips(message.attachments)}
      </article>
    `;
  }

  function renderAttachmentChips(attachments) {
    if (!attachments || attachments.length === 0) {
      return "";
    }

    return `
      <div class="radsysx-ai-message-attachments">
        ${attachments
          .map(
            (item) => `
              <span class="radsysx-ai-chip">
                @${escapeHtml(item.label)}
              </span>
            `,
          )
          .join("")}
      </div>
    `;
  }

  function renderComposerAttachment(item) {
    return `
      <span class="radsysx-ai-chip radsysx-ai-chip-removable">
        @${escapeHtml(item.label)}
        <button
          data-remove-attachment="${escapeHtml(item.id)}"
          type="button"
          title="Remove"
          aria-label="Remove ${escapeHtml(item.label)} attachment"
        >${renderCloseIcon()}</button>
      </span>
    `;
  }

  function renderAttachmentOption(option) {
    return `
      <button
        class="radsysx-ai-mention-option"
        data-attachment-kind="${escapeHtml(option.kind)}"
        type="button"
      >
        <span>@${escapeHtml(option.label)}</span>
        <small>${escapeHtml(option.body)}</small>
      </button>
    `;
  }

  function renderMicIcon() {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
        <path d="M19 11a7 7 0 0 1-14 0" />
        <path d="M12 18v3" />
        <path d="M8 21h8" />
      </svg>
    `;
  }

  function renderSendIcon() {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="m5 12 14-7-5 14-2-5-7-2Z" />
        <path d="m12 14 7-9" />
      </svg>
    `;
  }

  function renderCloseIcon() {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M18 6 6 18" />
        <path d="m6 6 12 12" />
      </svg>
    `;
  }

  function installAiPanelTabLabeler() {
    const apply = () => {
      document.querySelectorAll("button").forEach((button) => {
        if (button.textContent?.trim() !== "Missing icon") {
          return;
        }
        button.classList.add("radsysx-ai-panel-tab");
        button.setAttribute("aria-label", "RadSysX AI");
        button.setAttribute("title", "RadSysX AI");
      });
    };

    const observe = () => {
      if (!document.body) {
        window.setTimeout(observe, 50);
        return;
      }
      apply();
      const observer = new MutationObserver(apply);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });
    };

    observe();
  }

  async function requestJson(path, init) {
    const response = await fetch(path, {
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      ...init,
    });

    if (!response.ok) {
      if (response.status === 409 && path === "/api/reports/draft") {
        throw new WorkspaceError("This report changed or was finalized. Your local edits are preserved. Refresh to verify.");
      }
      throw new WorkspaceError(`Workspace request failed (HTTP ${response.status}).`);
    }

    return response.json();
  }

  function renderItems(items, empty) {
    if (!items || items.length === 0) {
      return `<div class="radsysx-empty">${escapeHtml(empty)}</div>`;
    }
    return items
      .map(
        (item) => `
          <div class="radsysx-item">
            <div class="radsysx-item-title">${escapeHtml(item.title)}</div>
            <div class="radsysx-item-body">${escapeHtml(item.body)}</div>
          </div>
        `,
      )
      .join("");
  }

  function formatDate(value) {
    if (!value) {
      return "";
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return value;
    }
    return parsed.toLocaleString();
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function injectLaunchSeriesFilters(args) {
    const launchContext = getLaunchContext();
    const seriesInstanceUIDs = launchContext?.seriesInstanceUIDs ?? [];
    if (seriesInstanceUIDs.length === 0) {
      return args;
    }

    const filters = {
      ...(args?.filters ?? {}),
    };
    const hasSeriesFilter =
      filters.SeriesInstanceUID ||
      filters.SeriesInstanceUIDs ||
      filters.seriesInstanceUID ||
      filters.seriesInstanceUIDs;

    if (hasSeriesFilter) {
      return args;
    }

    return {
      ...(args ?? {}),
      filters: {
        ...filters,
        seriesInstanceUID: seriesInstanceUIDs,
      },
    };
  }

  function applyViewerRuntimeToDicomwebConfiguration(configuration) {
    const viewerRuntime = getViewerRuntime();
    if (!viewerRuntime || !configuration) {
      return configuration;
    }

    configuration.qidoRoot = normalizeSameOriginUrl(viewerRuntime.qidoRoot) || configuration.qidoRoot;
    configuration.wadoRoot = normalizeSameOriginUrl(viewerRuntime.wadoRoot) || configuration.wadoRoot;
    configuration.wadoUriRoot =
      normalizeSameOriginUrl(viewerRuntime.wadoUriRoot) ||
      normalizeSameOriginUrl(viewerRuntime.wadoRoot) ||
      configuration.wadoUriRoot ||
      configuration.wadoRoot;
    if (viewerRuntime.featureFlags?.directStow && viewerRuntime.stowRoot) {
      configuration.stowRoot = normalizeSameOriginUrl(viewerRuntime.stowRoot) || configuration.stowRoot;
    } else {
      delete configuration.stowRoot;
    }
    return configuration;
  }

  function getViewerRuntime() {
    return window.__RADSYSX_VIEWER_RUNTIME__ ?? window.__RADSYSX_LAUNCH__?.viewerRuntime ?? null;
  }

  function getLaunchContext() {
    return window.__RADSYSX_LAUNCH__?.context ?? null;
  }

  function normalizeSameOriginUrl(value) {
    const normalize = window.__RADSYSX_NORMALIZE_SAME_ORIGIN_URL__;
    return typeof normalize === "function" ? normalize(value) : value;
  }
})();
