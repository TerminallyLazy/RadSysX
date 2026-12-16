import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountViewport } from '../lib/utils/cornerstoneInit.ts';

function fixture() {
  const views = new Map(), groups = new Map(), links = new Map(), observed = new Set();
  const engine = {
    getViewport: id => views.get(id),
    getViewports: () => [...views.values()],
    enableElement: config => views.set(config.viewportId, config),
    disableElement: id => views.delete(id),
    destroy() { this.destroyed = true; },
  };
  const synchronizer = id => {
    const members = new Set();
    const link = { id, add: item => members.add(item), remove: item => members.delete(item),
      getSourceViewports: () => [...members] };
    links.set(id, link);
    return link;
  };
  const tools = {
    Enums: { MouseBindings: { Primary: 1, Secondary: 2, Wheel: 524288 } },
    ToolGroupManager: {
      createToolGroup(id) {
        const bindings = new Map();
        const group = {
          bindings, addTool() {}, addToolInstance() {}, addViewport() {}, removeViewports() {}, setToolConfiguration() {},
          setToolActive(name, options) { bindings.set(options.bindings[0].mouseButton, name); },
          setToolPassive() { bindings.delete(1); },
          getCurrentActivePrimaryToolName: () => bindings.get(1),
        };
        groups.set(id, group);
        return group;
      },
      destroyToolGroup: id => groups.delete(id),
    },
    SynchronizerManager: { getSynchronizer: id => links.get(id), destroySynchronizer: id => links.delete(id) },
    synchronizers: { createVOISynchronizer: synchronizer, createCameraPositionSynchronizer: synchronizer },
    cancelActiveManipulations() {},
  };
  const classes = Object.fromEntries(['Pan', 'Zoom', 'Brush', 'Length', 'WindowLevel', 'RectangleROI']
    .map(toolName => [toolName, { toolName }]));
  const core = { getRenderingEngine: () => engine, Enums: { ViewportType: { STACK: 'stack' } } };
  const resize = { observe: element => observed.add(element), unobserve: element => observed.delete(element) };
  const mount = (viewportId, type) => mountViewport({ core, tools, classes, resize }, { viewportId, type, element: {} }, true);
  return { mount, engine, groups, links, observed };
}

test('switching tools keeps secondary bindings and independent plane cameras', () => {
  const { mount, engine, groups, links, observed } = fixture();
  const plane = mount('axial', 'orthographic');
  const stack = mount('local', 'stack');
  assert.equal(links.get('research-camera').getSourceViewports().length, 1);
  assert.equal(links.get('research-voi').getSourceViewports().length, 2);
  const { bindings } = groups.get('toolgroup-axial');
  for (const name of ['WindowLevel', 'Pan', 'Zoom', 'Length', 'RectangleROI', null]) {
    plane.activate(name);
    assert.equal(bindings.get(1) ?? null, name);
    assert.equal(bindings.get(2), 'Pan');
    assert.equal(bindings.get(524288), 'Zoom');
  }
  stack.release();
  stack.release();
  assert.equal(links.size, 1);
  assert.equal(engine.getViewports().length, 1);
  assert.equal(observed.size, 1);
  plane.release();
  assert.equal(groups.size + links.size + observed.size, 0);
  assert.equal(engine.destroyed, true);
});

test('failed viewport setup releases its tool group and engine', () => {
  const { mount, engine, groups } = fixture();
  engine.enableElement = () => { throw new Error('unavailable'); };
  assert.throws(() => mount('local', 'stack'), /unavailable/);
  assert.equal(groups.size, 0);
  assert.equal(engine.destroyed, true);
});
