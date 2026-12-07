// Interactive canvas tool engine for Easy Wall 2.0.
// Manages shape drawing, wall editing, live PIXI cursor previews, Shift+Wheel door sizing,
// cross-layer ghosting, and guarantees normal mouse-wheel ALWAYS remains Foundry canvas zoom.

import {
  buildPresetWallData,
  buildDoorCarveWallData,
  getPresetMeta,
  getDoorCarveMeta,
  syncWallPalettePreset,
  getViewedLevelIds
} from './presets.js';
import {
  generateRectangleSegments,
  generateEllipseSegments,
  generateArcSegments,
  generateQuadBezierSegments,
  generateCubicBezierSegments,
  generatePolygonSegments,
  generateSplineSegments,
  simplifyFreehandSegments,
  convertDrawingToWallSegments,
  projectPointOntoSegment,
  doesSegmentIntersectCircle,
  computeSplitWall,
  computeDoorCarve,
  computeCollinearMerges,
  findWallGaps
} from './geometry.js';

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';
const ACCENT_HEX = 0xc084fc;
const PREVIEW_CYAN = 0x38bdf8;
const PREVIEW_WARN = 0xf59e0b;

const CUSTOM_TOOLS = new Set([
  'ellipse', 'rectangle', 'arc', 'freehand',
  'quadBezier', 'cubicBezier', 'polygon', 'spline',
  'split', 'doorWindow', 'retype', 'paint',
  'merge', 'fillGaps', 'copyProps'
]);

const listeners = new Set();

export const wallToolState = {
  activeTool: null, // null = native Foundry tool ('select' | 'wall'), or one of CUSTOM_TOOLS
  activePreset: 'normal',
  oneWay: 'both', // 'both' | 'left' | 'right'
  // Drawing tool parameters
  ellipseSegments: 16,
  arcSegments: 12,
  bezierSegments: 14,
  polygonSides: 6,
  splineSegments: 8,
  freehandTolerance: 14,
  // Editing tool parameters
  doorType: 'door', // 'door' | 'window' | 'openable' | 'secret'
  doorWidthGrid: 1.0, // adjusted in 0.25 grid-unit increments (Shift + Wheel or -/+)
  paintBrushPx: 60,
  gapTolerancePx: 20,
  // Callbacks injected by easy-wall.js orchestrator
  hooks: {
    findClosestEndpoint: null,
    isEndpointSnapEnabled: () => true,
    isSplitAtTJunctionEnabled: () => true,
    isCrossLayerEnabled: () => false
  }
};

// Runtime interaction state
let overlayContainer = null;
let previewGraphics = null;
let cursorLabel = null;
let flashTimeout = null;
let eventsAttached = false;
let session = null; // active drag/multi-click session data
let onCopyPropsCallback = null;
let crossLayerSavedState = null;

export function subscribeWallToolState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyWallToolState() {
  if (session?.staged || (wallToolState.activeTool === 'spline' && session?.points?.length >= 2)) {
    renderLivePreview(null);
  }
  for (const fn of listeners) {
    try { fn(wallToolState); } catch (err) { console.error(err); }
  }
}

export function hasStagedShape() {
  if (!session) return false;
  if (session.staged) return true;
  if (wallToolState.activeTool === 'spline' && session.points?.length >= 2) return true;
  return false;
}

function getStagedSegmentsAndHandles(staged) {
  if (!staged) return { segments: [], handles: [], badge: '' };
  const t = staged.tool;
  if (t === 'ellipse') {
    const segments = generateEllipseSegments(staged.start, staged.end, {
      segments: wallToolState.ellipseSegments,
      lockCircle: staged.lockCircle,
      fromCenter: staged.fromCenter
    });
    return {
      segments,
      handles: [staged.start, staged.end],
      badge: `${wallToolState.ellipseSegments} seg · DblClick / Enter`
    };
  }
  if (t === 'rectangle') {
    const segments = generateRectangleSegments(staged.start, staged.end, {
      lockSquare: staged.lockSquare,
      fromCenter: staged.fromCenter
    });
    return {
      segments,
      handles: [staged.start, staged.end],
      badge: '4 walls · DblClick / Enter'
    };
  }
  if (t === 'polygon') {
    const segments = generatePolygonSegments(staged.start, staged.end, {
      sides: wallToolState.polygonSides,
      snapAngle15: staged.snapAngle15
    });
    return {
      segments,
      handles: [staged.start, staged.end],
      badge: `${wallToolState.polygonSides} sides · DblClick / Enter`
    };
  }
  if (t === 'arc') {
    const [p0, p1, bend] = staged.points;
    const segments = generateArcSegments(p0, p1, bend, { segments: wallToolState.arcSegments });
    return {
      segments,
      handles: [p0, p1, bend],
      badge: `${wallToolState.arcSegments} seg · DblClick / Enter`
    };
  }
  if (t === 'quadBezier') {
    const [p0, p1, ctrl] = staged.points;
    const segments = generateQuadBezierSegments(p0, p1, ctrl, { segments: wallToolState.bezierSegments });
    return {
      segments,
      handles: [p0, p1, ctrl],
      badge: `${wallToolState.bezierSegments} seg · DblClick / Enter`
    };
  }
  if (t === 'cubicBezier') {
    const [p0, p1, c1, c2] = staged.points;
    const segments = generateCubicBezierSegments(p0, p1, c1, c2, { segments: wallToolState.bezierSegments });
    return {
      segments,
      handles: [p0, p1, c1, c2],
      badge: `${wallToolState.bezierSegments} seg · DblClick / Enter`
    };
  }
  if (t === 'freehand') {
    const segments = simplifyFreehandSegments(staged.points, { tolerance: wallToolState.freehandTolerance });
    return {
      segments,
      handles: [],
      rawPoints: staged.points,
      badge: `${segments.length} seg · DblClick / Enter`
    };
  }
  return { segments: [], handles: [], badge: '' };
}

export async function commitStagedShape() {
  if (!session) return [];
  if (wallToolState.activeTool === 'spline' && session.points?.length >= 2) {
    const segs = generateSplineSegments(session.points, { segmentsPerSpan: wallToolState.splineSegments });
    session.points = [];
    clearPreview();
    notifyWallToolState();
    return createWallsFromSegments(segs);
  }
  if (!session.staged) return [];
  const { segments } = getStagedSegmentsAndHandles(session.staged);
  session.staged = null;
  session.draggingHandle = -1;
  session.lastStagedClickAt = 0;
  clearPreview();
  notifyWallToolState();
  if (segments.length === 0) return [];
  return createWallsFromSegments(segments);
}

export function discardStagedShape() {
  if (!session) return;
  session.staged = null;
  session.points = [];
  session.dragStart = null;
  session.draggingHandle = -1;
  session.lastStagedClickAt = 0;
  clearPreview();
  notifyWallToolState();
}

export function setToolHooks(hooks) {
  Object.assign(wallToolState.hooks, hooks);
}

/* -------------------------------------------- */
/*  Coordinate & Snap Helpers                   */
/* -------------------------------------------- */

function getGridSize() {
  return canvas?.dimensions?.size || canvas?.scene?.grid?.size || 100;
}

function getZoomScale() {
  return Math.max(0.1, canvas?.stage?.scale?.x || 1);
}

