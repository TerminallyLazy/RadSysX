import type { Types } from '@cornerstonejs/core';
import type { C3DToolName } from '@/lib/types/app';

export type UiToolType = C3DToolName | 'Bidirectional' | 'SphereBrush';

async function initialize() {
  const [core, tools, loader] = await Promise.all([
    import('@cornerstonejs/core'),
    import('@cornerstonejs/tools'),
    import('@cornerstonejs/dicom-image-loader'),
  ]);
  core.init();
  tools.init();
  loader.init();

  const classes = {
    Pan: tools.PanTool,
    Zoom: tools.ZoomTool,
    WindowLevel: tools.WindowLevelTool,
    StackScroll: tools.StackScrollTool,
    Length: tools.LengthTool,
    Probe: tools.ProbeTool,
    RectangleROI: tools.RectangleROITool,
    EllipticalROI: tools.EllipticalROITool,
    Bidirectional: tools.BidirectionalTool,
    Angle: tools.AngleTool,
    Brush: tools.BrushTool,
    CircleScissor: tools.CircleScissorsTool,
    RectangleScissor: tools.RectangleScissorsTool,
  };
  Object.values(classes).forEach(tool => tools.addTool(tool));
  // One observer batches all grid changes into a single resize of the shared engine.
  const resize = new ResizeObserver(() => core.getRenderingEngine(engineId)?.resize());
  return { core, tools, classes, resize };
}

let pending: ReturnType<typeof initialize> | undefined;

export function getCornerstone() {
  if (typeof window === 'undefined') throw new Error('Imaging requires a browser.');
  return pending ??= initialize().catch(error => {
    pending = undefined;
    throw error;
  });
}

const engineId = 'defaultRenderingEngine';

export function mountViewport(
  { core, tools, classes, resize }: Awaited<ReturnType<typeof initialize>>,
  config: Types.PublicViewportInput,
  sync: boolean,
) {
  const engine = core.getRenderingEngine(engineId) ?? new core.RenderingEngine(engineId);
  const { viewportId, element } = config;
  const groupId = `toolgroup-${viewportId}`;
  if (engine.getViewport(viewportId)) throw new Error('Viewport is already mounted.');
  const group = tools.ToolGroupManager.createToolGroup(groupId);
  if (!group) throw new Error('Tool group is already mounted.');
  const binding = { renderingEngineId: engineId, viewportId };
  const synchronizers: InstanceType<typeof tools.Synchronizer>[] = [];
  const { Primary, Secondary, Wheel } = tools.Enums.MouseBindings;
  let released = false;

  const release = () => {
    if (released) return;
    released = true;
    resize.unobserve(element);
    for (const synchronizer of synchronizers) {
      synchronizer.remove(binding);
      if (!synchronizer.getSourceViewports().length) tools.SynchronizerManager.destroySynchronizer(synchronizer.id);
    }
    group.removeViewports(engineId, viewportId);
    tools.ToolGroupManager.destroyToolGroup(groupId);
    if (engine.getViewport(viewportId)) engine.disableElement(viewportId);
    if (!engine.getViewports().length) engine.destroy();
  };

  try {
    engine.enableElement(config);
    resize.observe(element);
    const viewport = engine.getViewport(viewportId);
    for (const tool of Object.values(classes)) group.addTool(tool.toolName);
    group.addToolInstance('SphereBrush', classes.Brush.toolName, { activeStrategy: 'FILL_INSIDE_SPHERE' });
    group.addViewport(viewportId, engineId);
    group.setToolConfiguration(classes.Zoom.toolName, { pan: false });
    group.setToolActive(classes.Pan.toolName, { bindings: [{ mouseButton: Secondary }] });
    group.setToolActive(classes.Zoom.toolName, { bindings: [{ mouseButton: Wheel }] });

    if (sync) {
      const { getSynchronizer } = tools.SynchronizerManager;
      const { createVOISynchronizer, createCameraPositionSynchronizer } = tools.synchronizers;
      synchronizers.push(getSynchronizer('research-voi') ??
        createVOISynchronizer('research-voi', { syncColormap: true, syncInvertState: true }));
      // Sharing a camera between orthogonal planes would collapse them onto one orientation.
      if (config.type === core.Enums.ViewportType.STACK) {
        synchronizers.push(getSynchronizer('research-camera') ?? createCameraPositionSynchronizer('research-camera'));
      }
      synchronizers.forEach(synchronizer => synchronizer.add(binding));
    }

    const activate = (tool: UiToolType) => {
      if (released) return;
      const name = tool === 'SphereBrush' ? tool : tool && classes[tool].toolName;
      const previous = group.getCurrentActivePrimaryToolName();
      if (previous === name) return;
      if (previous) {
        tools.cancelActiveManipulations(element);
        group.setToolPassive(previous);
      }
      if (name) group.setToolActive(name, { bindings: [{ mouseButton: Primary }] });
    };
    return { viewport, activate, release, get released() { return released; } };
  } catch (error) {
    release();
    throw error;
  }
}
