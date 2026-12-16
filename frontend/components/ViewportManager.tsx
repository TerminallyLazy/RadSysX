"use client";

import { useMemo, lazy, Suspense } from 'react';
import { DicomViewer } from './DicomViewer';
import type { LoadedImage } from '@/lib/types';
import { ImageIcon, Loader2, AlertTriangle } from 'lucide-react';
import type { UiToolType } from '@/lib/utils/cornerstoneInit';

// Error boundary fallback component for AdvancedViewer
function AdvancedViewerFallback() {
  return (
    <div className="w-full h-full flex items-center justify-center">
      <div className="flex flex-col items-center gap-2 p-6 max-w-md text-center">
        <AlertTriangle className="h-12 w-12 text-amber-500 mb-2" />
        <h3 className="text-lg font-semibold">3D Viewer Error</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          The 3D viewer could not be loaded. This may be due to browser compatibility issues or missing modules.
        </p>
      </div>
    </div>
  );
}

// Dynamically import the AdvancedViewer to avoid server-side import issues
const AdvancedViewer = lazy(() => 
  import('./AdvancedViewer')
    .then(mod => ({ default: mod.AdvancedViewer }))
    .catch(err => {
      console.error('Failed to load AdvancedViewer:', err);
      return { 
        default: () => {
          return <AdvancedViewerFallback />;
        }
      };
    })
);

// Reuse the centralized UiToolType to ensure type consistency across components
type Tool = UiToolType;

interface ViewportManagerProps {
  loadedImages?: LoadedImage[];
  /**
   * Index of the currently selected image in the stack.  Not used directly here after refactor,
   * but kept for API compatibility with upstream components.
   */
  currentImageIndex: number;
  onActivate?: () => void;
  onToggleExpand?: () => void;
  isActive?: boolean;
  isExpanded?: boolean;
  viewportType: 'AXIAL' | 'SAGITTAL' | 'CORONAL' | 'VOLUME_3D';
  activeTool?: Tool;
  // Props for sync logic
  loadSignal: boolean;
  onReady: (viewportId: string, ready?: boolean) => void;
  viewportId: string;
}

export function ViewportManager({
  loadedImages,
  onActivate,
  onToggleExpand,
  isActive,
  isExpanded,
  viewportType,
  activeTool,
  // Props for sync logic
  loadSignal,
  onReady,
  viewportId,
}: ViewportManagerProps) {
  const imageIds = useMemo(() => loadedImages?.map(image => image.imageId), [loadedImages]);
  if (!imageIds?.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-gray-100 dark:bg-gray-800">
        <ImageIcon className="h-12 w-12 text-gray-400 dark:text-gray-500" />
        <p className="text-sm text-gray-500 dark:text-gray-400">No image selected</p>
        <p className="text-xs text-gray-500 dark:text-gray-400">Load a series to view images in this viewport.</p>
      </div>
    );
  }
  if (viewportType === 'VOLUME_3D') {
    return (
      <Suspense key={imageIds[0]} fallback={<Loader2 role="status" aria-label="Loading 3D viewer" className="animate-spin" />}>
        <AdvancedViewer
          imageIds={imageIds}
          activeTool={activeTool}
          loadSignal={loadSignal}
          onReady={onReady}
          viewportIdPrefix={viewportId}
        />
      </Suspense>
    );
  }
  return (
    <DicomViewer
      key={imageIds[0]}
      imageIds={imageIds}
      viewportType={viewportType}
      isActive={isActive}
      isExpanded={isExpanded}
      onActivate={onActivate}
      onToggleExpand={onToggleExpand}
      activeTool={activeTool}
      loadSignal={loadSignal}
      onReady={onReady}
      viewportId={viewportId}
    />
  );
}