function screenToWorld(clientX, clientY) {
  const view = canvas?.app?.view;
  if (!view || !canvas?.stage?.worldTransform) return null;
  const rect = view.getBoundingClientRect();
  return canvas.stage.worldTransform.applyInverse({
    x: clientX - rect.left,
    y: clientY - rect.top
  });
}

function getSnappedPoint(worldPt, ev) {
  if (!worldPt) return null;
  const noSnap = Boolean(ev?.shiftKey);
  const bypassEndpoint = Boolean(ev?.altKey);

  // Endpoint Auto-Snap takes priority when close to an existing wall vertex
  if (!bypassEndpoint && wallToolState.hooks.isEndpointSnapEnabled?.() && wallToolState.hooks.findClosestEndpoint) {
    const hit = wallToolState.hooks.findClosestEndpoint(worldPt);
    if (hit) return { x: hit.x, y: hit.y, snappedEndpoint: true };
  }

  if (!noSnap && canvas?.walls && typeof canvas.walls._getWallEndpointCoordinates === 'function') {
    const [sx, sy] = canvas.walls._getWallEndpointCoordinates(worldPt, { snap: true });
    return { x: sx, y: sy, snappedEndpoint: false };
  }

  return { x: Math.round(worldPt.x), y: Math.round(worldPt.y), snappedEndpoint: false };
}

function getViewedWalls() {
  if (!canvas?.walls?.placeables) return [];
  return canvas.walls.placeables.filter(w => w && !w.destroyed && w.document?.viewed !== false);
}

function findClosestWallToPoint(pt, maxDistWorld) {
  let best = null;
  for (const wall of getViewedWalls()) {
    const c = wall.document?.c;
    if (!Array.isArray(c) || c.length !== 4) continue;
    const proj = projectPointOntoSegment(pt, c);
    if (proj.dist <= maxDistWorld && (!best || proj.dist < best.proj.dist)) {
      best = { wall, proj };
    }
  }
  return best;
}

/* -------------------------------------------- */
/*  PIXI Overlay & Visual Previews              */
/* -------------------------------------------- */

function ensureOverlay() {
  if (overlayContainer && !overlayContainer.destroyed && overlayContainer.parent) return overlayContainer;
  const parent = canvas?.controls ?? canvas?.stage;
  if (!parent || typeof PIXI === 'undefined') return null;

  const container = new PIXI.Container();
  container.eventMode = 'none';
  container.interactiveChildren = false;
  container.zIndex = 99985;
  parent.sortableChildren = true;
  parent.addChild(container);

  const g = new PIXI.Graphics();
  container.addChild(g);

  overlayContainer = container;
  previewGraphics = g;
  cursorLabel = null;
  return container;
}

function setCursorBadge(text, x, y) {
  ensureOverlay();
  if (!overlayContainer || typeof PIXI === 'undefined') return;
  if (!text) {
    if (cursorLabel) cursorLabel.visible = false;
    return;
  }
  const scale = getZoomScale();
  if (!cursorLabel || cursorLabel.destroyed) {
    const TextClass = foundry?.canvas?.containers?.PreciseText ?? PIXI.Text;
    cursorLabel = new TextClass(text, {
      fontFamily: 'Signika, sans-serif',
      fontSize: 13,
      fontWeight: 'bold',
      fill: '#ffffff',
      stroke: '#0b0d14',
      strokeThickness: 4,
      dropShadow: false
    });
    cursorLabel.anchor?.set?.(0.5, 1);
    overlayContainer.addChild(cursorLabel);
  }
  cursorLabel.text = text;
  cursorLabel.scale.set(1 / scale);
  cursorLabel.position.set(x, y - (14 / scale));
  cursorLabel.visible = true;
}

export function clearPreview() {
  if (previewGraphics && !previewGraphics.destroyed) previewGraphics.clear();
  if (cursorLabel && !cursorLabel.destroyed) cursorLabel.visible = false;
}

export function destroyToolOverlay() {
  clearTimeout(flashTimeout);
  flashTimeout = null;
  if (overlayContainer && !overlayContainer.destroyed) {
    overlayContainer.parent?.removeChild(overlayContainer);
    overlayContainer.destroy({ children: true });
  }
  overlayContainer = null;
  previewGraphics = null;
  cursorLabel = null;
}

function drawPreviewSegments(segments, color = ACCENT_HEX, { showVertices = true, alpha = 0.95 } = {}) {
  ensureOverlay();
  if (!previewGraphics) return;
  const scale = getZoomScale();
  const outerW = 6 / scale;
  const innerW = 3 / scale;
  const ptR = 4 / scale;

  for (const [x0, y0, x1, y1] of segments) {
    previewGraphics.lineStyle(outerW, 0x000000, 0.55);
    previewGraphics.moveTo(x0, y0);
    previewGraphics.lineTo(x1, y1);
    previewGraphics.lineStyle(innerW, color, alpha);
    previewGraphics.moveTo(x0, y0);
    previewGraphics.lineTo(x1, y1);
  }

  if (showVertices) {
    previewGraphics.lineStyle(1.5 / scale, 0x000000, 0.8);
    previewGraphics.beginFill(0xffffff, 0.95);
    for (const [x0, y0, x1, y1] of segments) {
      previewGraphics.drawCircle(x0, y0, ptR);
      previewGraphics.drawCircle(x1, y1, ptR);
    }
    previewGraphics.endFill();
  }
}

function drawControlHandle(pt, color = PREVIEW_CYAN, radiusPx = 7) {
  ensureOverlay();
  if (!previewGraphics || !pt) return;
  const scale = getZoomScale();
  const r = radiusPx / scale;
  previewGraphics.lineStyle(2.5 / scale, 0x000000, 0.85);
  previewGraphics.beginFill(color, 0.95);
  previewGraphics.drawCircle(pt.x, pt.y, r);
  previewGraphics.endFill();
}

export function flashCanvasPoint(x, y, wallCoords = null) {
  ensureOverlay();
  clearPreview();
  if (!previewGraphics) return;
  const scale = getZoomScale();
  if (Array.isArray(wallCoords) && wallCoords.length === 4) {
    drawPreviewSegments([wallCoords], PREVIEW_WARN, { showVertices: true });
  }
  previewGraphics.lineStyle(3 / scale, PREVIEW_WARN, 1.0);
  previewGraphics.beginFill(PREVIEW_WARN, 0.18);
  previewGraphics.drawCircle(x, y, 22 / scale);
  previewGraphics.endFill();

  clearTimeout(flashTimeout);
  flashTimeout = setTimeout(() => {
    if (!wallToolState.activeTool) clearPreview();
  }, 1600);
}

/* -------------------------------------------- */
/*  Wall Document Creation / Mutation Helpers   */
/* -------------------------------------------- */

async function createWallsFromSegments(segments, presetOverride = null) {
  if (!canvas?.scene || !Array.isArray(segments) || segments.length === 0) return [];
  const baseData = presetOverride ?? buildPresetWallData(wallToolState.activePreset, {
    oneWay: wallToolState.oneWay,
    scene: canvas.scene
  });
  const levels = getViewedLevelIds();

  const docs = segments.map(c => {
    const entry = foundry.utils.deepClone(baseData);
    entry.c = c;
    if (levels) entry.levels = levels;
    return entry;
  });

  const created = await canvas.scene.createEmbeddedDocuments('Wall', docs);
  if (created?.length) {
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.WallsCreated', { count: created.length }));
  }
  return created;
}

