import { ExplorationController } from './exploration.js';
import { EvidenceController } from './evidence.js';
import { SubscriptionController } from './subscription.js';
import type { EvidenceReviewAvailability } from './protocol.js';
import type { ViewImage } from './protocol.js';
import { LiveAudio } from './audio.js';
import { OHIFAdapter } from './ohif.js';
import { ImageInputRejected, EventGate, TranscriptStore, object, parseEvent, request, safeUrl, toolFromWire, type AIResearchSettings, type AIResearchModels, type ResearchProviderId, type AICredentialStatusResponse, type Attestation, type ProviderId, type ProviderProfile, type AudioChunk, type CaptureRequest, type Citation, type DesktopCapture, type Json, type ServerEvent, type Session, type SavedConversation, type Tool } from './protocol.js';

export class LiveController {
  readonly exploration: ExplorationController;
  shareKind: 'off' | 'current_image' | 'entire_view' | 'series' = 'off';
  allowViewerTools = false;
  shareBusy = false;
  sidebarView: 'chat' | 'research' | 'review' = 'chat';
  readonly evidence = new EvidenceController(() => this.emit());
  readonly subscription = new SubscriptionController(() => this.emit(), async () => {
    this.evidence.dispose(); this.requireAttestation();
    await this.end(); this.session = undefined; this.activeProvider = undefined;
  }, async () => { await this.loadResearchSettings(); });
  evidenceAvailability?: EvidenceReviewAvailability;
  get evidenceSessionId(): string | undefined { return this.historical ? this.viewedHistoryId : this.session?.sessionId; }
  status = 'loading';
  message = 'Checking assistant configuration…';
  availability = 'unavailable';
  model = 'gemini-3.8-live-extended-thinking';
  providerId: ProviderId = 'gemini';
  providers: ProviderProfile[] = [];
  activeProvider?: Readonly<ProviderProfile>;
  credentials?: AICredentialStatusResponse;
  credentialsOpen = false;
  credentialsLoading = false;
  credentialsBusy = false;
  credentialInputEpoch = 0;
  credentialMessage = '';
  researchSettings?: AIResearchSettings;
  researchProviderId: ResearchProviderId = 'gemini';
  researchModelId = '';
  researchModels: string[] = [];
  researchLoading = false;
  researchMessage = '';
  private researchEpoch = 0;
  private providerChange = 0;
  private initializing = false;
  private nextAudioChunk?: AudioChunk;
  session?: Session;
  contextVersion = 0;
  targetId = '';
  attestation?: Attestation;
  attestationEpoch = 0;
  interaction = 'IDLE';
  draft = '';
  selected = new Set<string>();
  transcript = new TranscriptStore();
  tools = new Map<string, Tool>();
  citations: Citation[] = [];
  suggestionsHtml = '';
  history: Session[] = [];
  sharing = false;
  sharingConfirmed = false;
  imageReceived = false;
  historyOpen = false;
  historical = false;
  audio = new LiveAudio();
  private socket?: WebSocket;
  private recoverySessionId?: string;
  private viewedHistoryId?: string;
  private gate?: EventGate;
  private listeners = new Set<() => void>();
  private generation = 0;
  private captureTimer?: ReturnType<typeof setTimeout>;
  private contextTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private transcriptTimers = new Set<ReturnType<typeof setTimeout>>();
  private leaseId?: string;
  private captureEpoch = 0;
  private suppressOutput = false;
  private reconnectAttempts = 0;
  private actionQueue: Promise<void> = Promise.resolve();
  private executed = new Set<string>();
  private syncedState = '';
  private stateSync: Promise<void> = Promise.resolve();
  private closed = false;
  textBusy = false;
  viewCaptureBusy = false;
  viewAttachment?: { image: ViewImage; signature: string; scope: string; revision: number };
  private viewRevision = 0;
  private viewEpoch = 0;
  private textPollTimer?: ReturnType<typeof setTimeout>;
  private pendingText?: { sessionId: string; idempotencyKey: string; action: 'chat' | 'research'; text: string; contextVersion: number; image?: ViewImage; explorationId?: string };
  private authTimer: ReturnType<typeof setInterval>;

