"use client";

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { getCornerstone, mountViewport, type UiToolType } from '@/lib/utils/cornerstoneInit';
import type { Types as CoreTypes } from '@cornerstonejs/core';

export type CoreViewerMode = 'stack' | 'volume3d' | 'multiplanar';

export interface CoreViewerProps {
  mode: CoreViewerMode;
  viewportId: string;
  imageIds?: string[];
  volumeId?: string;
  preset?: string;
  activeTool?: UiToolType;
  onImageLoaded?: (success: boolean) => void;
  onError?: (error: string) => void;
  className?: string;
  orientation?: 'AXIAL' | 'SAGITTAL' | 'CORONAL';
  enableSync?: boolean;
  onReady: (viewportId: string, ready?: boolean) => void;
  loadSignal: boolean;
}

export function CoreViewer({
  mode, viewportId, imageIds, volumeId, preset, activeTool = null, onImageLoaded, onError,
  className = '', orientation = 'AXIAL', enableSync = true, onReady, loadSignal,
}: CoreViewerProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState<ReturnType<typeof mountViewport>>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const ready = useEffectEvent((id: string, mounted: boolean) => onReady(id, mounted));
  const loaded = useEffectEvent((success: boolean) => onImageLoaded?.(success));
  const fail = useEffectEvent((message: string) => {
    setError(message);
    onError?.(message);
  });

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    let cancelled = false;
    let current: ReturnType<typeof mountViewport> | undefined;
    let observer: ResizeObserver | undefined;

    async function setup(target: HTMLDivElement) {
      const runtime = await getCornerstone();
      if (cancelled) return;
      const { ViewportType, OrientationAxis } = runtime.core.Enums;
      const config: CoreTypes.PublicViewportInput = { viewportId, element: target, type: ViewportType.STACK };
      if (mode === 'multiplanar') {
        config.type = ViewportType.ORTHOGRAPHIC;
        config.defaultOptions = { orientation: OrientationAxis[orientation] };
      }
      if (mode === 'volume3d') config.type = ViewportType.VOLUME_3D;
      current = mountViewport(runtime, config, enableSync);
      setMounted(current);
      setError(undefined);
      ready(viewportId, true);
    }

    const start = () => {
      if (cancelled || element.clientWidth <= 10 || element.clientHeight <= 10) return;
      observer?.disconnect();
      void setup(element).catch(() => {
        if (!cancelled) fail('Could not initialize the viewport.');
      });
    };
    observer = new ResizeObserver(start);
    observer.observe(element);
    start();
    return () => {
      cancelled = true;
      observer?.disconnect();
      ready(viewportId, false);
      current?.release();
    };
  }, [viewportId, mode, orientation, enableSync]);

  useEffect(() => {
    if (!mounted) return;
    const frame = requestAnimationFrame(() => {
      try { mounted.activate(activeTool); }
      catch { fail('Could not activate this tool.'); }
    });
    return () => cancelAnimationFrame(frame);
  }, [mounted, activeTool]);

  useEffect(() => {
    if (!loadSignal || !mounted || mounted.released || (mode === 'stack' ? !imageIds?.length : !volumeId)) return;
    let cancelled = false;
    async function load(target: CoreTypes.IViewport) {
      setLoading(true);
      setError(undefined);
      if (mode === 'stack' && imageIds) {
        await (target as CoreTypes.IStackViewport).setStack(imageIds, 0);
      } else if (volumeId) {
        const volume = target as CoreTypes.IVolumeViewport;
        await volume.setVolumes([{ volumeId }]);
        if (!cancelled && preset) volume.setProperties({ preset });
      }
      if (cancelled) return;
      target.resetCamera();
      target.render();
      setLoading(false);
      loaded(true);
    }
    void load(mounted.viewport).catch(() => {
      if (cancelled) return;
      setLoading(false);
      fail('Could not load the selected images.');
      loaded(false);
    });
    return () => { cancelled = true; };
  }, [imageIds, loadSignal, mode, preset, mounted, volumeId]);

  return (
    <div
      ref={elementRef}
      className={`relative w-full h-full border border-gray-700 bg-black ${className}`}
      onContextMenu={event => event.preventDefault()}
    >
      <div role="status" className="absolute top-1 left-1 text-white text-xs bg-black bg-opacity-50 px-2 py-1 rounded">
        {error ?? (loadSignal && loading ? 'Loading…' : viewportId)}
      </div>
    </div>
  );
}