export async function applyPresetSelection(presetId, { applyToSelected = true } = {}) {
  wallToolState.activePreset = presetId;
  await syncWallPalettePreset(presetId, wallToolState.oneWay);

  // Like Wayfinder: clicking a preset while walls are selected in Select mode immediately retypes them!
  const controlled = canvas?.walls?.controlled ?? [];
  if (applyToSelected && !wallToolState.activeTool && controlled.length > 0 && canvas?.scene) {
    const data = buildPresetWallData(presetId, { oneWay: wallToolState.oneWay, scene: canvas.scene });
    const updates = controlled.map(w => ({ _id: w.id, ...foundry.utils.deepClone(data) }));
    await canvas.scene.updateEmbeddedDocuments('Wall', updates);
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.WallsRetyped', { count: updates.length }));
  }

  notifyWallToolState();
}

export async function setOneWayMode(mode, { applyToSelected = true } = {}) {
  wallToolState.oneWay = ['both', 'left', 'right'].includes(mode) ? mode : 'both';
  await syncWallPalettePreset(wallToolState.activePreset, wallToolState.oneWay);

  const controlled = canvas?.walls?.controlled ?? [];
  if (applyToSelected && !wallToolState.activeTool && controlled.length > 0 && canvas?.scene) {
    const dir = buildPresetWallData(wallToolState.activePreset, { oneWay: wallToolState.oneWay }).dir;
    const updates = controlled.map(w => ({ _id: w.id, dir }));
    await canvas.scene.updateEmbeddedDocuments('Wall', updates);
  }

  notifyWallToolState();
}

export function cycleOneWayMode() {
  const next = wallToolState.oneWay === 'both'
    ? 'left'
    : (wallToolState.oneWay === 'left' ? 'right' : 'both');
  return setOneWayMode(next);
}

/* -------------------------------------------- */
/*  Extra Utilities (Drawings->Walls, Merge, Gaps) */
/* -------------------------------------------- */

export async function convertSelectedDrawingsToWalls() {
  if (!canvas?.scene) return 0;
  const selected = (canvas.drawings?.controlled ?? []).map(d => d.document).filter(Boolean);
  if (selected.length === 0) {
    ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.NoDrawingsSelected'));
    return 0;
  }

  const allSegs = [];
  let skipped = 0;
  for (const doc of selected) {
    const segs = convertDrawingToWallSegments(doc, {
      curveSegments: wallToolState.ellipseSegments,
      freehandTolerance: wallToolState.freehandTolerance
    });
    if (segs.length === 0) skipped++;
    else allSegs.push(...segs);
  }

  if (allSegs.length === 0) {
    ui.notifications.warn(game.i18n.format('EASYWALL.Notify.DrawingsSkipped', { count: skipped }));
    return 0;
  }

  await createWallsFromSegments(allSegs);
  if (skipped > 0) {
    ui.notifications.warn(game.i18n.format('EASYWALL.Notify.DrawingsSkipped', { count: skipped }));
  }
  return allSegs.length;
}

export async function mergeWallsByIds(wallIds) {
  if (!canvas?.scene) return 0;
  const docs = [];
  for (const id of wallIds) {
    const doc = canvas.scene.walls?.get(id);
    if (doc) {
      docs.push({
        id: doc.id,
        c: [...doc.c],
        move: doc.move,
        sight: doc.sight,
        light: doc.light,
        sound: doc.sound,
        dir: doc.dir,
        door: doc.door,
        ds: doc.ds,
        threshold: doc.threshold
      });
    }
  }
  if (docs.length < 2) {
    ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.MergeNeedTwo'));
    return 0;
  }

  const res = computeCollinearMerges(docs);
  if (res.mergedRuns === 0) {
    ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.MergeNoRuns'));
    return 0;
  }

  if (res.updates.length > 0) {
    await canvas.scene.updateEmbeddedDocuments('Wall', res.updates);
  }
  if (res.deleteIds.length > 0) {
    await canvas.scene.deleteEmbeddedDocuments('Wall', res.deleteIds);
  }
  ui.notifications.info(game.i18n.format('EASYWALL.Notify.WallsMerged', {
    removed: res.deleteIds.length + res.updates.length,
    kept: res.updates.length
  }));
  return res.mergedRuns;
}

export async function weldSingleGap(gap) {
  if (!canvas?.scene || !gap) return false;
  const fromDoc = canvas.scene.walls?.get(gap.fromWallId);
  if (!fromDoc) return false;

  const newC = [...fromDoc.c];
  if (gap.fromEndIdx === 0) {
    newC[0] = Math.round(gap.toPt.x);
    newC[1] = Math.round(gap.toPt.y);
  } else {
    newC[2] = Math.round(gap.toPt.x);
    newC[3] = Math.round(gap.toPt.y);
  }

  const updates = [{ _id: fromDoc.id, c: newC }];
  const creates = [];

  if (gap.kind === 'tjunction' && wallToolState.hooks.isSplitAtTJunctionEnabled?.()) {
    const targetDoc = canvas.scene.walls?.get(gap.toWallId);
    if (targetDoc) {
      const split = computeSplitWall(targetDoc.c, gap.toPt);
      if (split) {
        updates.push({ _id: targetDoc.id, c: split[0] });
        const clone = targetDoc.toObject();
        delete clone._id;
        clone.c = split[1];
        creates.push(clone);
      }
    }
  }

  await canvas.scene.updateEmbeddedDocuments('Wall', updates);
  if (creates.length > 0) {
    await canvas.scene.createEmbeddedDocuments('Wall', creates);
  }
  return true;
}

export async function fillAllSceneGaps(tolerancePx = wallToolState.gapTolerancePx) {
  if (!canvas?.scene) return 0;
  const splitTJunctions = Boolean(wallToolState.hooks.isSplitAtTJunctionEnabled?.());
  let closed = 0;

  // Iterate safely so each weld re-evaluates fresh coordinates
  for (let pass = 0; pass < 100; pass++) {
    const walls = getViewedWalls().map(w => ({ id: w.id, c: [...w.document.c] }));
    const gaps = findWallGaps(walls, { tolerancePx, splitTJunctions });
    if (gaps.length === 0) break;
    const ok = await weldSingleGap(gaps[0]);
    if (!ok) break;
    closed++;
  }

  if (closed === 0) {
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.NoGaps', { dist: tolerancePx }));
  } else {
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.GapsClosed', { count: closed }));
  }
  if (wallToolState.activeTool === 'fillGaps') renderFillGapsOverlay();
  return closed;
}

/* -------------------------------------------- */
/*  Show Other Layers (Lights & Sounds Ghost)   */
/* -------------------------------------------- */

