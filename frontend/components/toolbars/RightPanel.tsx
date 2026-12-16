import React, { useState, useRef, useEffect, useCallback } from 'react';
import type { RightPanelProps } from '@/lib/types/app';
import { cn } from '@/lib/utils';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ImageSeriesUpload } from '@/components/ImageSeriesUpload';
import { useToast } from '@/lib/use-toast';
import { processImageSeries, cleanupImageSeries } from '@/lib/services/imageUploadService';
import { artifactUrl, predict2D, predict3DNifti, type Predict2DResponse, type Predict3DResponse } from '@/lib/api/biomedparse';
import { getPublicAppMode } from '@/lib/env';

export function RightPanel(props: RightPanelProps) {
  const {
    isExpanded,
    onExpandedChange,
    loadedImages,
    setLoadedImages,
    isSeriesLoaded,
    setIsSeriesLoaded,
  } = props;

  const selection = useRef(0);
  const analysis = useRef<AbortController | null>(null);
  const { toast } = useToast();
  const [prompts, setPrompts] = useState<string>('');
  const [returnHeatmap, setReturnHeatmap] = useState<boolean>(true);
  const [threshold, setThreshold] = useState<number>(0.5);
  const [sliceBatchSize, setSliceBatchSize] = useState<number | undefined>(undefined);
  const [result, setResult] = useState<Predict2DResponse | Predict3DResponse>();
  const [pending, setPending] = useState(false);
  const selected = loadedImages.find(img => img.format === 'nifti') ??
    loadedImages.find(img => ['png', 'jpg', 'jpeg'].includes(img.format));
  const appMode = getPublicAppMode();
  const experimentalImagingEnabled = appMode === 'research';

  useEffect(() => () => {
    selection.current++;
    analysis.current?.abort();
  }, []);

  const handleUploadComplete = useCallback(async (files: File[]) => {
    if (!experimentalImagingEnabled) return;
    const id = ++selection.current;
    const images = files.length ? (await processImageSeries(files)).images : [];
    if (selection.current !== id) {
      cleanupImageSeries(images);
      return;
    }
    analysis.current?.abort();
    setResult(undefined);
    setPending(false);
    setIsSeriesLoaded(false);
    setLoadedImages(images);
  }, [experimentalImagingEnabled, setLoadedImages, setIsSeriesLoaded]);

  const onAnalyze = async () => {
    if (!experimentalImagingEnabled || !selected || pending) return;
    const promptList = prompts.split(',').map(p => p.trim()).filter(Boolean);
    if (!promptList.length) {
      toast({ title: 'Enter at least one prompt', variant: 'destructive' });
      return;
    }
    const controller = new AbortController();
    analysis.current = controller;
    const { signal } = controller;
    setPending(true);
    setResult(undefined);
    try {
      const input = { file: selected.file, prompts: promptList, return_heatmap: returnHeatmap, threshold, signal };
      const response = selected.format === 'nifti'
        ? await predict3DNifti({ ...input, slice_batch_size: sliceBatchSize })
        : await predict2D(input);
      if (!signal.aborted) setResult(response);
    } catch {
      if (!signal.aborted) toast({ title: 'Analysis failed', description: 'Check the research service and the selected file.', variant: 'destructive' });
    } finally {
      if (!signal.aborted) setPending(false);
    }
  };

  return (
    <div className="h-full flex flex-col text-center bg-white dark:bg-[#141a29]">
      {/* Header */}
      <div className="flex items-center h-12 px-4 border-b border-[#e4e7ec] dark:border-[#2D3848]">
        <button
          className="p-2 hover:bg-[#f4f6f8] dark:hover:bg-[#2D3848] rounded-md text-foreground/80 hover:text-[#4cedff]"
          aria-label={isExpanded ? "Collapse analysis" : "Expand analysis"}
          onClick={() => onExpandedChange(!isExpanded)}
        >
          {isExpanded ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
        <span className={cn('font-medium flex-1 text-center', !isExpanded && 'opacity-0')}>Analysis</span>
      </div>

      <div className={cn('flex-1 overflow-y-auto p-4 space-y-4', !isExpanded && 'hidden')}>
        {!experimentalImagingEnabled && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-left">
            <div className="text-sm font-semibold text-amber-300">Clinical boundary active</div>
            <p className="mt-2 text-sm text-foreground/80">
              Local file upload and direct browser-side analysis are disabled in {appMode} mode.
              Use the clinical worklist and backend AI job APIs instead.
            </p>
          </div>
        )}
        {experimentalImagingEnabled && (
          <>
            <ImageSeriesUpload images={loadedImages} onUploadComplete={handleUploadComplete} />
            {loadedImages.length > 0 && loadedImages.every(image => image.format === 'dicom') && !isSeriesLoaded && (
              <button onClick={() => setIsSeriesLoaded(true)} className="w-full px-4 py-3 rounded-md bg-[#4cedff] text-[#1b2237]">Load Series</button>
            )}
            <div className="space-y-2 text-left">
              {selected && <p className="break-all text-xs">Analysis input — {selected.file.name}</p>}
              <label className="block text-sm" htmlFor="bp-prompts">Prompts (comma-separated)</label>
              <input id="bp-prompts" value={prompts} onChange={e => setPrompts(e.target.value)} className="w-full px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-transparent" placeholder="liver, tumor" />
              <div className="flex items-center space-x-4 mt-2">
                <label className="flex items-center space-x-2 text-sm">
                  <input type="checkbox" checked={returnHeatmap} onChange={e => setReturnHeatmap(e.target.checked)} />
                  <span>Return heatmap</span>
                </label>
                <label className="flex items-center space-x-2 text-sm">
                  <span>Threshold</span>
                  <input type="number" min={0} max={1} step={0.05} value={threshold} onChange={e => setThreshold(Number(e.target.value))} className="w-20 px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-transparent" />
                </label>
                <label className="flex items-center space-x-2 text-sm">
                  <span>Slice batch</span>
                  <input type="number" min={1} step={1} value={sliceBatchSize ?? ''} onChange={e => setSliceBatchSize(e.target.value ? Number(e.target.value) : undefined)} className="w-16 px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-transparent" />
                </label>
              </div>
              <button disabled={pending || !selected} onClick={onAnalyze} className="w-full px-4 py-3 rounded-md bg-emerald-400 text-[#1b2237] disabled:opacity-50">
                {pending ? 'Analyzing…' : 'Analyze with BioMedParse'}
              </button>
            </div>
          </>
        )}

        {result && (
          <section aria-label="Research results" className="space-y-2 text-left">
            <h3 className="text-sm font-semibold">Research results</h3>
            {result.results.map((item, index) => {
              const mask = item.mask_format === 'png' ? `data:image/png;base64,${item.mask}` : artifactUrl(item.mask_url);
              const heatmap = item.mask_format === 'png'
                ? item.heatmap && `data:image/png;base64,${item.heatmap}`
                : artifactUrl(item.heatmap_url);
              return (
                <div key={index} className="space-y-2 rounded border border-gray-300 p-2 dark:border-gray-700">
                  <p className="font-medium">{item.prompt}</p>
                  <p className="text-xs">
                    {'presence_confidence' in item
                      ? `Presence confidence ${item.presence_confidence.toFixed(2)}`
                      : `Class confidence ${item.classification_confidence.toFixed(2)}`}
                    {' · '}Mask confidence {item.mask_confidence.toFixed(2)}
                  </p>
                  <div className="flex gap-3 text-xs underline">
                    {mask && <a href={mask} download={`mask.${item.mask_format}`}>Download mask</a>}
                    {heatmap && <a href={heatmap} download={`heatmap.${item.mask_format}`}>Download heatmap</a>}
                  </div>
                </div>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
}
