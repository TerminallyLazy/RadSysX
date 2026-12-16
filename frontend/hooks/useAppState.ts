import { useState, useRef, useMemo, useEffect } from 'react';
import type { C3DToolName, ViewportLayout } from '@/lib/types/app';
import { cleanupImageSeries } from '@/lib/services/imageUploadService';
import type { LoadedImage } from '@/lib/types';
import type { UiToolType } from '@/lib/utils/cornerstoneInit';

export function useAppState() {
  // UI State
  const [showMediaControls, setShowMediaControls] = useState(true);
  const [isEventLogDetached, setIsEventLogDetached] = useState(false);
  const [layout, setLayout] = useState<ViewportLayout>("2x2");
  // Remember the last non-1x1 grid layout so we can restore it when collapsing
  const [lastGridLayout, setLastGridLayout] = useState<Exclude<ViewportLayout, '1x1'>>("2x2");
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(false);
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [expandedViewportId, setExpandedViewportId] = useState<string | null>(null);
  const [activeViewportId, setActiveViewportId] = useState<string>('CT_AXIAL_1');
  const [activeTool, setActiveTool] = useState<C3DToolName>('Pan');
  const [isRadSysXModalOpen, setIsRadSysXModalOpen] = useState(false);

  // Image State
  const [loadedImages, setLoadedImages] = useState<LoadedImage[]>([]);
  const [isSeriesLoaded, setIsSeriesLoaded] = useState(false);

  // Layout & Sync State
  const [readyViewportIds, setReadyViewportIds] = useState(new Set<string>());
  const csImageIds = useMemo(() => loadedImages.map(image => image.imageId), [loadedImages]);

  // Viewport Refs
  const viewportRef1 = useRef<HTMLDivElement>(null);
  const viewportRef2 = useRef<HTMLDivElement>(null);
  const viewportRef3 = useRef<HTMLDivElement>(null);
  const viewportRef4 = useRef<HTMLDivElement>(null);
  const viewportRefs = useMemo(() => [viewportRef1, viewportRef2, viewportRef3, viewportRef4], []);

  // Viewport grid configuration
  const viewportGridConfig = useMemo(() => {
    switch (layout) {
      case '1x1': return { rows: 1, cols: 1 };
      case '2x2': return { rows: 2, cols: 2 };
      case '3x3': return { rows: 3, cols: 3 };
      default: return { rows: 1, cols: 1 };
    }
  }, [layout]);
  
  const expectedViewportIds = useMemo(() => {
    switch (layout) {
      case '1x1':
        return new Set<string>([expandedViewportId ?? 'CT_AXIAL_1']);
      case '2x2':
      case '3x3':
        return new Set<string>([
          'CT_AXIAL_1',
          'CT_SAGITTAL_1',
          'CT_CORONAL_1',
        ]);
      default:
        return new Set<string>();
    }
  }, [expandedViewportId, layout]);

  const expectedViewportCount = expectedViewportIds.size;
  const loadSignal = isSeriesLoaded && csImageIds.length > 0 &&
    [...expectedViewportIds].every(id => readyViewportIds.has(id));

  const convertToUiTool = (tool: C3DToolName): UiToolType => tool;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => () => cleanupImageSeries(loadedImages), [loadedImages]);

  // Event handlers
  const handleThemeChange = (newTheme: 'light' | 'dark') => setTheme(newTheme);

  const handleLayoutChange = (newLayout: ViewportLayout) => {
    // When switching to 1x1, preserve which grid layout we came from and keep/assign expanded viewport
    if (newLayout === '1x1') {
      if (layout !== '1x1') {
        setLastGridLayout(layout);
      }
      setLayout('1x1');
      setExpandedViewportId(prev => prev ?? 'CT_AXIAL_1');
      setActiveViewportId(prev => prev ?? 'CT_AXIAL_1');
      return;
    }
    // Switching to a grid layout cancels expansion and records the new grid as lastGridLayout
    setLastGridLayout(newLayout);
    setExpandedViewportId(null);
    setLayout(newLayout);
  };

  const handleViewportReady = (viewportId: string, ready = true) => {
    setReadyViewportIds(prev => {
      if (prev.has(viewportId) === ready) return prev;
      const next = new Set(prev);
      if (ready) next.add(viewportId);
      else next.delete(viewportId);
      return next;
    });
  };

  const handleFullscreenToggle = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  };

  const handleViewportExpandToggle = (viewportId: string | null) => {
    if (viewportId) {
      // Enter expanded: remember the current grid, then go 1x1 on the selected viewport
      if (layout !== '1x1') {
        setLastGridLayout(layout);
      }
      setExpandedViewportId(viewportId);
      setActiveViewportId(viewportId);
      setLayout('1x1');
    } else {
      // Exit expanded: restore the last grid layout
      setExpandedViewportId(null);
      setLayout(lastGridLayout);
    }
  };

  const handleViewportActivated = (viewportId: string) => {
    setActiveViewportId(viewportId);
    if (typeof document !== 'undefined') {
      document.body.setAttribute('data-active-viewport', viewportId);
    }
  };

  return {
    // UI State
    showMediaControls,
    setShowMediaControls,
    isEventLogDetached,
    setIsEventLogDetached,
    layout,
    setLayout,
    lastGridLayout,
    setLastGridLayout,
    leftPanelCollapsed,
    setLeftPanelCollapsed,
    rightPanelCollapsed,
    setRightPanelCollapsed,
    theme,
    setTheme,
    expandedViewportId,
    setExpandedViewportId,
    activeViewportId,
    setActiveViewportId,
    activeTool,
    setActiveTool,
    isRadSysXModalOpen,
    setIsRadSysXModalOpen,

    // Image State
    csImageIds,
    loadedImages,
    setLoadedImages,
    isSeriesLoaded,
    setIsSeriesLoaded,

    // Layout Sync State & Handlers
    loadSignal,
    handleViewportReady,
    expectedViewportCount,

    // Refs and utilities
    viewportRefs,
    convertToUiTool,
    viewportGridConfig,

    // Event handlers
    handleThemeChange,
    handleLayoutChange,
    handleFullscreenToggle,
    handleViewportExpandToggle,
    handleViewportActivated,
  };
} 