export function applyCrossLayerGhosting(enabled) {
  if (!canvas?.ready) return;
  const onWallsLayer = canvas.activeLayer === canvas.walls;
  const shouldGhost = Boolean(enabled) && onWallsLayer;

  const layers = [canvas.lighting, canvas.sounds].filter(Boolean);
  if (shouldGhost) {
    if (!crossLayerSavedState) {
      crossLayerSavedState = new Map();
      for (const layer of layers) {
        crossLayerSavedState.set(layer, {
          visible: layer.visible,
          alpha: layer.alpha,
          interactiveChildren: layer.interactiveChildren
        });
      }
    }
    for (const layer of layers) {
      layer.visible = true;
      layer.alpha = 0.5;
      layer.interactiveChildren = false;
      for (const obj of layer.placeables ?? []) {
        if (obj?.controlIcon) obj.controlIcon.visible = true;
      }
    }
  } else if (crossLayerSavedState) {
    for (const [layer, saved] of crossLayerSavedState.entries()) {
      if (!layer || layer.destroyed) continue;
      if (canvas.activeLayer !== layer) {
        layer.visible = saved.visible;
        layer.alpha = saved.alpha;
        layer.interactiveChildren = saved.interactiveChildren;
      } else {
        layer.alpha = 1;
        layer.interactiveChildren = true;
      }
    }
    crossLayerSavedState = null;
  }
}

/* -------------------------------------------- */
/*  Tool Activation & Event Capture             */
/* -------------------------------------------- */

function setCanvasCursor(cursor) {
  const view = canvas?.app?.view;
  if (view) view.style.cursor = cursor || '';
}

export function activateCustomTool(toolId, { copyPropsCallback = null } = {}) {
  // Null or native tools ('select' | 'wall') return control cleanly to Foundry WallsLayer
  if (!toolId || !CUSTOM_TOOLS.has(toolId)) {
    deactivateCustomTool();
    if (toolId === 'select' || toolId === 'wall') {
      if (ui?.controls?.control?.name === 'walls') {
        ui.controls.activate({ tool: toolId });
      }
    }
    return;
  }

  // Cancel any active Foundry wall drag
  if (canvas?.currentMouseManager) {
    canvas.currentMouseManager.interactionData.cancelled = true;
    canvas.currentMouseManager.cancel();
  }

  // Ensure we're on the Walls layer with native Select neutral
  if (ui?.controls?.control?.name !== 'walls') {
    ui?.controls?.activate({ control: 'walls', tool: 'select' });
  } else if (ui?.controls?.tool?.name !== 'select') {
    ui?.controls?.activate({ tool: 'select' });
  }

  wallToolState.activeTool = toolId;
  onCopyPropsCallback = copyPropsCallback;
  session = {
    step: 0,
    points: [],
    dragStart: null,
    dragCurrent: null,
    staged: null,
    draggingHandle: -1,
    lastStagedClickAt: 0,
    lastStagedClickScreen: null,
    lastMouseWorld: null,
    paintedIds: new Set(),
    mergePickedIds: new Set((canvas?.walls?.controlled ?? []).map(w => w.id))
  };

  attachCanvasEvents();
  clearPreview();
  setCanvasCursor(toolId === 'paint' ? 'none' : 'crosshair');

  if (toolId === 'fillGaps') renderFillGapsOverlay();
  if (toolId === 'merge') renderMergeOverlay();

  notifyWallToolState();
}

export function deactivateCustomTool() {
  const hadTool = Boolean(wallToolState.activeTool);
  wallToolState.activeTool = null;
  onCopyPropsCallback = null;
  session = null;
  detachCanvasEvents();
  clearPreview();
  setCanvasCursor('');
  if (hadTool) notifyWallToolState();
}

export function commitActiveMerge() {
  if (wallToolState.activeTool !== 'merge' || !session) return;
  const ids = Array.from(session.mergePickedIds);
  session.mergePickedIds.clear();
  clearPreview();
  return mergeWallsByIds(ids);
}

/* -------------------------------------------- */
/*  Static Overlays for Fill Gaps & Merge       */
/* -------------------------------------------- */

export function renderFillGapsOverlay(hoverWorld = null) {
  clearPreview();
  ensureOverlay();
  if (!previewGraphics) return;

  const walls = getViewedWalls().map(w => ({ id: w.id, c: [...w.document.c] }));
  const gaps = findWallGaps(walls, {
    tolerancePx: wallToolState.gapTolerancePx,
    splitTJunctions: Boolean(wallToolState.hooks.isSplitAtTJunctionEnabled?.())
  });
  if (session) session.cachedGaps = gaps;

  const scale = getZoomScale();
  const hoverRadius = 24 / scale;
  let hoveredGap = null;

  for (const gap of gaps) {
    const mx = (gap.fromPt.x + gap.toPt.x) / 2;
    const my = (gap.fromPt.y + gap.toPt.y) / 2;
    const isHover = hoverWorld && Math.hypot(hoverWorld.x - mx, hoverWorld.y - my) <= hoverRadius;
    if (isHover && !hoveredGap) hoveredGap = gap;

    const color = isHover ? 0x22c55e : PREVIEW_WARN;
    previewGraphics.lineStyle(4 / scale, color, 0.95);
    previewGraphics.moveTo(gap.fromPt.x, gap.fromPt.y);
    previewGraphics.lineTo(gap.toPt.x, gap.toPt.y);

    previewGraphics.lineStyle(2 / scale, 0x000000, 0.8);
    previewGraphics.beginFill(color, 0.25);
    previewGraphics.drawCircle(mx, my, 12 / scale);
    previewGraphics.endFill();
  }

  if (hoveredGap) {
    const mx = (hoveredGap.fromPt.x + hoveredGap.toPt.x) / 2;
    const my = (hoveredGap.fromPt.y + hoveredGap.toPt.y) / 2;
    setCursorBadge(`${Math.round(hoveredGap.dist)} px`, mx, my);
  }
}

function renderMergeOverlay(hoverWall = null) {
  clearPreview();
  ensureOverlay();
  if (!previewGraphics || !session) return;

  const pickedSegs = [];
  for (const id of session.mergePickedIds) {
    const doc = canvas?.scene?.walls?.get(id);
    if (doc?.c) pickedSegs.push(doc.c);
  }
  if (pickedSegs.length > 0) {
    drawPreviewSegments(pickedSegs, 0x22c55e, { showVertices: true });
  }
  if (hoverWall?.document?.c && !session.mergePickedIds.has(hoverWall.id)) {
    drawPreviewSegments([hoverWall.document.c], PREVIEW_CYAN, { showVertices: false, alpha: 0.7 });
  }
}

/* -------------------------------------------- */
/*  Live Hover / Drag Preview Renderer          */
/* -------------------------------------------- */

