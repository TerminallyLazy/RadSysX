import { useState, useEffect, useCallback, useRef } from 'react';
import { getPublicAppMode } from '../env';
import { openResearchSession } from './researchSession';

export function useGeminiConnection() {
  const [status, setStatus] = useState('disconnected');
  const [error, setError] = useState<Error | null>(null);
  const session = useRef<ReturnType<typeof openResearchSession> | null>(null);
  const [events] = useState(() => new EventTarget());

  const disconnect = useCallback(() => {
    session.current?.close();
    session.current = null;
    setStatus('disconnected');
    setError(null);
  }, []);

  useEffect(() => () => session.current?.close(), []);

  const connect = useCallback(() => {
    disconnect();
    try {
      session.current = openResearchSession(getPublicAppMode(), (state, failure) => {
        setStatus(state);
        setError(failure ?? null);
      }, text => events.dispatchEvent(new CustomEvent('text', { detail: text })));
    } catch {
      setError(new Error('The local Gemini bridge is unavailable in this mode.'));
    }
  }, [disconnect, events]);

  const sendTextMessage = useCallback(async (text: string) => {
    if (!session.current) throw new Error('Gemini is disconnected.');
    session.current.sendText(text);
  }, []);

  const sendAudioChunk = useCallback(async (chunk: ArrayBuffer) => {
    if (!session.current) throw new Error('Gemini is disconnected.');
    session.current.sendAudio(chunk);
  }, []);

  return {
    isConnected: status === 'connected',
    isConnecting: status === 'connecting',
    error, events, sendTextMessage, sendAudioChunk, disconnect, connect,
  };
}