  constructor(readonly adapter: OHIFAdapter, private browser: Window = window) {
    this.exploration = new ExplorationController(adapter, browser, () => this.emit());
    this.audio.onInput = data => {
      if (this.ready && this.socket!.bufferedAmount < 128000) this.socket!.send(data);
      else if (this.audio.listening && this.socket && this.socket.bufferedAmount >= 128000) {
        this.audio.stopInput(); this.message = 'Microphone paused: connection is falling behind.'; this.emit();
      }
    };
    this.audio.onInputEnded = () => { this.send({ kind: 'audio_end' }); this.updateMediaMessage(); this.emit(); };
    this.audio.onPlaybackStopped = stops => {
      if (this.activeProvider?.id === 'openai') stops.forEach(stop => this.send({ kind: 'playback_stop', ...stop }));
      this.nextAudioChunk = undefined;
    };
    this.audio.onOverflow = () => {
      this.suppressOutput = true; this.clearPendingTranscripts(); this.transcript.interrupt();
      this.message = 'Playback stopped because the audio buffer reached its limit. Ask for a shorter reply.'; this.emit();
    };
    adapter.onChange = () => {
      this.viewRevision++;
      clearTimeout(this.contextTimer);
      if (this.exploration.active) { this.exploration.contextChanged(); return; }
      if (this.targetId && adapter.context().targetId !== this.targetId) { void this.refreshContext(); return; }
      this.contextTimer = setTimeout(() => void this.refreshContext(), 200);
    };
    browser.addEventListener('pagehide', () => this.dispose());
    browser.addEventListener('beforeunload', () => this.dispose());
    // Cookie expiration/logout must stop an otherwise healthy long-running socket.
    this.authTimer = setInterval(async () => {
      if (!this.session || this.closed) return;
      try {
        const auth = await request<{ authenticated: boolean }>('/api/auth/session');
        if (!auth.authenticated) { this.evidence.dispose(); await this.end(); this.status = 'unavailable'; this.message = 'Sign in to reconnect.'; this.emit(); }
      } catch { /* The WebSocket owns transient connection recovery. */ }
    }, 15000);
    void this.initialize();
  }
  get ready(): boolean { return this.status === 'ready' && this.socket?.readyState === WebSocket.OPEN; }
  get backendStatus(): string { return this.ready ? 'ready' : this.status; }
  get backendSessionId(): string | null { return this.session?.sessionId ?? null; }
  get captureScope(): string {
    const state = this.adapter.context().state;
    const count = Number(state?.imageCount), index = Number(state?.index);
    if (!Number.isSafeInteger(count) || count < 1) return 'Open an image to share its active viewport.';
    const modality = typeof state.modality === 'string' && /^[A-Z]{1,8}$/.test(state.modality) ? `${state.modality} · ` : '';
    const position = Number.isSafeInteger(index) && index >= 0 && index < count ? index + 1 : 1;
    return `Active image only · ${modality}Image ${position} of ${count}`;
  }
  private updateMediaMessage(): void {
    if (!this.ready) return;
    const image = !this.sharing ? 'image sharing off' : !this.sharingConfirmed ? 'starting image sharing' : this.imageReceived ? 'image sharing on · image sent' : 'image sharing on · waiting for first image';
    this.message = `Connected · microphone ${this.audio.listening ? 'on' : 'off'} · ${image}`;
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); listener(); return () => this.listeners.delete(listener); }
  emit(): void { this.listeners.forEach(listener => listener()); }
  private base(id = this.session?.sessionId): string {
    if (!id) throw new Error('Start a session first.');
    return `/api/ai/sidebar/sessions/${encodeURIComponent(id)}`;
  }
  private captureBridge(): DesktopCapture | undefined { return (this.browser as any).radsysxDesktop; }
  async initialize(): Promise<void> {
    if (this.initializing) return;
    this.initializing = true; this.status = 'loading'; this.message = 'Checking assistant configuration…'; this.emit();
    try {
      const capabilities = await request<Json>('/api/ai/sidebar/capabilities');
      this.evidenceAvailability = capabilities.evidenceReview as EvidenceReviewAvailability | undefined;
      this.providers = (Array.isArray(capabilities.providers) ? capabilities.providers : []).flatMap(value => {
        const profile = object(value);
        if (!['gemini', 'openai'].includes(String(profile.id)) || ![16000, 24000].includes(Number(profile.inputSampleRate)) || profile.outputSampleRate !== 24000 || typeof profile.modelId !== 'string') return [];
        return [{ id: profile.id as ProviderId, label: String(profile.label), modelId: profile.modelId, availability: ['configured', 'disabled'].includes(String(profile.availability)) ? profile.availability as 'configured' | 'disabled' : 'unavailable', reason: String(profile.reason ?? ''), inputSampleRate: profile.inputSampleRate as 16000 | 24000, outputSampleRate: 24000, screen: profile.screen === true, tools: profile.tools === true }];
      });
      // Legacy Gemini-only fixtures remain compatible; never fabricate an OpenAI profile.
      if (!this.providers.length) this.providers = [{ id: 'gemini', label: 'Gemini', modelId: String(capabilities.modelId ?? this.model), availability: capabilities.availability === 'configured' ? 'configured' : 'unavailable', reason: String(capabilities.reason ?? 'Configure the backend Gemini key to enable live conversation.'), inputSampleRate: 16000, outputSampleRate: 24000, screen: true, tools: true }];
      if (!this.providers.some(profile => profile.id === this.providerId)) this.providerId = capabilities.defaultProviderId === 'openai' ? 'openai' : 'gemini';
      this.applyProviderSelection();
      // Text configuration is independent of voice availability and does not load a model catalog.
      try {
        if (capabilities.availability !== 'disabled' && !this.researchSettings && !this.credentialsBusy) {
          const settings = await request<AIResearchSettings>('/api/ai/sidebar/research-settings');
          if (Array.isArray(settings.providers)) this.researchSettings = settings;
        }
      } catch { /* Sending reports authoritative configuration errors; voice can still work. */ }
    } catch (error) { this.fail(error); }
    finally { this.initializing = false; }
    this.targetId = this.adapter.context().targetId;
    this.emit();
  }
  get provider(): ProviderProfile | undefined { return this.providers.find(profile => profile.id === this.providerId); }
  private applyProviderSelection(): void {
    const profile = this.provider;
    this.availability = profile?.availability ?? 'unavailable'; this.model = profile?.modelId ?? '';
    this.status = this.availability === 'configured' ? 'disconnected' : 'unavailable';
    this.message = this.availability === 'configured' ? 'Confirm the displayed data to begin.' : profile?.reason ?? 'This provider is unavailable.';
  }
  async selectProvider(id: ProviderId): Promise<void> {
    if (this.credentialsBusy || id === this.providerId || !this.providers.some(profile => profile.id === id)) return;
    const change = ++this.providerChange;
    await this.end();
    if (change !== this.providerChange) return;
    this.session = undefined; this.activeProvider = undefined; this.nextAudioChunk = undefined;
    this.providerId = id; this.requireAttestation(); this.selected.clear();
    this.transcript = new TranscriptStore(); this.tools.clear(); this.citations = []; this.suggestionsHtml = '';
    this.historical = false; this.viewedHistoryId = undefined; this.historyOpen = false;
    this.applyProviderSelection(); this.emit();
  }
  private sessionProfile(session: Session): Readonly<ProviderProfile> {
    const profile = this.provider;
    if (!profile || (session.providerId ?? 'gemini') !== profile.id || (session.modelId ?? (profile.id === 'gemini' ? profile.modelId : '')) !== profile.modelId) throw new Error('The session provider changed. Start a new conversation.');
    const inputSampleRate = session.inputSampleRate ?? (profile.id === 'gemini' ? 16000 : undefined);
    const outputSampleRate = session.outputSampleRate ?? (profile.id === 'gemini' ? 24000 : undefined);
    if (inputSampleRate !== profile.inputSampleRate || outputSampleRate !== 24000) throw new Error('Unsupported session audio format.');
    return Object.freeze({ ...profile, inputSampleRate, outputSampleRate });
  }
  async connect(attestation?: Attestation): Promise<void> {
    if (this.credentialsBusy || ['connecting', 'ready', 'reconnecting'].includes(this.status)) return;
    if (!attestation) { this.message = 'Confirm that the displayed image is synthetic or deidentified.'; this.emit(); return; }
    if (this.session?.mode === 'text' && !this.closed) await this.end();
    if (this.availability !== 'configured') { await this.initialize(); if (this.availability !== 'configured') return; }
    this.closed = false; this.interaction = 'IDLE'; this.status = 'connecting'; this.message = `Connecting ${this.provider?.label ?? 'AI'}…`; this.emit();
    const generation = ++this.generation;
    clearTimeout(this.reconnectTimer); this.socket?.close();
    try {
      await this.audio.prepare();
      const context = this.adapter.context();
      this.targetId = context.targetId; this.attestation = attestation;
      let session: Session | undefined, recovered: SavedConversation | undefined;
      if (this.recoverySessionId) {
        try {
          const saved = await request<SavedConversation>(this.base(this.recoverySessionId));
          const previous = saved.session;
          if (previous?.sessionId === this.recoverySessionId && previous.status !== 'closed' &&
              (previous.providerId ?? 'gemini') === this.providerId && (previous.modelId ?? (this.providerId === 'gemini' ? this.model : '')) === this.model &&
              previous.viewerContext?.targetId === context.targetId && previous.expiresAt && Date.parse(previous.expiresAt) > Date.now()) {
            session = await request<Session>(this.base(previous.sessionId) + '/context', {
              contextVersion: previous.contextVersion, viewerContext: context, attestation, providerId: this.providerId,
            });
            recovered = saved;
          }
        } catch { /* Missing, expired or no-longer-owned history requires a fresh authenticated allocation. */ }
      }
      session ??= await request<Session>('/api/ai/sidebar/sessions', { viewerContext: context, attestation, providerId: this.providerId });
      if (generation !== this.generation) { void request(this.base(session.sessionId) + '/close', {}); return; }
      const profile = this.sessionProfile(session);
      this.activeProvider = profile; this.audio.configure(profile.inputSampleRate, profile.outputSampleRate);
      this.nextAudioChunk = undefined;
      this.session = session; this.recoverySessionId = session.sessionId; this.contextVersion = session.contextVersion;
      this.syncedState = JSON.stringify(context.state);
      this.gate = new EventGate(session.sessionId, session.contextVersion);
      this.executed.clear(); this.tools.clear(); this.reconnectAttempts = 0;
      this.transcript = new TranscriptStore(); this.citations = []; this.suggestionsHtml = ''; this.historical = false; this.viewedHistoryId = undefined;
      if (recovered) {
        this.restoreConversation(recovered);
        for (const tool of recovered.tools ?? []) this.executed.add(String(tool.toolCallId));
        this.gate.sequence = Math.max(-1, ...recovered.events.map(event => Number.isSafeInteger(event.sequence) ? Number(event.sequence) : -1));
      }
      if (session.status === 'unavailable') throw new Error(session.message ?? 'Gemini is unavailable.');
      this.openSocket(generation);
    } catch (error) { this.fail(error); }
  }
  private openSocket(generation: number): void {
    if (!this.session || this.closed || generation !== this.generation) return;
    const url = new URL(this.session.liveUrl ?? this.base() + '/live', this.browser.location.origin);
    // The backend cannot redirect browser credentials/media to another origin.
    const httpProtocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
    if (`${httpProtocol}//${url.host}` !== this.browser.location.origin || !url.pathname.startsWith('/api/ai/sidebar/sessions/')) { this.fail(new Error('Invalid assistant transport URL.')); return; }
    url.protocol = this.browser.location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.nextAudioChunk = undefined;
    const socket = new WebSocket(url); socket.binaryType = 'arraybuffer'; this.socket = socket;
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket || generation !== this.generation) return;
      if (data instanceof ArrayBuffer) {
        const metadata = this.nextAudioChunk; this.nextAudioChunk = undefined;
        if (this.ready && !this.suppressOutput && (this.activeProvider?.id !== 'openai' || metadata)) this.audio.play(data, metadata);
        return;
      }
      const event = typeof data === 'string' ? parseEvent(data) : null;
      if (event && this.gate?.accepts(event)) this.handle(event);
    };
    socket.onclose = () => {
      if (socket !== this.socket || generation !== this.generation || this.closed) return;
      this.credentialInputEpoch += 1; this.audio.close(); this.clearPendingTranscripts(); void this.stopSharing();
      this.interaction = 'IDLE';
      if (++this.reconnectAttempts <= 3) {
        this.status = 'reconnecting'; this.message = 'Connection interrupted. Reconnecting; microphone and sharing are paused.';
        this.reconnectTimer = setTimeout(() => this.openSocket(generation), Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 8000));
      } else { this.requireAttestation(); this.status = 'disconnected'; this.message = 'Connection lost. Confirm the displayed data to recover this conversation.'; }
      this.emit();
    };
    socket.onerror = () => { this.message = 'Unable to reach the live assistant.'; this.emit(); };
  }
  private handle(event: ServerEvent): void {
    switch (event.kind) {
      case 'screen_status':
        this.sharingConfirmed = this.sharing && event.active === true;
        this.imageReceived = this.sharingConfirmed && event.frameReceived === true;
        if (event.active === false && this.sharing) void this.stopSharing(false);
        this.updateMediaMessage();
        break;
      case 'audio_chunk':
        this.nextAudioChunk = this.activeProvider?.id === 'openai' && typeof event.itemId === 'string' && Number.isSafeInteger(event.contentIndex) && Number(event.contentIndex) >= 0 ? { itemId: event.itemId, contentIndex: Number(event.contentIndex) } : undefined;
        break;
      case 'session':
        this.status = String(event.status);
        this.message = String(event.message ?? (event.status === 'ready' ? 'Connected · microphone and image sharing are off' : `Connecting ${this.activeProvider?.label ?? 'AI'}…`));
        if (event.status === 'ready') { this.reconnectAttempts = 0; this.suppressOutput = false; this.updateMediaMessage(); }
        if (['connecting', 'reconnecting'].includes(String(event.status))) {
          this.credentialInputEpoch += 1; this.audio.close(); this.clearPendingTranscripts(); this.transcript.interrupt(); void this.stopSharing();
          this.interaction = 'IDLE';
          this.message = `Reconnecting ${this.activeProvider?.label ?? 'AI'}; microphone and image sharing are paused.`;
        }
        if (['closed', 'unavailable', 'failed'].includes(String(event.status))) { this.requireAttestation(); this.closed = true; this.interaction = 'IDLE'; this.audio.close(); void this.stopSharing(); this.socket?.close(); }
        break;
      case 'interaction': this.interaction = String(event.status); if (event.status === 'IDLE') this.suppressOutput = false; break;
      case 'interrupted': this.stopSpeaking(false); break;
      case 'transcript': {
        const append = () => { this.transcript.append(String(event.role), String(event.text ?? ''), String(event.turnId ?? event.sequence), event.finished === true); this.emit(); };
        if (event.role === 'assistant' || event.role === 'model') {
          if (this.suppressOutput) break;
          const timer = setTimeout(() => { this.transcriptTimers.delete(timer); append(); }, this.audio.queuedMilliseconds);
          this.transcriptTimers.add(timer);
        } else append();
        break;
      }
      case 'tool': {
        const id = String(event.toolCallId);
        this.tools.set(id, { ...toolFromWire(event), progress: this.tools.get(id)?.progress });
        break;
      }
      case 'research_progress': {
        const tool = this.tools.get(String(event.toolCallId));
        if (tool?.name === 'research_run' && tool.status === 'running') tool.progress = String(event.stage);
        break;
      }
      case 'viewer_action': {
        if (!this.activeProvider?.tools) break;
        const version = this.contextVersion, generation = this.generation, target = this.targetId;
        this.actionQueue = this.actionQueue.then(async () => {
          const id = String(event.toolCallId);
          if (this.executed.has(id)) return;
          this.executed.add(id);
          if (['cancelled', 'denied', 'failed', 'interrupted'].includes(this.tools.get(id)?.status ?? '')) return;
          if (!this.ready || generation !== this.generation || version !== this.contextVersion || target !== this.adapter.context().targetId) return;
          try {
            const result = await this.adapter.execute(String(event.name), object(event.args));
            if (target === this.adapter.context().targetId) await this.syncState();
            if (generation === this.generation && version === this.contextVersion) this.send({ kind: 'action_result', toolCallId: id, status: 'completed', result });
          } catch (error) { this.send({ kind: 'action_result', toolCallId: id, status: 'failed', result: { message: 'Viewer action could not be verified. Review the selected viewport.' } }); }
        });
        break;
      }
      case 'citations':
        this.citations = (Array.isArray(event.sources) ? event.sources : []).flatMap(item => {
          const source = object(item); const url = safeUrl(source.url ?? source.uri);
          return url ? [{ title: String(source.title ?? new URL(url).hostname), url }] : [];
        });
        this.suggestionsHtml = typeof event.suggestionsHtml === 'string' ? event.suggestionsHtml : '';
        break;
      case 'error': this.message = String(event.message ?? 'The assistant encountered an error.'); break;
    }
    this.emit();
  }
  send(event: Json): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ ...event, contextVersion: this.contextVersion }));
  }
  async sendText(attestation?: Attestation): Promise<void> {
    const draft = this.draft.trim();
    if (!draft && !this.selected.size) return;
    if (!this.ready) { await this.sendTyped('chat', attestation); return; }
    const context = this.adapter.context();
    if (context.targetId !== this.targetId) { await this.refreshContext(); return; }
    try { await this.syncState(); } catch (error) { this.failMessage(error); this.emit(); return; }
    if (!this.ready || this.adapter.context().targetId !== this.targetId) return;
    const attachments = this.adapter.attachments().filter(item => this.selected.has(item.id));
    const suffix = attachments.length ? '\nSelected viewer context: ' + JSON.stringify(attachments.map(item => item.summary)) : '';
    this.suppressOutput = false; this.send({ kind: 'text', text: draft + suffix }); this.draft = ''; this.selected.clear(); this.emit();
  }
  async research(attestation?: Attestation): Promise<void> { await this.sendTyped('research', attestation); }
  get canAttachView(): boolean { return this.researchSettings?.providerId === 'codex' && !this.ready && !['connecting', 'reconnecting'].includes(this.status); }
  get canShareStudy(): boolean { return this.canAttachView && (this.browser as any).radsysxDesktop?.studyCaptureVersion === 1; }
  get unconfirmedSend(): boolean { return Boolean(this.pendingText) && !this.textBusy; }
  async retryPendingText(): Promise<void> {
    if(this.pendingText)await this.sendTyped(this.pendingText.action,this.attestation,{text:this.pendingText.text,continuing:true});
  }
  async selectImageScope(kind: typeof this.shareKind, allowViewerTools = this.allowViewerTools): Promise<void> {
    if(this.textBusy || this.shareBusy || this.pendingText){this.emit();return;}
    this.shareBusy=true;this.shareKind=kind;this.allowViewerTools=allowViewerTools;this.emit();
    try {
      await this.exploration.stop();this.exploration.snapshot=undefined;this.clearView();this.message='';
    } finally {this.shareBusy=false;this.emit();}
  }
  async continueStudy(confirmation?: Attestation): Promise<void> {
    const previous=this.exploration.snapshot;
    if(!previous?.canContinue || previous.grant.scope.kind!=='series' || this.textBusy || this.shareBusy)return;
    const prior=[...this.tools.values()].find(tool=>tool.args.explorationId===previous.grant.taskId);
    if(!prior){this.message='Open the original conversation to continue this review.';this.emit();return;}
    const scope=previous.grant.scope;
    this.shareKind=scope.kind;this.allowViewerTools=scope.allowViewerTools;
    await this.sendTyped(prior.name==='research_run'?'research':'chat',confirmation,{text:String(prior.args.query),continuing:true});
  }
  async prepareStudy(confirmation?: Attestation, continuing = false, sending = false): Promise<void> {
    const attestation=confirmation??this.attestation;
    if (!this.canShareStudy || (this.textBusy && !sending) || this.shareBusy || this.shareKind === 'off') return;
    if (!attestation) { this.message='Confirm synthetic or deidentified data before sharing.';this.emit();return; }
    if(this.shareKind==='current_image' && !continuing){await this.exploration.stop();await this.attachCurrentView(attestation,sending);return;}
    this.shareBusy=true;this.emit();
    try {
      if(!await this.ensureTextSession(attestation,this.generation))return;
      await this.exploration.stop(); await this.syncState(); this.clearView();
      const state=this.adapter.context().state, study=this.adapter.studyBinding();
      const panes=state.viewports as {seriesIds?:string[]}[];
      const selection={kind:this.shareKind as 'series'|'entire_view',studyId:study.studyId,
        seriesIds:this.shareKind==='series'?[String(state.seriesId)]:[...new Set(panes.flatMap(p=>p.seriesIds??[]))],allowViewerTools:this.allowViewerTools};
      if(continuing)await this.exploration.continueReview(this.session!.sessionId,this.contextVersion);
      else await this.exploration.prepare(this.session!.sessionId,this.contextVersion,selection);
      await this.exploration.waitUntilPrepared();
      this.message='Images ready to send.';
    } catch(error){if(sending)throw error;this.failMessage(error);}finally{this.shareBusy=false;this.emit();}
  }
  private clearView(): void { this.viewEpoch++; this.viewAttachment = undefined; this.viewCaptureBusy = false; }
  removeView(): void {
    if (this.pendingText) { this.message = 'This send is unconfirmed. Retry it or end the conversation before changing its attachment.'; this.emit(); return; }
    const hadImage = Boolean(this.viewAttachment);
    this.clearView(); if (hadImage) this.message = 'Image removed. Your next request will send text and neutral context only.'; this.emit();
  }
  private async ensureTextSession(attestation: Attestation, generation: number): Promise<boolean> {
    if (this.ready || (this.session && !this.closed && !this.historical)) return true;
    const context = this.adapter.context();
    const session = await request<Session>('/api/ai/sidebar/text-sessions', { viewerContext: context, attestation });
    if (generation !== this.generation || context.targetId !== this.adapter.context().targetId) {
      void request(this.base(session.sessionId) + '/close', {}); return false;
    }
    this.session = session; this.contextVersion = session.contextVersion; this.targetId = context.targetId;
    this.attestation = attestation; this.closed = false; this.status = 'text_ready'; this.recoverySessionId = undefined;
    this.syncedState = JSON.stringify(context.state); this.transcript = new TranscriptStore(); this.tools.clear(); this.citations = [];
    this.historical = false; this.viewedHistoryId = undefined; this.historyOpen = false;
    return true;
  }
  async attachCurrentView(confirmation?: Attestation, sending = false): Promise<void> {
    if ((this.textBusy && !sending) || this.viewCaptureBusy || this.credentialsBusy || this.pendingText) return;
    await this.exploration.stop();
    const attestation = confirmation ?? this.attestation, bridge = this.captureBridge();
    if (!this.canAttachView) { this.message = 'Choose a ChatGPT / Codex model in Settings to attach a view to text or research.'; this.emit(); return; }
    if (!attestation) { this.message = 'Confirm synthetic or deidentified data before attaching a view.'; this.emit(); return; }
    if (!bridge?.startViewerCapture) { this.message = 'Attach current view is available in the RadSysX desktop app.'; this.emit(); return; }
    if (this.historical || (this.session?.mode !== 'text' && !this.closed)) await this.end();
    this.clearView(); this.viewCaptureBusy = true; this.message = 'Capturing the active image for your preview…'; this.emit();
    const generation = this.generation, epoch = this.viewEpoch;
    let leaseId: string | undefined;
    try {
      if (!await this.ensureTextSession(attestation, generation)) return;
      await this.syncState();
      const signature = JSON.stringify(this.adapter.context().state), capture = this.captureRequest();
      const scope = this.captureScope, revision = this.viewRevision;
      const current = () => generation === this.generation && epoch === this.viewEpoch && revision === this.viewRevision && !this.closed && capture.targetId === this.adapter.context().targetId && signature === JSON.stringify(this.adapter.context().state);
      if (!current()) throw new Error();
      leaseId = (await bridge.startViewerCapture(capture)).leaseId;
      if (!current()) throw new Error();
      const frame = await bridge.captureViewerFrame({ ...capture, leaseId });
      if (!current() || frame.contextVersion !== this.contextVersion || frame.targetId !== this.targetId) throw new Error();
      if (frame.mimeType !== 'image/jpeg' || !/^[A-Za-z0-9+/]+=*$/.test(frame.data) || frame.data.length > 700000 || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width < 1 || frame.height < 1 || frame.width > 768 || frame.height > 768) throw new Error();
      this.viewAttachment = { image: { ...frame, mimeType: 'image/jpeg', capturedAt: new Date().toISOString() }, signature, scope, revision };
      this.message = 'View attached locally. Review the preview; Send or Research submits it with your question.';
    } catch { if (epoch === this.viewEpoch) this.message = 'The active view could not be attached. Check the image and data confirmation, then retry.'; }
    finally {
      if (leaseId) try { await bridge.stopViewerCapture({ leaseId }); } catch {}
      if (epoch === this.viewEpoch) { this.viewCaptureBusy = false; this.emit(); }
    }
  }
  private async sendTyped(action: 'chat' | 'research', confirmation?: Attestation, resume?: {text:string;continuing:true}): Promise<void> {
    const text = resume?.text ?? this.draft.trim();
    if (!text || this.textBusy || this.viewCaptureBusy || this.credentialsBusy || this.shareBusy) return;
    if(!this.pendingText && this.exploration.active && !this.exploration.prepared){this.message='Wait for the shared inventory to finish loading.';this.emit();return;}
    if (this.initializing) { this.message = 'Checking assistant settings; your draft is kept.'; this.emit(); return; }
    if (['connecting', 'reconnecting'].includes(this.status)) { this.message = 'End the connecting voice session to use text independently.'; this.emit(); return; }
    const attestation = confirmation ?? this.attestation;
    if (!attestation) { this.message = 'Confirm synthetic or deidentified data above, then send. Voice is optional; your draft is kept.'; this.emit(); return; }
    if (text.length > (action === 'research' ? 1700 : 2000)) { this.message = `Keep this ${action} question under ${action === 'research' ? 1700 : 2000} characters.`; this.emit(); return; }
    if (this.selected.size) { this.message = 'Remove @ context chips before this request. To include visible measurements, use Attach current view.'; this.emit(); return; }
    if (this.pendingText && (this.pendingText.text !== text || this.pendingText.action !== action)) { this.message = 'A previous send is unconfirmed. Restore that question and retry, or end the conversation before sending a different request.'; this.emit(); return; }
    if (this.session && !this.closed && this.currentTextContext().targetId !== this.targetId) { await this.refreshContext(); return; }
    if (this.historical || (this.session?.mode !== 'text' && !this.ready && !this.closed)) await this.end();
    this.textBusy = true; this.message = action === 'research' ? 'Starting literature research…' : 'Sending to the text model…'; this.emit();
    const generation = this.generation;
    try {
      if (!await this.ensureTextSession(attestation, generation)) { if (generation === this.generation) this.textBusy = false; return; }
      await this.syncState();
      if (generation !== this.generation || !this.session || this.closed) return;
      if (!this.pendingText && this.canShareStudy && this.shareKind !== 'off' && (resume || !this.exploration.prepared)) {
        this.message = 'Capturing the images you selected…'; this.emit();
        await this.prepareStudy(attestation, Boolean(resume), true);
        if (generation !== this.generation || this.closed) return;
        if (this.shareKind === 'current_image' ? !this.viewAttachment : !this.exploration.prepared) throw new Error('Images could not be prepared. Your question has not been sent.');
      }
      if (!this.pendingText && this.viewAttachment && (this.viewAttachment.revision !== this.viewRevision || this.viewAttachment.signature !== JSON.stringify(this.adapter.context().state) || this.viewAttachment.image.contextVersion !== this.contextVersion || Date.now() - Date.parse(this.viewAttachment.image.capturedAt) > 300000)) {
        this.clearView(); this.textBusy = false; this.message = 'The view changed or the preview expired. Attach the current view again before sending.'; this.emit(); return;
      }
      const pending = this.pendingText ?? { sessionId: this.session.sessionId, idempotencyKey: crypto.randomUUID(), action, text, contextVersion: this.contextVersion, ...(this.viewAttachment ? { image: this.viewAttachment.image } : {}), ...(this.exploration.prepared ? {explorationId:await this.exploration.start()} : {}) };
      this.pendingText = pending;
      const { sessionId, ...payload } = pending;
      const tool = await request<Json>(this.base(sessionId) + '/text-turns', payload);
      if (generation !== this.generation) return;
      this.pendingText = undefined;
      this.clearView();
      if (!resume && this.draft.trim() === text) this.draft = '';
      this.tools.set(String(tool.toolCallId), toolFromWire(tool));
      this.message = pending.explorationId ? 'Capturing and delivering your selected images…' : pending.image ? 'Image submitted · waiting for the answer…' : action === 'research' ? 'Searching public literature…' : 'Waiting for the answer · text only.';
      if (this.session.mode === 'text') {
        void this.pollText(sessionId, String(tool.toolCallId), generation, Date.now());
      } else this.textBusy = false; // Live socket carries the explicitly requested research receipts.
    } catch (error) {
      if (generation === this.generation) {
        if (error instanceof ImageInputRejected) this.pendingText = undefined;
        this.textBusy = false; this.failMessage(error);
        if (this.pendingText) this.message += ' Send was not confirmed. Retry the same question to check it safely, or end the conversation.';
      }
    }
    this.emit();
  }
  private async pollText(id: string, toolId: string, generation: number, started: number, failures = 0): Promise<void> {
    const current = () => generation === this.generation && !this.closed && !this.historical && this.session?.sessionId === id;
    if (!current()) return;
    try {
      const history = await request<SavedConversation>(this.base(id));
      if (!current()) return;
      this.restoreConversation(history); failures = 0;
      const tool = this.tools.get(toolId);
      if (tool && !['pending', 'running'].includes(tool.status)) {
        if(tool.args.explorationId===this.exploration.snapshot?.grant.taskId)try{await this.exploration.refresh();}catch{}
        if(!current())return;
        this.textBusy = false;
        const receipt = object(tool.result?.explorationReceipt);
        this.message = tool.status === 'completed' ? tool.result?.explorationReceipt ? `${Number(receipt.imagesDelivered ?? 0)} images delivered · answer ready.` : tool.result?.imageReceipt ? 'Answer ready · one image submitted.' : 'Answer ready · text only.' : `Request ${tool.status}. Review the task details.`;
        this.emit(); return;
      }
    } catch { failures++; }
    if (!current()) return;
    if (Date.now() - started > (this.exploration.snapshot ? 615000 : 135000)) {
      this.textBusy = false; this.message = 'Task status is unconfirmed. Open saved research to refresh, or end this conversation.'; this.emit(); return;
    }
    this.emit();
    this.textPollTimer = setTimeout(() => void this.pollText(id, toolId, generation, started, failures), Math.min(1000 * 2 ** failures, 4000));
  }
  async toggleMicrophone(): Promise<void> {
    if (this.audio.listening) { this.audio.stopInput(); this.send({ kind: 'audio_end' }); this.updateMediaMessage(); this.emit(); return; }
    if (!this.ready) { this.message = 'Connect before enabling the microphone.'; this.emit(); return; }
    try {
      const base = (this.browser as any).__RADSYSX_VIEWER_BASE_PATH__ ?? '/viewer';
      await this.audio.startInput(`${base}/radsysx-audio-worklet.js`);
      this.updateMediaMessage();
    } catch { this.message = 'Microphone could not start. Check system microphone access or use the text composer.'; }
    this.emit();
  }
  stopSpeaking(suppress = true): void { this.nextAudioChunk = undefined; this.suppressOutput = suppress; this.audio.stopOutput(); this.clearPendingTranscripts(); this.transcript.interrupt(); this.emit(); }
  private clearPendingTranscripts(): void { this.transcriptTimers.forEach(timer => clearTimeout(timer)); this.transcriptTimers.clear(); }
  async toggleSharing(): Promise<void> {
    if (this.sharing) return this.stopSharing();
    const bridge = this.captureBridge();
    if (!bridge?.startViewerCapture) { this.message = 'Image sharing is available in the RadSysX desktop app.'; this.emit(); return; }
    if (!this.activeProvider?.screen) { this.message = 'This provider does not support image sharing.'; this.emit(); return; }
    if (!this.ready || !this.attestation) { this.message = 'Confirm the displayed data and connect before sharing.'; this.emit(); return; }
    const generation = this.generation, epoch = ++this.captureEpoch;
    this.sharing = true; this.sharingConfirmed = false; this.imageReceived = false; this.updateMediaMessage(); this.emit();
    try {
      const capture = this.captureRequest();
      const lease = await bridge.startViewerCapture(capture);
      if (generation !== this.generation || epoch !== this.captureEpoch || !this.sharing || !this.ready) { await bridge.stopViewerCapture({ leaseId: lease.leaseId }); return; }
      this.leaseId = lease.leaseId; this.sharing = true;
      this.send({ kind: 'screen_sharing', active: true });
      this.captureTimer = setTimeout(() => void this.captureFrame(generation, epoch), 0); this.emit();
    } catch { if (epoch !== this.captureEpoch) return; await this.stopSharing(); this.message = 'The selected image could not be shared. Check the current image and data confirmation.'; this.emit(); }
  }
  private captureRequest(): CaptureRequest {
    if (!this.session || this.adapter.context().targetId !== this.targetId) throw new Error('Image context changed.');
    return { sessionId: this.session.sessionId, contextVersion: this.contextVersion, targetId: this.targetId, ...this.adapter.capture() };
  }
  private async captureFrame(generation: number, epoch: number): Promise<void> {
    if (!this.sharing || !this.ready || generation !== this.generation || epoch !== this.captureEpoch || !this.leaseId) return;
    try {
      const frame = await this.captureBridge()!.captureViewerFrame({ ...this.captureRequest(), leaseId: this.leaseId });
      if (!this.sharing || generation !== this.generation || epoch !== this.captureEpoch || frame.contextVersion !== this.contextVersion || frame.targetId !== this.targetId) return;
      if (this.socket!.bufferedAmount < 128000) this.send({ kind: 'screen', data: frame.data, mimeType: frame.mimeType });
      this.captureTimer = setTimeout(() => void this.captureFrame(generation, epoch), 1000);
    } catch { if (epoch !== this.captureEpoch) return; await this.stopSharing(); this.message = 'Image sharing stopped. Review the current viewport before sharing again.'; this.emit(); }
  }
  async stopSharing(notify = true): Promise<void> {
    const wasSharing = this.sharing || this.sharingConfirmed || Boolean(this.leaseId);
    this.captureEpoch += 1; this.sharing = false; clearTimeout(this.captureTimer);
    this.sharingConfirmed = false; this.imageReceived = false;
    if (notify && wasSharing) this.send({ kind: 'screen_sharing', active: false });
    const leaseId = this.leaseId; this.leaseId = undefined;
    this.updateMediaMessage();
    try { await this.captureBridge()?.stopViewerCapture?.({ leaseId }); } catch {}
    this.emit();
  }
  private currentTextContext() {
    const context=this.adapter.context(), grant=this.exploration.snapshot?.grant;
    if(this.session?.mode==='text' && grant?.sessionId===this.session.sessionId && context.state.studyId===grant.binding.studyId) return {...context,targetId:this.targetId};
    return context;
  }
  async refreshContext(): Promise<void> {
    if(this.exploration.active){this.exploration.contextChanged();return;}
    const context = this.currentTextContext();
    if (context.targetId === this.targetId) {
      if (this.ready || (this.session?.mode === 'text' && !this.closed)) try { await this.syncState(); } catch (error) { this.failMessage(error); }
      this.emit(); return;
    }
    this.recoverySessionId = undefined; this.interaction = 'IDLE'; this.targetId = context.targetId; this.selected.clear(); this.requireAttestation();
    this.audio.close(); this.stopSpeaking(); await this.stopSharing();
    if (this.session && !this.closed) {
      const old = this.session;
      this.closed = true; this.generation += 1; this.socket?.close(); clearTimeout(this.reconnectTimer);
      clearTimeout(this.textPollTimer); this.textBusy = false; this.pendingText = undefined;
      try { this.session = await request<Session>(this.base(old.sessionId) + '/context', { contextVersion: this.contextVersion, viewerContext: context }); this.contextVersion = this.session.contextVersion; }
      catch { /* Reconnection allocates a clean session after fresh attestation. */ }
      this.status = 'disconnected'; this.message = 'Image changed. Confirm the new displayed data before sending or connecting voice.';
    }
    this.emit();
  }
  private async syncState(): Promise<void> {
    if(this.exploration.active)return;
    const work = this.stateSync.catch(() => {}).then(async () => {
      if (!this.session || this.closed || (!this.ready && this.session.mode !== 'text')) return;
      const context = this.currentTextContext();
      const signature = JSON.stringify(context.state);
      if (context.targetId !== this.targetId || signature === this.syncedState) return;
      const generation = this.generation;
      const session = await request<Session>(this.base() + '/context', { contextVersion: this.contextVersion, viewerContext: context });
      if (generation !== this.generation || context.targetId !== this.targetId) return;
      if (session.mode !== 'text') this.sessionProfile(session);
      this.session = session; this.contextVersion = session.contextVersion;
      if (this.gate) this.gate.contextVersion = session.contextVersion;
      this.syncedState = signature;
    });
    this.stateSync = work; return work;
  }
  async decide(id: string, approved: boolean): Promise<void> {
    try { await request(this.base() + `/tools/${encodeURIComponent(id)}/decision`, { contextVersion: this.contextVersion, approved }); const tool = this.tools.get(id); if (tool) { tool.approval = false; tool.status = approved ? 'approved' : 'declined'; } }
    catch (error) { this.failMessage(error); }
    this.emit();
  }
  async cancel(id: string): Promise<void> {
    try { await request(this.base() + `/tools/${encodeURIComponent(id)}/cancel`, { contextVersion: this.contextVersion }); const tool = this.tools.get(id); if (tool) tool.status = 'cancelled'; }
    catch (error) { this.failMessage(error); }
    this.emit();
  }
  async showHistory(): Promise<void> {
    this.historyOpen = !this.historyOpen;
    if (this.historyOpen) try { this.history = (await request<{ sessions: Session[] }>('/api/ai/sidebar/sessions')).sessions; } catch (error) { this.failMessage(error); }
    this.emit();
  }
  async readHistory(id: string): Promise<void> {
    try {
      // A historic transcript must never merge with audio from a live conversation.
      if (this.session && !this.closed) await this.end();
      const history = await request<SavedConversation>(this.base(id));
      this.restoreConversation(history);
      this.historyOpen = false; this.historical = true; this.viewedHistoryId = id; this.message = 'Viewing saved conversation. Audio and image frames are not recorded.';
    } catch (error) { this.failMessage(error); }
    this.emit();
  }
  private restoreConversation(history: SavedConversation): void {
    this.transcript = new TranscriptStore();
    history.events.filter(event => event.kind === 'transcript').slice(-600).forEach(event => this.transcript.append(String(event.role ?? 'assistant'), String(event.text ?? ''), String(event.turnId ?? event.sequence), Boolean(event.finished)));
    this.transcript.interrupt(); // A new provider may reuse turn IDs; never merge with interrupted saved speech.
    this.tools.clear();
    for (const entry of (history.tools ?? []).slice(-100)) this.tools.set(String(entry.toolCallId), toolFromWire(entry, true));
    for (const event of history.events.filter(event => event.kind === 'research_progress')) {
      const tool = this.tools.get(String(event.toolCallId));
      if (tool && ['research_run', 'text_chat'].includes(tool.name)) tool.progress = String(event.stage);
    }
    this.citations = []; this.suggestionsHtml = '';
    const sources = history.events.filter(event => event.kind === 'citations').at(-1);
    if (sources) {
      this.citations = (Array.isArray(sources.sources) ? sources.sources : []).flatMap(item => {
        const source = object(item), url = safeUrl(source.url ?? source.uri);
        return url ? [{ title: String(source.title ?? new URL(url).hostname), url }] : [];
      });
      this.suggestionsHtml = typeof sources.suggestionsHtml === 'string' ? sources.suggestionsHtml : '';
    }
  }
  private requireAttestation(): void { this.clearView(); this.attestation = undefined; this.attestationEpoch += 1; this.credentialInputEpoch += 1; }
  async loadResearchSettings(): Promise<void> {
    const epoch = ++this.researchEpoch;
    this.researchLoading = true; this.researchMessage = 'Loading research settings…'; this.emit();
    try {
      const settings = await request<AIResearchSettings>('/api/ai/sidebar/research-settings');
      if (epoch !== this.researchEpoch) return;
      if (!['gemini', 'nvidia_nim', 'codex'].includes(settings.providerId) || !Array.isArray(settings.providers)) throw new Error();
      this.researchSettings = settings;
      this.researchProviderId = settings.providerId; this.researchModelId = settings.modelId;
      await this.loadResearchModels();
    } catch {
      if (epoch === this.researchEpoch) {
        this.researchModels = []; this.researchMessage = 'Research settings could not be loaded. Sign in and retry.';
      }
    } finally { if (epoch === this.researchEpoch) { this.researchLoading = false; this.emit(); } }
  }
  async selectResearchProvider(id: ResearchProviderId): Promise<void> {
    if (this.credentialsBusy || !this.researchSettings?.providers.some(provider => provider.id === id)) return;
    this.researchProviderId = id;
    this.researchModelId = this.researchSettings.providerId === id ? this.researchSettings.modelId : '';
    await this.loadResearchModels();
  }
  async loadResearchModels(refresh = false): Promise<void> {
    const epoch = ++this.researchEpoch, provider = this.researchProviderId;
    this.researchLoading = true; this.researchModels = []; this.researchMessage = 'Loading available models…'; this.emit();
    try {
      const catalog = await request<AIResearchModels>(`/api/ai/sidebar/research-settings/models/${provider}${refresh ? '?refresh=true' : ''}`);
      if (epoch !== this.researchEpoch) return;
      if (catalog.providerId !== provider || !Array.isArray(catalog.models) || !catalog.models.every(model => typeof model === 'string')) throw new Error();
      this.researchModels = catalog.models;
      this.researchMessage = catalog.models.length ? `${catalog.models.length} models available${provider === 'nvidia_nim' ? ' · full NVIDIA catalog' : ''}. Tool support and account access are not verified by a listing.` : 'No models are available. Retry the catalog.';
    } catch {
      if (epoch === this.researchEpoch) this.researchMessage = 'Could not load models. Check provider configuration and retry. Your saved selection is unchanged.';
    } finally { if (epoch === this.researchEpoch) { this.researchLoading = false; this.emit(); } }
  }
  async saveResearchSettings(): Promise<void> {
    if (this.credentialsBusy || this.researchLoading || !this.researchModels.includes(this.researchModelId)
        || !this.researchSettings?.providers.find(provider => provider.id === this.researchProviderId)?.configured) return;
    const payload = { providerId: this.researchProviderId, modelId: this.researchModelId };
    this.evidence.dispose();
    this.credentialsBusy = true; this.credentialInputEpoch += 1;
    this.researchMessage = 'Ending active sessions and saving your research model…'; this.requireAttestation(); this.emit();
    try {
      await this.end(); this.session = undefined; this.activeProvider = undefined;
      this.researchSettings = await request<AIResearchSettings>('/api/ai/sidebar/research-settings', payload, 'PUT');
      this.researchProviderId = this.researchSettings.providerId; this.researchModelId = this.researchSettings.modelId;
      await this.initialize();
      this.researchMessage = 'Research model saved for your account. Confirm the displayed data to start a new session.';
    } catch { this.researchMessage = 'Research model could not be saved. Reload settings and retry.'; }
    finally { this.credentialsBusy = false; this.emit(); }
  }
  async showCredentials(): Promise<void> {
    if (this.sharing) void this.stopSharing();
    this.credentialsOpen = true; this.emit();
    await Promise.all([this.loadCredentials(), this.loadResearchSettings()]);
    await this.subscription.refresh();
  }
  closeCredentials(): void {
    this.subscription.stop();
    this.credentialsOpen = false; this.credentialInputEpoch += 1; this.emit();
  }
  async loadCredentials(): Promise<void> {
    await this.exploration.stop();
    if (this.credentialsLoading || this.credentialsBusy) return;
    this.credentialsLoading = true; this.credentialMessage = 'Checking saved key status…'; this.emit();
    try {
      this.credentials = await request<AICredentialStatusResponse>('/api/ai/sidebar/credentials');
      this.credentialMessage = this.credentials.storageAvailable ? 'Keys are stored by the backend for your signed-in account. Saving a key does not verify provider access.' : 'Secure key storage is unavailable. Check local key storage permissions, then retry. Unreadable saved keys can still be removed.';
    } catch {
      this.credentials = undefined;
      this.credentialMessage = 'Unable to load API key settings. Check that you are signed in, then retry.';
    } finally { this.credentialsLoading = false; this.emit(); }
  }
  /** The key exists only in the caller's password input and this request, never controller state. */
  async saveCredential(id: ProviderId, apiKey: string): Promise<void> {
    await this.changeCredential(id, apiKey);
  }
  async removeCredential(id: ProviderId): Promise<void> { await this.changeCredential(id); }
  private async changeCredential(id: ProviderId, apiKey?: string): Promise<void> {
    const saving = apiKey !== undefined;
    this.credentialInputEpoch += 1;
    if (this.credentialsBusy || !['gemini', 'openai'].includes(id)) { this.emit(); return; }
    if (apiKey !== undefined && !apiKey.trim()) { this.credentialMessage = 'Enter an API key before saving.'; this.emit(); return; }
    if (saving && !this.credentials?.storageAvailable) { this.credentialMessage = 'Secure key storage is unavailable. Retry key settings before saving.'; this.emit(); return; }
    if (apiKey === undefined && this.credentials?.providers.find(provider => provider.id === id)?.source !== 'saved') { this.credentialMessage = 'There is no saved key to remove.'; this.emit(); return; }
    this.evidence.dispose();
    this.credentialsBusy = true; this.credentialMessage = 'Ending the current session and updating your key…'; this.requireAttestation(); this.emit();
    try {
      await this.end();
      this.session = undefined; this.activeProvider = undefined;
      this.credentials = await request<AICredentialStatusResponse>(`/api/ai/sidebar/credentials/${id}`, apiKey === undefined ? undefined : { apiKey: apiKey.trim() }, apiKey === undefined ? 'DELETE' : 'PUT');
      apiKey = undefined;
      if (this.researchSettings) {
        this.researchSettings.providers = this.researchSettings.providers.map(profile => profile.id === id
          ? { ...profile, configured: this.credentials!.providers.find(item => item.id === id)?.configured ?? false }
          : profile);
      }
      await this.initialize();
      const provider = this.credentials.providers.find(profile => profile.id === id);
      this.credentialMessage = saving ? 'Key saved. Provider access has not been verified. Confirm the displayed data to connect.' : provider?.environmentConfigured ? 'Saved key removed. The app-configured key will be used for new sessions.' : 'Saved key removed. Add a key to use this provider.';
    } catch {
      this.credentialMessage = 'The key could not be updated. Check your sign-in, key format and secure storage configuration, then retry. Your session has ended.';
    } finally { apiKey = undefined; this.credentialsBusy = false; this.emit(); }
  }
  async clearHistory(id: string): Promise<void> {
    try {
      if (id === this.session?.sessionId) await this.end();
      await request(this.base(id), undefined, 'DELETE');
      if (id === this.viewedHistoryId || id === this.session?.sessionId) {
        this.transcript = new TranscriptStore(); this.tools.clear(); this.citations = []; this.suggestionsHtml = '';
        this.viewedHistoryId = undefined; this.historical = false; this.message = 'Conversation cleared.';
        if (id === this.session?.sessionId) this.session = undefined;
      }
      this.history = this.history.filter(session => session.sessionId !== id); this.emit();
    } catch (error) { this.failMessage(error); this.emit(); }
  }
  async end(): Promise<void> {
    await this.exploration.stop();
    this.clearView();
    clearTimeout(this.textPollTimer); this.textBusy = false; this.pendingText = undefined;
    this.credentialInputEpoch += 1; this.emit();
    this.recoverySessionId = undefined;
    this.closed = true; this.interaction = 'IDLE'; this.generation += 1; clearTimeout(this.reconnectTimer);
    this.audio.close(); this.stopSpeaking(); await this.stopSharing(); this.socket?.close(); this.socket = undefined;
    const sessionId = this.session?.sessionId, generation = this.generation;
    let receiptsRefreshed = true;
    if (sessionId) try {
      await request(this.base(sessionId) + '/close', {});
      const history = await request<SavedConversation>(this.base(sessionId));
      if (generation === this.generation && this.session?.sessionId === sessionId) {
        for (const entry of history.tools ?? []) this.tools.set(String(entry.toolCallId), toolFromWire(entry, true));
      }
    } catch {
      receiptsRefreshed = false;
      if (generation === this.generation) for (const tool of this.tools.values()) {
        if (['pending', 'running', 'awaiting_approval'].includes(tool.status)) { tool.status = 'outcome_unknown'; tool.approval = false; }
      }
    }
    if (generation !== this.generation) return;
    this.status = 'disconnected'; this.message = receiptsRefreshed ? 'Session ended. Conversation history is saved locally.' : 'Connection ended. Task status could not be refreshed; open saved research to check.'; this.emit();
  }
  private failMessage(error: unknown): void { this.message = error instanceof Error ? error.message : 'The assistant is unavailable.'; }
  private fail(error: unknown): void { this.failMessage(error); this.status = 'unavailable'; this.audio.close(); this.emit(); }
  dispose(): void {
    this.exploration.dispose();
    this.clearView();
    this.subscription.stop();
    clearTimeout(this.textPollTimer); this.textBusy = false; this.pendingText = undefined;
    this.evidence.dispose();
    this.credentialInputEpoch += 1; this.emit();
    clearInterval(this.authTimer);
    this.closed = true; this.generation += 1; clearTimeout(this.captureTimer); clearTimeout(this.contextTimer); clearTimeout(this.reconnectTimer);
    this.audio.close(); this.clearPendingTranscripts(); void this.stopSharing(); this.socket?.close();
    if (this.session) navigator.sendBeacon(this.base() + '/close', new Blob(['{}'], { type: 'application/json' }));
  }
}