function renderLivePreview(ev) {
  if (!wallToolState.activeTool || !session || !canvas?.ready) return;
  const tool = wallToolState.activeTool;
  const scale = getZoomScale();
  const hoverTol = 20 / scale;
  const presetColor = getPresetMeta(wallToolState.activePreset).hexColor;

  // Render staged editable shape with draggable handles (allows live segment/preset tweaks before double-click/Enter!)
  if (session.staged) {
    clearPreview();
    const { segments, handles, rawPoints, badge } = getStagedSegmentsAndHandles(session.staged);
    if (Array.isArray(rawPoints) && rawPoints.length >= 2) {
      ensureOverlay();
      previewGraphics.lineStyle(1.5 / scale, 0xffffff, 0.3);
      previewGraphics.moveTo(rawPoints[0].x, rawPoints[0].y);
      for (let i = 1; i < rawPoints.length; i++) previewGraphics.lineTo(rawPoints[i].x, rawPoints[i].y);
    }
    drawPreviewSegments(segments, presetColor, { showVertices: true });
    for (let i = 0; i < handles.length; i++) {
      const h = handles[i];
      const isActive = session.draggingHandle === i;
      const color = isActive ? 0x22c55e : (i >= 2 ? PREVIEW_WARN : PREVIEW_CYAN);
      drawControlHandle(h, color, isActive ? 9 : 7);
    }
    const anchor = handles[handles.length - 1] ?? (segments[0] ? { x: segments[0][0], y: segments[0][1] } : session.lastMouseWorld);
    if (anchor && badge) setCursorBadge(badge, anchor.x, anchor.y);
    return;
  }

  const worldPt = session.lastMouseWorld;
  if (!worldPt) {
    if (tool === 'spline' && session.points.length >= 2) {
      clearPreview();
      const segs = generateSplineSegments(session.points, { segmentsPerSpan: wallToolState.splineSegments });
      drawPreviewSegments(segs, presetColor);
      for (const p of session.points) drawControlHandle(p, PREVIEW_CYAN, 6);
    }
    return;
  }

  if (tool === 'ellipse' || tool === 'rectangle' || tool === 'polygon') {
    clearPreview();
    if (!session.dragStart) {
      const sp = getSnappedPoint(worldPt, ev);
      if (sp) drawControlHandle(sp, sp.snappedEndpoint ? ACCENT_HEX : PREVIEW_CYAN, 5);
      return;
    }
    const dest = getSnappedPoint(worldPt, ev);
    let segs = [];
    if (tool === 'ellipse') {
      // Ellipse defaults to From Center (hold Ctrl for Corner-to-Corner; Alt for Circle)
      segs = generateEllipseSegments(session.dragStart, dest, {
        segments: wallToolState.ellipseSegments,
        lockCircle: Boolean(ev?.altKey),
        fromCenter: !(ev?.ctrlKey || ev?.metaKey)
      });
      setCursorBadge(`${wallToolState.ellipseSegments} seg`, dest.x, dest.y);
    } else if (tool === 'rectangle') {
      segs = generateRectangleSegments(session.dragStart, dest, {
        lockSquare: Boolean(ev?.altKey),
        fromCenter: Boolean(ev?.ctrlKey || ev?.metaKey)
      });
    } else if (tool === 'polygon') {
      segs = generatePolygonSegments(session.dragStart, dest, {
        sides: wallToolState.polygonSides,
        snapAngle15: Boolean(ev?.ctrlKey || ev?.metaKey)
      });
      setCursorBadge(`${wallToolState.polygonSides} sides`, dest.x, dest.y);
    }
    drawPreviewSegments(segs, presetColor);
    drawControlHandle(session.dragStart, PREVIEW_CYAN, 6);
    drawControlHandle(dest, PREVIEW_WARN, 6);
    return;
  }

  if (tool === 'freehand') {
    clearPreview();
    if (session.points.length >= 2) {
      ensureOverlay();
      // Raw faint trace
      previewGraphics.lineStyle(1.5 / scale, 0xffffff, 0.35);
      previewGraphics.moveTo(session.points[0].x, session.points[0].y);
      for (let i = 1; i < session.points.length; i++) {
        previewGraphics.lineTo(session.points[i].x, session.points[i].y);
      }
      const segs = simplifyFreehandSegments(session.points, { tolerance: wallToolState.freehandTolerance });
      drawPreviewSegments(segs, presetColor);
      setCursorBadge(`${segs.length} seg`, worldPt.x, worldPt.y);
    }
    return;
  }

  if (tool === 'arc' || tool === 'quadBezier' || tool === 'cubicBezier') {
    clearPreview();
    const cur = getSnappedPoint(worldPt, ev);
    const pts = session.points;
    if (pts.length === 0) {
      drawControlHandle(cur, cur.snappedEndpoint ? ACCENT_HEX : PREVIEW_CYAN, 5);
    } else if (pts.length === 1) {
      drawPreviewSegments([[pts[0].x, pts[0].y, cur.x, cur.y]], presetColor);
      drawControlHandle(pts[0], PREVIEW_CYAN, 6);
    } else if (pts.length === 2) {
      if (tool === 'arc') {
        const segs = generateArcSegments(pts[0], pts[1], cur, { segments: wallToolState.arcSegments });
        drawPreviewSegments(segs, presetColor);
        drawControlHandle(cur, PREVIEW_WARN, 6);
        setCursorBadge(`${wallToolState.arcSegments} seg`, cur.x, cur.y);
      } else if (tool === 'quadBezier') {
        const segs = generateQuadBezierSegments(pts[0], pts[1], cur, { segments: wallToolState.bezierSegments });
        drawPreviewSegments(segs, presetColor);
        drawControlHandle(cur, PREVIEW_WARN, 6);
      } else if (tool === 'cubicBezier') {
        const segs = generateCubicBezierSegments(pts[0], pts[1], cur, pts[1], { segments: wallToolState.bezierSegments });
        drawPreviewSegments(segs, presetColor);
        drawControlHandle(cur, PREVIEW_WARN, 6);
      }
    } else if (pts.length === 3 && tool === 'cubicBezier') {
      const segs = generateCubicBezierSegments(pts[0], pts[1], pts[2], cur, { segments: wallToolState.bezierSegments });
      drawPreviewSegments(segs, presetColor);
      drawControlHandle(pts[2], PREVIEW_CYAN, 6);
      drawControlHandle(cur, PREVIEW_WARN, 6);
    }
    return;
  }

  if (tool === 'spline') {
    clearPreview();
    const cur = getSnappedPoint(worldPt, ev);
    const previewPts = [...session.points, cur];
    if (previewPts.length >= 2) {
      const segs = generateSplineSegments(previewPts, { segmentsPerSpan: wallToolState.splineSegments });
      drawPreviewSegments(segs, presetColor);
    }
    for (const p of session.points) drawControlHandle(p, PREVIEW_CYAN, 6);
    drawControlHandle(cur, PREVIEW_WARN, 5);
    if (session.points.length >= 1) {
      setCursorBadge(`${session.points.length + 1} pts · DblClick / Enter`, cur.x, cur.y);
    }
    return;
  }

  if (tool === 'split') {
    clearPreview();
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) return;
    const snapPt = ev?.shiftKey ? worldPt : getSnappedPoint(worldPt, ev);
    const split = computeSplitWall(hit.wall.document.c, snapPt);
    if (!split) return;
    drawPreviewSegments([hit.wall.document.c], PREVIEW_CYAN, { showVertices: false, alpha: 0.5 });
    const sx = split[0][2], sy = split[0][3];
    drawControlHandle({ x: sx, y: sy }, PREVIEW_WARN, 7);
    return;
  }

  if (tool === 'doorWindow') {
    clearPreview();
    const hit = findClosestWallToPoint(worldPt, hoverTol * 1.4);
    const gridSize = getGridSize();
    const widthPx = wallToolState.doorWidthGrid * gridSize;
    const meta = getDoorCarveMeta(wallToolState.doorType);

    if (!hit) {
      // Subtle cursor badge showing current width even before hovering a wall
      drawControlHandle(worldPt, meta.color, 4);
      setCursorBadge(`${wallToolState.doorWidthGrid.toFixed(2)} sq`, worldPt.x, worldPt.y);
      return;
    }

    const snapPt = ev?.shiftKey ? worldPt : getSnappedPoint(worldPt, ev);
    const carved = computeDoorCarve(hit.wall.document.c, snapPt, widthPx);
    if (!carved) return;

    if (carved.leftSeg) drawPreviewSegments([carved.leftSeg], 0x94a3b8, { showVertices: false, alpha: 0.55 });
    if (carved.rightSeg) drawPreviewSegments([carved.rightSeg], 0x94a3b8, { showVertices: false, alpha: 0.55 });
    drawPreviewSegments([carved.openingSeg], meta.color, { showVertices: true, alpha: 1.0 });

    const mx = (carved.openingSeg[0] + carved.openingSeg[2]) / 2;
    const my = (carved.openingSeg[1] + carved.openingSeg[3]) / 2;
    const label = `${game.i18n.localize(meta.labelKey)} · ${wallToolState.doorWidthGrid.toFixed(2)} sq`;
    setCursorBadge(label, mx, my);
    return;
  }

  if (tool === 'retype' || tool === 'copyProps') {
    clearPreview();
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) return;
    const color = tool === 'copyProps' ? PREVIEW_WARN : presetColor;
    drawPreviewSegments([hit.wall.document.c], color, { showVertices: true });
    return;
  }

  if (tool === 'paint') {
    clearPreview();
    ensureOverlay();
    const r = wallToolState.paintBrushPx;
    const color = presetColor;

    // Highlight every wall intersecting the brush circle
    const touchedSegs = [];
    for (const w of getViewedWalls()) {
      if (doesSegmentIntersectCircle(w.document.c, worldPt, r)) {
        touchedSegs.push(w.document.c);
        if (session.painting) session.paintedIds.add(w.id);
      }
    }
    // Also highlight all walls already painted during this drag stroke
    if (session.painting && session.paintedIds.size > 0) {
      for (const id of session.paintedIds) {
        const doc = canvas.scene?.walls?.get(id);
        if (doc?.c) touchedSegs.push(doc.c);
      }
    }
    if (touchedSegs.length > 0) {
      drawPreviewSegments(touchedSegs, color, { showVertices: false, alpha: 0.9 });
    }

    // Draw brush circle
    previewGraphics.lineStyle(2.5 / scale, color, 0.95);
    previewGraphics.beginFill(color, 0.14);
    previewGraphics.drawCircle(worldPt.x, worldPt.y, r);
    previewGraphics.endFill();
    return;
  }

  if (tool === 'fillGaps') {
    renderFillGapsOverlay(worldPt);
    return;
  }

  if (tool === 'merge') {
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    renderMergeOverlay(hit?.wall ?? null);
  }
}

