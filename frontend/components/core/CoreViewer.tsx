"use client";

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  createToolGroup,
  setActiveToolInGroup,
  getRenderingEngineInstance,
  getEnums,
  addViewportToGlobalSync,
  removeViewportFromGlobalSync,
  type UiToolType,
} from '@/lib/utils/cornerstoneInit';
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
  const [viewport, setViewport] = useState<CoreTypes.IViewport>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const toolGroupId = `toolgroup-${viewportId}`;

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
    let observer: ResizeObserver | undefined;
    let release: (() => void) | undefined;

    async function setup(target: HTMLDivElement) {
      const [engine, enums, group] = await Promise.all([
        getRenderingEngineInstance(), getEnums(), createToolGroup(toolGroupId),
      ]);
      if (cancelled) return;
      const { ViewportType, OrientationAxis } = enums.csCore;
      const config: CoreTypes.PublicViewportInput = { viewportId, element: target, type: ViewportType.STACK };
      if (mode === 'multiplanar') {
        config.type = ViewportType.ORTHOGRAPHIC;
        config.defaultOptions = { orientation: OrientationAxis[orientation] };
      }
      if (mode === 'volume3d') config.type = ViewportType.VOLUME_3D;

      if (engine.getViewport(viewportId)) engine.disableElement(viewportId);
      engine.enableElement(config);
      const owned = engine.getViewport(viewportId);
      release = () => {
        if (engine.getViewport(viewportId) !== owned) return;
        if (enableSync) removeViewportFromGlobalSync(viewportId, engine.id);
        group.removeViewports(engine.id, viewportId);
        engine.disableElement(viewportId);
      };
      group.addViewport(viewportId, engine.id);
      if (enableSync) addViewportToGlobalSync(viewportId, engine.id, mode === 'stack');

      const measure = () => {
        if (cancelled || target.clientWidth <= 10 || target.clientHeight <= 10) return;
        observer?.disconnect();
        setViewport(owned);
        setError(undefined);
        ready(viewportId, true);
      };
      observer = new ResizeObserver(measure);
      observer.observe(target);
      measure();
    }

    void setup(element).catch(() => {
      if (!cancelled) fail('Could not initialize the viewport.');
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
      ready(viewportId, false);
      release?.();
    };
  }, [viewportId, mode, orientation, enableSync, toolGroupId]);

  useEffect(() => {
    if (!viewport) return;
    let cancelled = false;
    void setActiveToolInGroup(toolGroupId, activeTool).catch(() => {
      if (!cancelled) fail('Could not activate this tool.');
    });
    return () => { cancelled = true; };
  }, [viewport, activeTool, toolGroupId]);

  useEffect(() => {
    if (!loadSignal || !viewport || (mode === 'stack' ? !imageIds?.length : !volumeId)) return;
    let cancelled = false;
    async function load(target: CoreTypes.IViewport) {
      const engine = await getRenderingEngineInstance();
      if (cancelled || engine.getViewport(viewportId) !== target) return;
      setLoading(true);
      setError(undefined);
      if (mode === 'stack' && imageIds) {
        await (target as CoreTypes.IStackViewport).setStack(imageIds, 0);
      } else if (volumeId) {
        const volume = target as CoreTypes.IVolumeViewport;
        await volume.setVolumes([{ volumeId }]);
        if (!cancelled && preset) volume.setProperties({ preset });
      }
      if (cancelled || engine.getViewport(viewportId) !== target) return;
      target.resetCamera();
      target.render();
      setLoading(false);
      loaded(true);
    }
    void load(viewport).catch(() => {
      if (cancelled) return;
      setLoading(false);
      fail('Could not load the selected images.');
      loaded(false);
    });
    return () => { cancelled = true; };
  }, [imageIds, loadSignal, mode, preset, viewport, viewportId, volumeId]);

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
