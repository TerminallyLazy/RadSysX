"use client";

import { useState, useCallback, useRef, useEffect } from 'react';
import Draggable, { type ControlPosition } from 'react-draggable';
import { Play, Pause, Mic, Monitor, Video, X, Trash2, ChevronUp, ChevronDown, Maximize2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useGemini } from './Providers';
import { useMedia, type MediaType } from '@/lib/hooks/useMedia';

interface MediaControlPanelProps {
  onClose?: () => void;
}
interface LogEntry {
  timestamp: Date;
  type: 'info' | 'error' | 'gemini';
  message: string;
}

const panelWidth = 320;
const padding = 16;

function fitPanel(position: ControlPosition | null, height: number) {
  const maxX = window.innerWidth - panelWidth - padding;
  const maxY = window.innerHeight - height - padding;
  return {
    x: Math.max(padding, Math.min(position?.x ?? (window.innerWidth - panelWidth) / 2, maxX)),
    y: Math.max(padding, Math.min(position?.y ?? maxY, maxY)),
  };
}

export function MediaControlPanel({ onClose }: MediaControlPanelProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState<ControlPosition | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isLogExpanded, setIsLogExpanded] = useState(true);
  const [isLogMaximized, setIsLogMaximized] = useState(false);
  const height = isLogExpanded ? 300 : 100;

  useEffect(() => {
    const fit = () => setPosition(previous => fitPanel(previous, height));
    const frame = requestAnimationFrame(fit);
    window.addEventListener('resize', fit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fit);
    };
  }, [height]);

  const logContainerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { activeMedia, stream, startMedia, stopMedia, error: deviceError } = useMedia();
  const { isConnected, isConnecting, connect, disconnect, sendAudioChunk, events, error } = useGemini();

  const addLog = useCallback((type: LogEntry['type'], message: string) => {
    const timestamp = new Date();
    setLogs(prev => [...prev.slice(-99), { timestamp, type, message }]);
  }, []);

  useEffect(() => {
    const log = logContainerRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [logs]);

  useEffect(() => {
    const receive = (event: Event) => addLog('gemini', (event as CustomEvent<string>).detail);
    events.addEventListener('text', receive);
    return () => events.removeEventListener('text', receive);
  }, [events, addLog]);

  useEffect(() => {
    if (isConnected) return stopMedia;
  }, [isConnected, stopMedia]);

  useEffect(() => {
    if (!isConnected || activeMedia !== 'microphone' || !stream) return;
    let cancelled = false;
    let audio: AudioContext | undefined;
    let mic: AudioWorkletNode | undefined;
    const failed = () => {
      if (cancelled) return;
      stopMedia();
      addLog('error', 'Microphone streaming stopped.');
    };
    async function capture(input: MediaStream) {
      audio = new AudioContext({ sampleRate: 16000 });
      if (audio.sampleRate !== 16000) throw new Error('Unsupported microphone sample rate.');
      await audio.audioWorklet.addModule('/research-mic.js');
      if (cancelled) return;
      mic = new AudioWorkletNode(audio, 'research-mic', { numberOfOutputs: 0 });
      mic.port.onmessage = ({ data }) => {
        if (!cancelled) void sendAudioChunk(data).catch(failed);
      };
      mic.onprocessorerror = failed;
      audio.createMediaStreamSource(input).connect(mic);
      await audio.resume();
    }
    void capture(stream).catch(failed);
    return () => {
      cancelled = true;
      mic?.port.close();
      mic?.disconnect();
      void audio?.close();
    };
  }, [activeMedia, stream, isConnected, sendAudioChunk, stopMedia, addLog]);

  function handleStartClick() {
    if (isConnected || isConnecting) {
      stopMedia();
      disconnect();
    } else {
      connect();
    }
  }

  function toggleMedia(type: MediaType) {
    if (activeMedia === type) stopMedia();
    else if (isConnected) void startMedia(type);
  }

  return (
    <>
      <Draggable
        nodeRef={panelRef}
        position={position ?? { x: 0, y: 0 }}
        onStart={() => setIsDragging(true)}
        onDrag={(_, data) => setPosition(fitPanel(data, height))}
        onStop={() => setIsDragging(false)}
        handle=".handle"
        cancel="button"
      >
        <div 
          ref={panelRef}
          className={cn(
            "fixed left-0 top-0 bg-white dark:bg-[#1b2237] rounded-lg shadow-lg border border-[#e4e7ec] dark:border-[#2D3848] p-3",
            "transition-all duration-300 ease-out will-change-transform",
            isDragging && "cursor-grabbing shadow-2xl scale-[1.02] border-[#4cedff]/50",
            isLogExpanded ? "shadow-lg" : "shadow-md",
          )}
          style={{
            width: panelWidth,
            maxWidth: 'calc(100vw - 32px)',
            height,
            visibility: position ? 'visible' : 'hidden',
            zIndex: 9999,
            touchAction: 'none',
            transform: `translate3d(0,0,0) scale(${isDragging ? 1.02 : 1})`,
            transition: isDragging 
              ? 'none' 
              : 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1), height 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
            willChange: 'transform, height, box-shadow',
          }}
        >
          <div 
            className={cn(
              "handle select-none flex items-center justify-between mb-2 px-2 py-1 rounded-md",
              "transition-all duration-150 ease-in-out",
              isDragging 
                ? "cursor-grabbing bg-gray-100 dark:bg-[#2D3848]/50 shadow-inner" 
                : "cursor-grab hover:bg-gray-50 dark:hover:bg-[#2D3848]/30"
            )}
            style={{
              transform: isDragging ? 'scale(0.98)' : 'scale(1)',
            }}
          >
            <div className="flex items-center gap-2">
              <div className={cn(
                "w-2 h-2 rounded-full transition-all duration-300",
                isConnecting && "animate-pulse",
                isConnecting ? "bg-yellow-400" :
                isConnected ? "bg-green-400 shadow-[0_0_10px_rgba(74,222,128,0.5)]" : 
                "bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.5)]"
              )} />
              <span className={cn(
                "text-xs transition-colors duration-200",
                isConnecting ? "text-yellow-400/80" :
                isConnected ? "text-green-400/80" : "text-red-400/80"
              )}>
                {isConnecting ? "Connecting..." :
                 isConnected ? "Connected" : "Disconnected"}
              </span>
            </div>
            {onClose && (
              <button
                onClick={() => { stopMedia(); disconnect(); onClose(); }}
                className={cn(
                  "p-1 rounded hover:bg-gray-100 dark:hover:bg-[#374357] text-gray-500 dark:text-foreground/60",
                  "transition-colors duration-150 ease-in-out"
                )}
                aria-label="Close media panel"
                title="Close Panel"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {(error || deviceError) && (
            <p role="alert" className="text-xs text-red-400">{error?.message ?? deviceError?.message}</p>
          )}
          <div className="flex justify-center gap-2 mb-2">
            <button
              onClick={handleStartClick}
              className={cn(
                "p-2 rounded-lg transition-all duration-200",
                "transform hover:scale-105 active:scale-95",
                "focus:outline-none focus:ring-2 focus:ring-[#4cedff]/50",
                "bg-gray-50 dark:bg-[#2D3848] hover:bg-gray-100 dark:hover:bg-[#374357]",
                "relative overflow-hidden",
                (isConnected || isConnecting)
                  ? "text-[#4cedff] shadow-[0_0_15px_rgba(76,237,255,0.4)]" 
                  : "text-gray-500 dark:text-foreground/80"
              )}
              title={isConnected || isConnecting ? "Disconnect from Gemini API" : "Connect to Gemini API"}
            >
              <div className={cn(
                "absolute inset-0 bg-[#4cedff]/10",
                "transition-transform duration-300",
                (isConnected || isConnecting) ? "scale-100" : "scale-0"
              )} />
              {(isConnected || isConnecting) ? (
                <Pause className="h-5 w-5 relative z-10" />
              ) : (
                <Play className="h-5 w-5 relative z-10" />
              )}
            </button>

            <button
              onClick={() => toggleMedia('microphone')}
              disabled={!isConnected}
              aria-pressed={activeMedia === 'microphone'}
              className={cn(
                "p-2 rounded-lg transition-all duration-200",
                "transform hover:scale-105 active:scale-95",
                "focus:outline-none focus:ring-2 focus:ring-[#4cedff]/50",
                "bg-gray-50 dark:bg-[#2D3848] hover:bg-gray-100 dark:hover:bg-[#374357]",
                "relative overflow-hidden",
                activeMedia === 'microphone'
                  ? "text-[#4cedff] shadow-[0_0_15px_rgba(76,237,255,0.4)]" 
                  : "text-gray-500 dark:text-foreground/80"
              )}
              title="Toggle Microphone"
            >
              <div className={cn(
                "absolute inset-0 bg-[#4cedff]/10",
                "transition-transform duration-300",
                activeMedia === 'microphone' ? "scale-100" : "scale-0"
              )} />
              <Mic className="h-5 w-5 relative z-10" />
            </button>

            <button
              onClick={() => toggleMedia('screenshare')}
              disabled={!isConnected}
              aria-pressed={activeMedia === 'screenshare'}
              className={cn(
                "p-2 rounded-lg transition-all duration-200",
                "transform hover:scale-105 active:scale-95",
                "focus:outline-none focus:ring-2 focus:ring-[#4cedff]/50",
                "bg-gray-50 dark:bg-[#2D3848] hover:bg-gray-100 dark:hover:bg-[#374357]",
                "relative overflow-hidden",
                activeMedia === 'screenshare'
                  ? "text-[#4cedff] shadow-[0_0_15px_rgba(76,237,255,0.4)]" 
                  : "text-gray-500 dark:text-foreground/80"
              )}
              title="Toggle local screen capture (not sent)"
            >
              <div className={cn(
                "absolute inset-0 bg-[#4cedff]/10",
                "transition-transform duration-300",
                activeMedia === 'screenshare' ? "scale-100" : "scale-0"
              )} />
              <Monitor className="h-5 w-5 relative z-10" />
            </button>

            <button
              onClick={() => toggleMedia('webcam')}
              disabled={!isConnected}
              aria-pressed={activeMedia === 'webcam'}
              className={cn(
                "p-2 rounded-lg transition-all duration-200",
                "transform hover:scale-105 active:scale-95",
                "focus:outline-none focus:ring-2 focus:ring-[#4cedff]/50",
                "bg-gray-50 dark:bg-[#2D3848] hover:bg-gray-100 dark:hover:bg-[#374357]",
                "relative overflow-hidden",
                activeMedia === 'webcam'
                  ? "text-[#4cedff] shadow-[0_0_15px_rgba(76,237,255,0.4)]" 
                  : "text-gray-500 dark:text-foreground/80"
              )}
              title="Toggle local webcam (not sent)"
            >
              <div className={cn(
                "absolute inset-0 bg-[#4cedff]/10",
                "transition-transform duration-300",
                activeMedia === 'webcam' ? "scale-100" : "scale-0"
              )} />
              <Video className="h-5 w-5 relative z-10" />
            </button>
          </div>

          <div className={cn(
            "transition-all duration-300 ease-in-out",
            "overflow-hidden flex flex-col",
            isLogExpanded ? "h-[calc(100%-100px)]" : "h-[32px]"
          )}>
            <div 
              className={cn(
                "flex items-center justify-between",
                "cursor-pointer rounded-md px-2 py-1",
                "transition-colors duration-150 ease-in-out",
                "hover:bg-gray-50 dark:hover:bg-[#2D3848]"
              )}
              onClick={() => setIsLogExpanded(!isLogExpanded)}
            >
              <span className="text-xs font-medium text-gray-500 dark:text-foreground/60">Event Log</span>
              <div className="flex items-center gap-2">
                {isLogExpanded && (
                  <>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setLogs([]);
                      }}
                      className={cn(
                        "p-1 rounded-md",
                        "transition-all duration-150 ease-in-out",
                        "hover:bg-gray-100 dark:hover:bg-[#374357] hover:text-[#4cedff]",
                        "active:scale-95",
                        "text-gray-400 dark:text-foreground/60"
                      )}
                      title="Clear logs"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsLogMaximized(!isLogMaximized);
                      }}
                      className={cn(
                        "p-1 rounded-md",
                        "transition-all duration-150 ease-in-out",
                        "hover:bg-gray-100 dark:hover:bg-[#374357] hover:text-[#4cedff]",
                        "active:scale-95",
                        "text-gray-400 dark:text-foreground/60"
                      )}
                      title={isLogMaximized ? "Minimize" : "Maximize"}
                    >
                      <Maximize2 className="h-3 w-3" />
                    </button>
                  </>
                )}
                <div className={cn(
                  "transition-transform duration-200",
                  isLogExpanded ? "rotate-0" : "-rotate-90"
                )}>
                  {isLogExpanded ? (
                    <ChevronUp className="h-3 w-3 text-gray-400 dark:text-foreground/60" />
                  ) : (
                    <ChevronDown className="h-3 w-3 text-gray-400 dark:text-foreground/60" />
                  )}
                </div>
              </div>
            </div>
            <div 
              ref={logContainerRef}
              className={cn(
                "bg-gray-50 dark:bg-[#161d2f] rounded-md p-2 text-xs font-mono",
                "transition-all duration-300 ease-in-out",
                "overflow-y-auto scrollbar-thin scrollbar-thumb-gray-200 dark:scrollbar-thumb-[#2D3848] scrollbar-track-transparent",
                isLogExpanded ? "flex-1 opacity-100 mt-1" : "h-0 opacity-0 mt-0"
              )}
            >
              {logs.map((log, index) => (
                <div 
                  key={index}
                  className={cn(
                    "py-1 transition-opacity duration-150",
                    "animate-in fade-in slide-in-from-bottom-1",
                    log.type === 'error' && "text-red-400",
                    log.type === 'gemini' && "text-[#4cedff]",
                    log.type === 'info' && "text-gray-500 dark:text-foreground/60"
                  )}
                >
                  <span className="opacity-50">[{log.timestamp.toLocaleTimeString()}]</span>{' '}
                  {log.message}
                </div>
              ))}
            </div>
          </div>

        </div>
      </Draggable>

      {/* Maximized Event Log Modal */}
      {isLogMaximized && (
        <div 
          className={cn(
            "fixed inset-0 bg-black/50 z-[9999]",
            "flex items-center justify-center",
            "animate-in fade-in duration-200"
          )}
        >
          <div 
            className={cn(
              "bg-white dark:bg-[#1b2237] rounded-lg shadow-lg",
              "border border-[#e4e7ec] dark:border-[#2D3848] p-4",
              "w-[800px] h-[600px] flex flex-col",
              "animate-in zoom-in-95 duration-200",
              "shadow-[0_0_30px_rgba(0,0,0,0.3)]"
            )}
          >
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm font-medium flex items-center gap-2">
                Event Log
                <div className={cn(
                  "px-2 py-0.5 rounded-full text-xs",
                  "bg-gray-100 dark:bg-[#2D3848] text-gray-500 dark:text-foreground/60"
                )}>
                  {logs.length} entries
                </div>
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setLogs([])}
                  className={cn(
                    "p-1.5 rounded-md",
                    "transition-all duration-150 ease-in-out",
                    "hover:bg-gray-100 dark:hover:bg-[#374357] hover:text-[#4cedff]",
                    "active:scale-95",
                    "text-gray-500 dark:text-foreground/60"
                  )}
                  title="Clear logs"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setIsLogMaximized(false)}
                  className={cn(
                    "p-1.5 rounded-md",
                    "transition-all duration-150 ease-in-out",
                    "hover:bg-gray-100 dark:hover:bg-[#374357] hover:text-[#4cedff]",
                    "active:scale-95",
                    "text-gray-500 dark:text-foreground/60"
                  )}
                  title="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div 
              className={cn(
                "flex-1 bg-gray-50 dark:bg-[#161d2f] rounded-md p-4",
                "overflow-y-auto text-sm font-mono",
                "scrollbar-thin scrollbar-thumb-gray-200 dark:scrollbar-thumb-[#2D3848] scrollbar-track-transparent"
              )}
            >
              {logs.map((log, index) => (
                <div 
                  key={index}
                  className={cn(
                    "py-1.5 transition-opacity duration-150",
                    "animate-in fade-in slide-in-from-bottom-1",
                    log.type === 'error' && "text-red-400",
                    log.type === 'gemini' && "text-[#4cedff]",
                    log.type === 'info' && "text-gray-500 dark:text-foreground/60"
                  )}
                >
                  <span className="opacity-50 mr-2">[{log.timestamp.toLocaleTimeString()}]</span>
                  <span>{log.message}</span>
                </div>
              ))}
              {logs.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-gray-400 dark:text-foreground/40">
                  <span className="text-lg mb-2">No logs yet</span>
                  <span className="text-sm">Events will appear here</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