/* -------------------------------------------- */
/*  Pointer, Wheel & Keyboard Handlers          */
/* -------------------------------------------- */

function isCanvasEvent(ev) {
  const view = canvas?.app?.view;
  return Boolean(view && ev.target === view);
}

async function handlePointerDown(ev) {
  if (!wallToolState.activeTool || !session || !isCanvasEvent(ev)) return;

  // Right-click cancels / steps back / discards staged shape
  if (ev.button === 2) {
    ev.preventDefault();
    ev.stopPropagation();
    if (session.staged) {
      discardStagedShape();
      return;
    }
    if (session.points.length > 0) {
      session.points.pop();
      renderLivePreview(ev);
      notifyWallToolState();
      return;
    }
    if (session.dragStart) {
      session.dragStart = null;
      clearPreview();
      return;
    }
    deactivateCustomTool();
    return;
  }

  if (ev.button !== 0) return;

  const worldPt = screenToWorld(ev.clientX, ev.clientY);
  if (!worldPt) return;
  session.lastMouseWorld = worldPt;

  ev.preventDefault();
  ev.stopPropagation();

  const tool = wallToolState.activeTool;
  const scale = getZoomScale();
  const hoverTol = 20 / scale;

  // Staged shape interaction: double-click anywhere on canvas commits; drag a handle to adjust!
  if (session.staged) {
    const now = Date.now();
    const prevSc = session.lastStagedClickScreen;
    const isDouble = Boolean(
      session.lastStagedClickAt &&
      (now - session.lastStagedClickAt) < 380 &&
      prevSc &&
      Math.hypot(ev.clientX - prevSc.x, ev.clientY - prevSc.y) <= 14
    );
    if (isDouble) {
      await commitStagedShape();
      return;
    }
    session.lastStagedClickAt = now;
    session.lastStagedClickScreen = { x: ev.clientX, y: ev.clientY };

    const { handles } = getStagedSegmentsAndHandles(session.staged);
    const handleHitTol = 18 / scale;
    let hitIdx = -1;
    let bestD = handleHitTol;
    for (let i = 0; i < handles.length; i++) {
      const d = Math.hypot(worldPt.x - handles[i].x, worldPt.y - handles[i].y);
      if (d <= bestD) {
        bestD = d;
        hitIdx = i;
      }
    }
    session.draggingHandle = hitIdx;
    session.didDragHandle = false;
    renderLivePreview(ev);
    return;
  }

  // Drag-based shape tools
  if (tool === 'ellipse' || tool === 'rectangle' || tool === 'polygon') {
    session.dragStart = getSnappedPoint(worldPt, ev);
    renderLivePreview(ev);
    return;
  }

  if (tool === 'freehand') {
    session.points = [getSnappedPoint(worldPt, ev)];
    session.draggingFreehand = true;
    renderLivePreview(ev);
    return;
  }

  // Multi-click curve tools -> stage on final click so user can tweak segments & handles, then double-click/Enter to build!
  if (tool === 'arc' || tool === 'quadBezier' || tool === 'cubicBezier') {
    const pt = getSnappedPoint(worldPt, ev);
    session.points.push(pt);
    const needed = tool === 'cubicBezier' ? 4 : 3;
    if (session.points.length >= needed) {
      session.staged = {
        tool,
        points: session.points.map(p => ({ x: p.x, y: p.y }))
      };
      session.points = [];
      session.lastStagedClickAt = 0;
      renderLivePreview(ev);
      notifyWallToolState();
    } else {
      renderLivePreview(ev);
    }
    return;
  }

  if (tool === 'spline') {
    const pt = getSnappedPoint(worldPt, ev);
    const now = Date.now();
    const prevSc = session.lastSplineClickScreen;
    const isDouble = Boolean(
      session.lastClickAt &&
      (now - session.lastClickAt) < 380 &&
      prevSc &&
      Math.hypot(ev.clientX - prevSc.x, ev.clientY - prevSc.y) <= 14 &&
      session.points.length >= 2
    );
    session.lastClickAt = now;
    session.lastSplineClickScreen = { x: ev.clientX, y: ev.clientY };
    if (isDouble) {
      await commitStagedShape();
      return;
    }
    session.points.push(pt);
    renderLivePreview(ev);
    notifyWallToolState();
    return;
  }

  // Editing tools
  if (tool === 'split') {
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) return;
    const snapPt = ev.shiftKey ? worldPt : getSnappedPoint(worldPt, ev);
    const split = computeSplitWall(hit.wall.document.c, snapPt);
    if (!split) return;
    const origObj = hit.wall.document.toObject();
    delete origObj._id;
    origObj.c = split[1];
    await canvas.scene.updateEmbeddedDocuments('Wall', [{ _id: hit.wall.id, c: split[0] }]);
    await canvas.scene.createEmbeddedDocuments('Wall', [origObj]);
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.WallsSplit', { count: 2 }));
    renderLivePreview(ev);
    return;
  }

  if (tool === 'doorWindow') {
    const hit = findClosestWallToPoint(worldPt, hoverTol * 1.4);
    if (!hit) return;
    const gridSize = getGridSize();
    const widthPx = wallToolState.doorWidthGrid * gridSize;
    const snapPt = ev.shiftKey ? worldPt : getSnappedPoint(worldPt, ev);
    const carved = computeDoorCarve(hit.wall.document.c, snapPt, widthPx);
    if (!carved) return;

    const origObj = hit.wall.document.toObject();
    delete origObj._id;
    const doorData = buildDoorCarveWallData(wallToolState.doorType, {
      oneWay: wallToolState.oneWay,
      scene: canvas.scene
    });
    const levels = hit.wall.document.levels ? Array.from(hit.wall.document.levels) : getViewedLevelIds();
    const openingDoc = {
      ...foundry.utils.deepClone(doorData),
      c: carved.openingSeg,
      ...(levels ? { levels } : {})
    };

    const creates = [];
    if (carved.leftSeg) {
      await canvas.scene.updateEmbeddedDocuments('Wall', [{ _id: hit.wall.id, c: carved.leftSeg }]);
      creates.push(openingDoc);
      if (carved.rightSeg) {
        creates.push({ ...foundry.utils.deepClone(origObj), c: carved.rightSeg });
      }
    } else if (carved.rightSeg) {
      await canvas.scene.updateEmbeddedDocuments('Wall', [{ _id: hit.wall.id, c: carved.rightSeg }]);
      creates.push(openingDoc);
    } else {
      // Opening spans the entire wall -> convert it directly
      await canvas.scene.updateEmbeddedDocuments('Wall', [{ _id: hit.wall.id, ...openingDoc }]);
    }
    if (creates.length > 0) {
      await canvas.scene.createEmbeddedDocuments('Wall', creates);
    }
    const meta = getDoorCarveMeta(wallToolState.doorType);
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.DoorPlaced', {
      type: game.i18n.localize(meta.labelKey)
    }));
    renderLivePreview(ev);
    return;
  }

  if (tool === 'retype') {
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) return;
    const data = buildPresetWallData(wallToolState.activePreset, {
      oneWay: wallToolState.oneWay,
      scene: canvas.scene
    });
    await canvas.scene.updateEmbeddedDocuments('Wall', [{ _id: hit.wall.id, ...data }]);
    renderLivePreview(ev);
    return;
  }

  if (tool === 'paint') {
    session.painting = true;
    session.paintedIds.clear();
    renderLivePreview(ev);
    return;
  }

  if (tool === 'fillGaps') {
    const gaps = session.cachedGaps ?? [];
    const hitRadius = 26 / scale;
    let best = null;
    for (const g of gaps) {
      const mx = (g.fromPt.x + g.toPt.x) / 2;
      const my = (g.fromPt.y + g.toPt.y) / 2;
      const d = Math.hypot(worldPt.x - mx, worldPt.y - my);
      if (d <= hitRadius && (!best || d < best.d)) best = { g, d };
    }
    if (best) {
      await weldSingleGap(best.g);
      ui.notifications.info(game.i18n.localize('EASYWALL.Notify.GapClosed'));
      renderFillGapsOverlay(worldPt);
    }
    return;
  }

  if (tool === 'merge') {
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) return;
    if (session.mergePickedIds.has(hit.wall.id)) session.mergePickedIds.delete(hit.wall.id);
    else session.mergePickedIds.add(hit.wall.id);
    renderMergeOverlay(hit.wall);
    notifyWallToolState();
    return;
  }

  if (tool === 'copyProps') {
    const hit = findClosestWallToPoint(worldPt, hoverTol);
    if (!hit) {
      ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.BatchCopyMissed'));
      return;
    }
    const cb = onCopyPropsCallback;
    deactivateCustomTool();
    cb?.(hit.wall.document);
  }
}

