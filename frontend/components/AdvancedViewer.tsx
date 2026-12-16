"use client";

import { useEffect, useEffectEvent, useState } from 'react';
import { CoreViewer, type CoreViewerProps } from '@/components/core/CoreViewer';
import { getCache, getImageLoader, getVolumeLoader } from '@/lib/utils/cornerstoneInit';

interface AdvancedViewerProps extends Pick<CoreViewerProps,
  'imageIds' | 'onError' | 'activeTool' | 'enableSync' | 'loadSignal' | 'onReady'> {
  viewportIdPrefix?: string;
}

const planes = ['AXIAL', 'SAGITTAL', 'CORONAL', '3D'] as const;

export function AdvancedViewer({
  imageIds, onError, activeTool, enableSync = true, loadSignal, onReady, viewportIdPrefix = 'viewer',
}: AdvancedViewerProps) {
  const [volume, setVolume] = useState<{ images: string[]; id?: string; preset?: string; error?: string }>();
  const reportFailure = useEffectEvent((message: string) => onError?.(message));

  useEffect(() => {
    if (!loadSignal || !imageIds?.length) return;
    const id = `cornerstoneStreamingImageVolume:${crypto.randomUUID()}`;
    let cancelled = false;
    let release: (() => void) | undefined;

    async function load(images: string[]) {
      if (images.length < 3) throw new Error('Insufficient slices');
      const [loader, cache, imageLoader] = await Promise.all([getVolumeLoader(), getCache(), getImageLoader()]);
      // Local WADO-URI files have no separate metadata endpoint.
      for (let i = 0; i < images.length; i += 8) {
        if (cancelled) return;
        await Promise.all(images.slice(i, i + 8).map(image => imageLoader.loadAndCacheImage(image)));
      }
      if (cancelled) return;
      release = () => {
        if (cache.getVolumeLoadObject(id)) cache.removeVolumeLoadObject(id);
      };
      const shared = await loader.createAndCacheVolume(id, { imageIds: images });
      if (cancelled) return release();
      shared.load();
      const modality = shared.metadata.Modality;
      const preset = modality === 'CT' || modality === 'MR' ? `${modality}-MIP` : undefined;
      setVolume({ images, id, preset });
    }
    void load(imageIds).catch(() => {
      release?.();
      if (cancelled) return;
      const message = imageIds.length < 3
        ? 'Volume rendering requires at least three slices.'
        : 'Could not create a volume from this series.';
      setVolume({ images: imageIds, error: message });
      reportFailure(message);
    });
    return () => {
      cancelled = true;
      release?.();
    };
  }, [loadSignal, imageIds]);

  const selected = loadSignal && volume?.images === imageIds ? volume : undefined;
  return (
    <div className="relative grid h-full w-full grid-cols-2 grid-rows-2 gap-1 bg-black p-1">
      {selected?.error && (
        <div role="alert" className="absolute top-4 left-4 z-50 rounded bg-red-900 px-4 py-2 text-sm text-white">
          {selected.error}
        </div>
      )}
      {planes.map(plane => (
        <CoreViewer
          key={plane}
          mode={plane === '3D' ? 'volume3d' : 'multiplanar'}
          viewportId={`${viewportIdPrefix}_${plane}`}
          volumeId={selected?.id}
          preset={plane === '3D' ? selected?.preset : undefined}
          activeTool={activeTool}
          orientation={plane === '3D' ? undefined : plane}
          enableSync={enableSync && plane !== '3D'}
          onError={onError}
          loadSignal={loadSignal}
          onReady={(id, ready) => onReady(plane === '3D' ? viewportIdPrefix : id, ready)}
        />
      ))}
    </div>
  );
}
