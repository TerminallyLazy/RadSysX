import type { AppMode } from '@radsysx/clinical-web/env';

const sampleRate = 24000;
const maxSeconds = 60;
const maxBytes = sampleRate * 2 * maxSeconds;

type Status = 'connecting' | 'connected' | 'disconnected';
interface Response {
  status?: string;
  error?: unknown;
  binary?: string;
  serverContent?: { modelTurn?: { parts?: { text?: string; inlineData?: { data?: string } }[] } };
}

export function openResearchSession(
  mode: AppMode,
  status: (state: Status, error?: Error) => void,
  onText: (text: string) => void,
) {
  if (mode !== 'research') throw new Error('The local Gemini bridge is research-only.');
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let ready = false;
  let audio: AudioContext | undefined;
  let nextStart = 0;
  const playing = new Set<AudioBufferSourceNode>();

  function release() {
    clearTimeout(retry);
    ready = false;
    const previous = socket;
    socket = undefined;
    previous?.close();
    playing.clear();
    void audio?.close();
    audio = undefined;
    nextStart = 0;
  }

  function play(chunk: string | ArrayBuffer) {
    if (!ready || !chunk || playing.size >= 3000 || (typeof chunk === 'string' ? chunk.length > maxBytes * 4 / 3 : chunk.byteLength > maxBytes)) return;
    const data = typeof chunk === 'string'
      ? Uint8Array.from(atob(chunk), c => c.charCodeAt(0)).buffer
      : chunk;
    if (!data.byteLength || data.byteLength % 2) return;
    audio ??= new AudioContext({ sampleRate });
    const samples = new Int16Array(data);
    const start = Math.max(audio.currentTime, nextStart);
    if (start - audio.currentTime + samples.length / sampleRate > maxSeconds) return;
    const buffer = audio.createBuffer(1, samples.length, sampleRate);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) output[i] = samples[i] / 32768;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.onended = () => playing.delete(source);
    source.start(start);
    playing.add(source);
    nextStart = start + buffer.duration;
  }

  function connect() {
    status('connecting');
    let current: WebSocket;
    try {
      current = new WebSocket('ws://localhost:8080/gemini');
    } catch {
      status('disconnected', new Error('Cannot open the local Gemini bridge.'));
      return;
    }
    socket = current;
    retry = setTimeout(() => current.close(), 15000);
    current.binaryType = 'arraybuffer';
    current.onmessage = ({ data }) => {
      if (current !== socket) return;
      try {
        if (data instanceof ArrayBuffer) return play(data);
        const message: Response = JSON.parse(data);
        if (message.error) {
          release();
          status('disconnected', new Error('The local Gemini bridge reported an error.'));
        } else if (message.status === 'connected') {
          clearTimeout(retry);
          attempts = 0;
          ready = true;
          status('connected');
        } else if (ready) {
          if (message.binary) play(message.binary);
          for (const part of message.serverContent?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) play(part.inlineData.data);
            if (typeof part.text === 'string') onText(part.text);
          }
        }
      } catch {
        release();
        status('disconnected', new Error('Cannot process the Gemini response.'));
      }
    };
    current.onclose = () => {
      if (current !== socket) return;
      release();
      if (attempts < 5) {
        status('connecting');
        retry = setTimeout(connect, 1000 * 2 ** ++attempts);
      } else {
        status('disconnected', new Error('The local Gemini bridge is unavailable.'));
      }
    };
  }

  function send(message: unknown) {
    if (!ready || socket?.readyState !== WebSocket.OPEN) throw new Error('Gemini is disconnected.');
    socket.send(JSON.stringify(message));
  }

  connect();
  return {
    close: release,
    sendText(text: string) {
      send({ client_content: { turns: [{ role: 'user', parts: [{ text }] }], turn_complete: true } });
    },
    sendAudio(chunk: ArrayBuffer) {
      if (socket && socket.bufferedAmount > 64000) throw new Error('Microphone stream stalled.');
      const data = btoa(String.fromCharCode(...new Uint8Array(chunk)));
      send({ realtime_input: { media_chunks: [{ data, mime_type: 'audio/pcm' }] } });
    },
  };
}
