import { useState, useCallback, useEffect, useRef } from 'react';

export type MediaType = 'microphone' | 'screenshare' | 'webcam';

export function useMedia() {
  const [activeMedia, setActiveMedia] = useState<MediaType | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const current = useRef<MediaStream | null>(null);
  const request = useRef(0);

  const release = useCallback(() => {
    request.current++;
    current.current?.getTracks().forEach(track => track.stop());
    current.current = null;
  }, []);

  const stopMedia = useCallback(() => {
    release();
    setStream(null);
    setActiveMedia(null);
    setError(null);
  }, [release]);

  const startMedia = useCallback(async (type: MediaType) => {
    stopMedia();
    const id = request.current;
    try {
      const next = type === 'screenshare'
        ? await navigator.mediaDevices.getDisplayMedia({ video: true })
        : await navigator.mediaDevices.getUserMedia({ audio: type === 'microphone', video: type === 'webcam' });
      if (id !== request.current) {
        next.getTracks().forEach(track => track.stop());
        return;
      }
      current.current = next;
      next.getTracks().forEach(track => {
        track.onended = () => { if (next === current.current) stopMedia(); };
      });
      setStream(next);
      setActiveMedia(type);
    } catch {
      if (id === request.current) setError(new Error('Cannot access the selected media device.'));
    }
  }, [stopMedia]);

  useEffect(() => release, [release]);
  return { activeMedia, stream, error, startMedia, stopMedia, isActive: !!stream };
}