function handlePointerMove(ev) {
  if (!wallToolState.activeTool || !session) return;
  const worldPt = screenToWorld(ev.clientX, ev.clientY);
  if (!worldPt) return;
  session.lastMouseWorld = worldPt;

  // Live dragging of a staged shape handle!
  if (session.staged && session.draggingHandle >= 0) {
    session.didDragHandle = true;
    const pt = getSnappedPoint(worldPt, ev);
    const st = session.staged;
    if (st.tool === 'ellipse' || st.tool === 'rectangle' || st.tool === 'polygon') {
      if (session.draggingHandle === 0) {
        if (st.tool === 'polygon' || st.fromCenter) {
          // Moving center handle translates the whole shape
          const dx = pt.x - st.start.x;
          const dy = pt.y - st.start.y;
          st.start = { x: pt.x, y: pt.y };
          st.end = { x: st.end.x + dx, y: st.end.y + dy };
        } else {
          st.start = { x: pt.x, y: pt.y };
        }
      } else {
        st.end = { x: pt.x, y: pt.y };
        if (st.tool === 'ellipse') st.lockCircle = Boolean(ev.altKey);
        if (st.tool === 'rectangle') st.lockSquare = Boolean(ev.altKey);
        if (st.tool === 'polygon') st.snapAngle15 = Boolean(ev.ctrlKey || ev.metaKey);
      }
    } else if (Array.isArray(st.points) && session.draggingHandle < st.points.length) {
      st.points[session.draggingHandle] = { x: pt.x, y: pt.y };
    }
    renderLivePreview(ev);
    return;
  }

  if (wallToolState.activeTool === 'freehand' && session.draggingFreehand) {
    const last = session.points.at(-1);
    if (!last || Math.hypot(worldPt.x - last.x, worldPt.y - last.y) >= 6) {
      session.points.push({ x: Math.round(worldPt.x), y: Math.round(worldPt.y) });
    }
  }

  renderLivePreview(ev);
}

async function handlePointerUp(ev) {
  if (!wallToolState.activeTool || !session || ev.button !== 0) return;
  const tool = wallToolState.activeTool;

  if (session.staged && session.draggingHandle >= 0) {
    session.draggingHandle = -1;
    if (session.didDragHandle) {
      session.didDragHandle = false;
      session.lastStagedClickAt = 0;
    }
    renderLivePreview(ev);
    return;
  }

  if ((tool === 'ellipse' || tool === 'rectangle' || tool === 'polygon') && session.dragStart) {
    const worldPt = screenToWorld(ev.clientX, ev.clientY) ?? session.lastMouseWorld;
    const start = session.dragStart;
    session.dragStart = null;
    if (!worldPt) {
      clearPreview();
      return;
    }

    const dest = getSnappedPoint(worldPt, ev);
    let candidate = null;
    if (tool === 'ellipse') {
      candidate = {
        tool: 'ellipse',
        start: { x: start.x, y: start.y },
        end: { x: dest.x, y: dest.y },
        lockCircle: Boolean(ev.altKey),
        fromCenter: !(ev.ctrlKey || ev.metaKey)
      };
    } else if (tool === 'rectangle') {
      candidate = {
        tool: 'rectangle',
        start: { x: start.x, y: start.y },
        end: { x: dest.x, y: dest.y },
        lockSquare: Boolean(ev.altKey),
        fromCenter: Boolean(ev.ctrlKey || ev.metaKey)
      };
    } else if (tool === 'polygon') {
      candidate = {
        tool: 'polygon',
        start: { x: start.x, y: start.y },
        end: { x: dest.x, y: dest.y },
        snapAngle15: Boolean(ev.ctrlKey || ev.metaKey)
      };
    }

    const { segments } = getStagedSegmentsAndHandles(candidate);
    if (segments.length > 0) {
      session.staged = candidate;
      session.lastStagedClickAt = 0;
      renderLivePreview(ev);
      notifyWallToolState();
    } else {
      clearPreview();
    }
    return;
  }

  if (tool === 'freehand' && session.draggingFreehand) {
    session.draggingFreehand = false;
    const pts = session.points;
    session.points = [];
    const candidate = { tool: 'freehand', points: pts };
    const { segments } = getStagedSegmentsAndHandles(candidate);
    if (segments.length > 0) {
      session.staged = candidate;
      session.lastStagedClickAt = 0;
      renderLivePreview(ev);
      notifyWallToolState();
    } else {
      clearPreview();
    }
    return;
  }

  if (tool === 'paint' && session.painting) {
    session.painting = false;
    const ids = Array.from(session.paintedIds);
    session.paintedIds.clear();
    if (ids.length > 0 && canvas?.scene) {
      const data = buildPresetWallData(wallToolState.activePreset, {
        oneWay: wallToolState.oneWay,
        scene: canvas.scene
      });
      const updates = ids.map(id => ({ _id: id, ...foundry.utils.deepClone(data) }));
      await canvas.scene.updateEmbeddedDocuments('Wall', updates);
      ui.notifications.info(game.i18n.format('EASYWALL.Notify.WallsRetyped', { count: updates.length }));
    }
    renderLivePreview(ev);
  }
}

/**
 * Wheel handler: NEVER intercepts plain scroll wheel (so Foundry canvas zoom ALWAYS works!).
 * - Door/Window: Shift + Wheel adjusts width in exact 0.25 grid-unit steps!
 * - Paint: Shift/Ctrl + Wheel adjusts brush radius.
 * - Curves/Polygon/Spline/Freehand: Shift + Wheel or Alt + Wheel adjusts segments / sides / smoothing live!
 */
function handleWheel(ev) {
  if (!wallToolState.activeTool || !isCanvasEvent(ev)) return;
  const tool = wallToolState.activeTool;
  const dir = ev.deltaY < 0 ? 1 : -1;

  if (tool === 'doorWindow' && ev.shiftKey) {
    ev.preventDefault();
    ev.stopPropagation();
    const next = Math.round((wallToolState.doorWidthGrid + (dir * 0.25)) * 100) / 100;
    wallToolState.doorWidthGrid = Math.clamp(next, 0.25, 6.0);
    renderLivePreview(ev);
    notifyWallToolState();
    return;
  }

  if (tool === 'paint' && (ev.shiftKey || ev.ctrlKey)) {
    ev.preventDefault();
    ev.stopPropagation();
    wallToolState.paintBrushPx = Math.clamp(wallToolState.paintBrushPx + (dir * 15), 15, 250);
    renderLivePreview(ev);
    notifyWallToolState();
    return;
  }

  if (ev.altKey || ev.shiftKey) {
    if (tool === 'ellipse') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.ellipseSegments = Math.clamp(wallToolState.ellipseSegments + (dir * 2), 6, 48);
      renderLivePreview(ev);
      notifyWallToolState();
    } else if (tool === 'arc') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.arcSegments = Math.clamp(wallToolState.arcSegments + dir, 3, 32);
      renderLivePreview(ev);
      notifyWallToolState();
    } else if (tool === 'quadBezier' || tool === 'cubicBezier') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.bezierSegments = Math.clamp(wallToolState.bezierSegments + dir, 4, 32);
      renderLivePreview(ev);
      notifyWallToolState();
    } else if (tool === 'polygon') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.polygonSides = Math.clamp(wallToolState.polygonSides + dir, 3, 24);
      renderLivePreview(ev);
      notifyWallToolState();
    } else if (tool === 'spline') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.splineSegments = Math.clamp(wallToolState.splineSegments + dir, 2, 20);
      renderLivePreview(ev);
      notifyWallToolState();
    } else if (tool === 'freehand') {
      ev.preventDefault();
      ev.stopPropagation();
      wallToolState.freehandTolerance = Math.clamp(wallToolState.freehandTolerance + (dir * 2), 4, 50);
      renderLivePreview(ev);
      notifyWallToolState();
    }
  }
}

async function handleKeyDown(ev) {
  if (!wallToolState.activeTool || !session) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    if (session.staged) {
      discardStagedShape();
    } else {
      deactivateCustomTool();
    }
    return;
  }
  if (ev.key === 'Backspace' && session.points.length > 0) {
    ev.preventDefault();
    session.points.pop();
    renderLivePreview(ev);
    notifyWallToolState();
    return;
  }
  if (ev.key === 'Enter') {
    if (hasStagedShape()) {
      ev.preventDefault();
      await commitStagedShape();
    } else if (wallToolState.activeTool === 'merge' && session.mergePickedIds.size >= 2) {
      ev.preventDefault();
      await commitActiveMerge();
    }
  }
}

function handleContextMenu(ev) {
  if (!wallToolState.activeTool || !isCanvasEvent(ev)) return;
  ev.preventDefault();
  ev.stopPropagation();
}

function attachCanvasEvents() {
  if (eventsAttached) return;
  window.addEventListener('pointerdown', handlePointerDown, true);
  window.addEventListener('pointermove', handlePointerMove, true);
  window.addEventListener('pointerup', handlePointerUp, true);
  window.addEventListener('wheel', handleWheel, { capture: true, passive: false });
  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('contextmenu', handleContextMenu, true);
  eventsAttached = true;
}

function detachCanvasEvents() {
  if (!eventsAttached) return;
  window.removeEventListener('pointerdown', handlePointerDown, true);
  window.removeEventListener('pointermove', handlePointerMove, true);
  window.removeEventListener('pointerup', handlePointerUp, true);
  window.removeEventListener('wheel', handleWheel, true);
  window.removeEventListener('keydown', handleKeyDown, true);
  window.removeEventListener('contextmenu', handleContextMenu, true);
  eventsAttached = false;
}

export function getMergePickedCount() {
  return session?.mergePickedIds?.size ?? 0;
}

export function clearMergeSelection() {
  if (session?.mergePickedIds) session.mergePickedIds.clear();
  if (wallToolState.activeTool === 'merge') renderMergeOverlay();
  notifyWallToolState();
}
