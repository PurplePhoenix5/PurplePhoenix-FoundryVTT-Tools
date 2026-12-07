// Easy Wall 2.0 — Complete Foundry VTT v14 walling & editing suite:
// - Movable bottom-left Easy Wall Dock (auto-opens on Walls layer, auto-closes when leaving)
// - Tidied left Wall toolbar (Select, Draw Walls, Easy Wall Dock toggle)
// - Native Draw Walls enhanced with Chain Lock (Ctrl = single wall, RMB/Esc = finish)
//   + Auto-end chain when closing a room / snapping to an existing vertex
// - Endpoint Auto-Snap + Smooth Joint Dragging (native preview clones)
// - Primary Draw tools: Draw Walls, Ellipse, Rectangle, Arc, Freehand, Scene Border
//   + Extra Draw tools: Quad/Cubic Bézier, Regular Polygon, Spline, Drawings -> Walls
// - Primary Edit tools: Split Wall, Door/Window (live preview + Shift+Wheel 0.25-grid sizing),
//   Retype Wall, Paint Wall Type (clickable button list, normal wheel ALWAYS zooms!)
//   + Extra Edit tools: Merge Walls, Fill Gaps, Batch Wall Properties, Wall Review
// - 10 Wall Type Presets (Normal, Door, Secret, Window, Arrow Slit, Terrain, Fence, Ethereal, Invisible, One-Way)

import {
  normalizeSegmentKey,
  buildSceneBorderSegments
} from './easy-wall/geometry.js';
import {
  buildPresetWallData,
  getViewedLevelIds
} from './easy-wall/presets.js';
import {
  wallToolState,
  setToolHooks,
  deactivateCustomTool,
  destroyToolOverlay,
  applyCrossLayerGhosting,
  convertSelectedDrawingsToWalls
} from './easy-wall/tools-controller.js';
import {
  setDockHooks,
  openEasyWallDock,
  closeEasyWallDock,
  toggleEasyWallDock,
  isEasyWallDockOpen,
  refreshEasyWallDock
} from './easy-wall/dock-app.js';
import { refreshBatchAppIfOpen } from './easy-wall/dialogs.js';

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';

const SETTING_ENABLE = 'enableEasyWall';
const SETTING_TIDY_TOOLBAR = 'easyWallTidyToolbar';
const SETTING_AUTO_OPEN_DOCK = 'easyWallAutoOpenDock';
const SETTING_CHAIN_LOCK = 'easyWallChainLock';
const SETTING_AUTO_END_VERTEX = 'easyWallAutoEndChainOnVertex';
const SETTING_SNAP_ENDPOINT = 'easyWallSnapEndpoint';
const SETTING_SNAP_DISTANCE = 'easyWallSnapDistance';
const SETTING_SNAP_WITH_SHIFT = 'easyWallSnapWithShift';
const SETTING_DRAG_TOGETHER = 'easyWallDragTogether';
const SETTING_DRAG_TOLERANCE = 'easyWallDragTogetherTolerance';
const SETTING_SPLIT_T_JUNCTION = 'easyWallSplitAtTJunction';
const SETTING_SHOW_OTHER_LAYERS = 'easyWallShowOtherLayers';
const SETTING_DOCK_POS = 'easyWallDockPos';

const DOCK_TOOL_NAME = 'ppEasyWallDock';
const DRAWINGS_CONVERT_TOOL = 'ppEasyWallConvertDrawings';

const TIDY_HIDDEN_WALL_TOOLS = new Set([
  'solid',
  'terrain',
  'invisible',
  'ethereal',
  'doors',
  'secret',
  'window',
  'snap',
  'togglePalette',
  'closeDoors',
  'clear'
]);

const DEFAULT_SNAP_DISTANCE = 15;
const DEFAULT_DRAG_TOLERANCE = 1;
const SNAP_RING_COLOR = 0xc084fc; // PurplePhoenix accent

let isPlacingWalls = false;
let snapIndicator = null;
const activeJointOriginals = new Set();

function clearActiveJointOriginals() {
  if (activeJointOriginals.size === 0) return;
  for (const wall of activeJointOriginals) {
    wall._ppJointDragging = false;
    if (!wall.destroyed) {
      wall.renderFlags?.set({ refreshState: true });
    }
  }
  activeJointOriginals.clear();
}

/* -------------------------------------------- */
/*  Settings Helpers                            */
/* -------------------------------------------- */

function getSetting(key, fallback) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (_e) {
    return fallback;
  }
}

function isEasyWallEnabled() {
  return Boolean(getSetting(SETTING_ENABLE, true));
}

function isTidyToolbarEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_TIDY_TOOLBAR, true));
}

function isAutoOpenDockEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_AUTO_OPEN_DOCK, true));
}

function isChainLockEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_CHAIN_LOCK, true));
}

function isAutoEndChainOnVertexEnabled() {
  return Boolean(getSetting(SETTING_AUTO_END_VERTEX, true));
}

function isEndpointSnapEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_SNAP_ENDPOINT, true));
}

function getSnapDistancePx() {
  const raw = Number(getSetting(SETTING_SNAP_DISTANCE, DEFAULT_SNAP_DISTANCE));
  return Number.isFinite(raw) ? Math.clamp(raw, 5, 50) : DEFAULT_SNAP_DISTANCE;
}

function isSnapWithShiftEnabled() {
  return Boolean(getSetting(SETTING_SNAP_WITH_SHIFT, true));
}

function isDragTogetherEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_DRAG_TOGETHER, true));
}

function getDragTolerancePx() {
  const raw = Number(getSetting(SETTING_DRAG_TOLERANCE, DEFAULT_DRAG_TOLERANCE));
  return Number.isFinite(raw) ? Math.clamp(raw, 0, 10) : DEFAULT_DRAG_TOLERANCE;
}

function isSplitAtTJunctionEnabled() {
  return Boolean(getSetting(SETTING_SPLIT_T_JUNCTION, true));
}

function isShowOtherLayersEnabled() {
  return isEasyWallEnabled() && Boolean(getSetting(SETTING_SHOW_OTHER_LAYERS, false));
}

function refreshSceneControls() {
  if (canvas?.ready && ui.controls?.rendered) {
    ui.controls.render({ reset: true });
  }
}

/* -------------------------------------------- */
/*  Visual Snap Indicator                       */
/* -------------------------------------------- */

function ensureSnapIndicator() {
  if (snapIndicator && !snapIndicator.destroyed && snapIndicator.parent) return snapIndicator;
  const parent = canvas?.controls ?? canvas?.stage;
  if (!parent || typeof PIXI === 'undefined') return null;

  const g = new PIXI.Graphics();
  g.eventMode = 'none';
  g.interactiveChildren = false;
  g.zIndex = 99990;
  g.visible = false;
  parent.sortableChildren = true;
  parent.addChild(g);
  snapIndicator = g;
  return g;
}

function showSnapIndicator(x, y) {
  const g = ensureSnapIndicator();
  if (!g) return;
  const scale = Math.max(0.1, canvas?.stage?.scale?.x || 1);
  const radius = 12 / scale;
  const outerStroke = 5 / scale;
  const innerStroke = 2.5 / scale;

  g.clear();
  g.lineStyle(outerStroke, 0x000000, 0.65);
  g.drawCircle(x, y, radius);
  g.lineStyle(innerStroke, SNAP_RING_COLOR, 1.0);
  g.beginFill(SNAP_RING_COLOR, 0.2);
  g.drawCircle(x, y, radius);
  g.endFill();
  g.visible = true;
}

function clearSnapIndicator() {
  if (!snapIndicator || snapIndicator.destroyed) return;
  if (snapIndicator.visible) {
    snapIndicator.clear();
    snapIndicator.visible = false;
  }
}

function destroySnapIndicator() {
  if (snapIndicator && !snapIndicator.destroyed) {
    snapIndicator.parent?.removeChild(snapIndicator);
    snapIndicator.destroy();
  }
  snapIndicator = null;
}

/* -------------------------------------------- */
/*  Scene Border Walls                          */
/* -------------------------------------------- */

async function placeSceneBorderWalls() {
  if (!isEasyWallEnabled()) {
    ui.notifications.warn(game.i18n.localize('EASYWALL.DisabledWarn'));
    return [];
  }
  if (!game.user?.isGM) return [];
  if (!canvas?.ready || !canvas.scene) return [];
  if (isPlacingWalls) return [];

  const scene = canvas.scene;
  const sceneRect = canvas.dimensions?.sceneRect ?? scene.dimensions?.sceneRect;
  if (!sceneRect) return [];

  const borderSegments = buildSceneBorderSegments(sceneRect);
  if (borderSegments.length === 0) return [];

  const existingKeys = new Set();
  for (const wallDoc of scene.walls) {
    if (!wallDoc.viewed) continue;
    const key = normalizeSegmentKey(wallDoc.c);
    if (key) existingKeys.add(key);
  }

  const levelIds = getViewedLevelIds();
  const baseNormal = buildPresetWallData('normal', { oneWay: 'both', scene });
  const wallsToCreate = [];
  for (const seg of borderSegments) {
    const key = normalizeSegmentKey(seg);
    if (key && existingKeys.has(key)) continue;
    wallsToCreate.push({
      ...foundry.utils.deepClone(baseNormal),
      c: seg,
      ...(levelIds ? { levels: levelIds } : {})
    });
  }

  if (wallsToCreate.length === 0) {
    ui.notifications.info(game.i18n.localize('EASYWALL.AlreadyWalledInfo'));
    return [];
  }

  isPlacingWalls = true;
  try {
    const created = await scene.createEmbeddedDocuments('Wall', wallsToCreate);
    const locKey = created.length === 1 ? 'EASYWALL.PlacedOne' : 'EASYWALL.PlacedMany';
    ui.notifications.info(game.i18n.format(locKey, { count: created.length }));
    return created;
  } catch (err) {
    console.error(`${MODULE_ID} | Easy Wall failed to create border walls:`, err);
    ui.notifications.error(game.i18n.localize('EASYWALL.CreateError'));
    return [];
  } finally {
    isPlacingWalls = false;
  }
}

/* -------------------------------------------- */
/*  Snap to Closest Wall Endpoint               */
/* -------------------------------------------- */

function shouldSnapEndpoint(event) {
  if (!isEndpointSnapEnabled()) return false;
  // Hold Alt while dragging/drawing to temporarily suppress endpoint snapping
  if (event?.altKey || game.keyboard?.isModifierActive?.('ALT')) return false;
  if (event?.shiftKey && !isSnapWithShiftEnabled()) return false;
  return true;
}

function findClosestWallEndpoint(point, { excludeWallIds = null, excludePoints = null } = {}) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const placeables = canvas?.walls?.placeables;
  if (!Array.isArray(placeables) || placeables.length === 0) return null;

  const scale = Math.max(0.1, canvas?.stage?.scale?.x || 1);
  const maxDist = getSnapDistancePx() / scale;
  const maxDistSq = maxDist * maxDist;

  let bestX = 0;
  let bestY = 0;
  let bestDistSq = maxDistSq;
  let found = false;

  const isExcludedPoint = (x, y) => {
    if (!excludePoints?.length) return false;
    for (const ep of excludePoints) {
      if (ep[0] === x && ep[1] === y) return true;
    }
    return false;
  };

  for (const wall of placeables) {
    if (!wall || wall.destroyed || wall.isPreview) continue;
    const doc = wall.document;
    if (!doc || doc.viewed === false) continue;
    if (excludeWallIds?.has(wall.id ?? doc.id)) continue;

    const c = doc.c;
    if (!Array.isArray(c) || c.length < 4) continue;

    for (let idx = 0; idx < 4; idx += 2) {
      const ex = c[idx];
      const ey = c[idx + 1];
      if (!Number.isFinite(ex) || !Number.isFinite(ey)) continue;
      if (isExcludedPoint(ex, ey)) continue;

      const dx = ex - point.x;
      const dy = ey - point.y;
      const distSq = (dx * dx) + (dy * dy);
      if (distSq <= bestDistSq) {
        bestDistSq = distSq;
        bestX = Math.round(ex);
        bestY = Math.round(ey);
        found = true;
      }
    }
  }

  return found ? { x: bestX, y: bestY, dist: Math.sqrt(bestDistSq) } : null;
}

/**
 * Test whether `(x, y)` coincides with any existing viewed wall endpoint (e.g. closing a room).
 */
export function hasExistingWallVertexAt(x, y, excludePoint = null, tolPx = 2.0) {
  const placeables = canvas?.walls?.placeables;
  if (!Array.isArray(placeables) || placeables.length === 0) return false;
  const tolSq = tolPx * tolPx;
  for (const wall of placeables) {
    if (!wall || wall.destroyed || wall.isPreview) continue;
    const doc = wall.document;
    if (!doc || doc.viewed === false) continue;
    const c = doc.c;
    if (!Array.isArray(c) || c.length < 4) continue;
    for (let idx = 0; idx < 4; idx += 2) {
      const ex = c[idx];
      const ey = c[idx + 1];
      if (excludePoint && Math.hypot(ex - excludePoint[0], ey - excludePoint[1]) <= tolPx) continue;
      const dx = ex - x;
      const dy = ey - y;
      if ((dx * dx) + (dy * dy) <= tolSq) return true;
    }
  }
  return false;
}

/* -------------------------------------------- */
/*  Drag Connected Points Together              */
/* -------------------------------------------- */

function findConnectedWallEndpoints(primaryWall, jointOrigin, event) {
  const placeables = primaryWall?.layer?.placeables;
  if (!Array.isArray(placeables) || placeables.length === 0) return [];

  const tol = getDragTolerancePx();
  const tolSq = tol * tol;
  const [jx, jy] = jointOrigin;
  const matches = [];

  for (const other of placeables) {
    if (!other || other === primaryWall || other.id === primaryWall.id) continue;
    if (other.destroyed || other.isPreview) continue;
    if (other.document?.viewed === false || other.document?.locked) continue;
    if (typeof other._canDrag === 'function' && !other._canDrag(game.user, event)) continue;

    const c = other.document?.c;
    if (!Array.isArray(c) || c.length < 4) continue;
    if (c[0] === c[2] && c[1] === c[3]) continue;

    const d0Sq = ((c[0] - jx) ** 2) + ((c[1] - jy) ** 2);
    const d1Sq = ((c[2] - jx) ** 2) + ((c[3] - jy) ** 2);
    const match0 = d0Sq <= tolSq;
    const match1 = d1Sq <= tolSq;
    if (!match0 && !match1) continue;

    const endpointIndex = (match0 && (!match1 || d0Sq <= d1Sq)) ? 0 : 1;
    const fixedPoint = endpointIndex === 0 ? [c[2], c[3]] : [c[0], c[1]];
    matches.push({ original: other, endpointIndex, fixedPoint });
  }

  return matches;
}

/* -------------------------------------------- */
/*  WallsLayer Wrappers (Drawing + Chain Lock)  */
/* -------------------------------------------- */

function wallsLayerCreateDragPreviewDataWrapper(wrapped, event) {
  // When Chain Lock is ON and we are starting a brand-new wall (not actively chaining),
  // clear `_last.point` so holding Ctrl for a single wall never attaches to a prior wall!
  if (isChainLockEnabled() && !this._chain && this._last) {
    this._last = { point: null };
  }

  const data = wrapped.call(this, event);
  const origin = event?.interactionData?.origin;
  const isChain = Boolean(this._chain || (!isChainLockEnabled() && (event?.ctrlKey || event?.metaKey)));

  if (isChain && this._last?.point) {
    clearSnapIndicator();
    return data;
  }

  if (origin && shouldSnapEndpoint(event)) {
    const hit = findClosestWallEndpoint(origin);
    if (hit) {
      data.c = [hit.x, hit.y, hit.x, hit.y];
      showSnapIndicator(hit.x, hit.y);
      return data;
    }
  }

  clearSnapIndicator();
  return data;
}

function wallsLayerOnDragLeftMoveWrapper(wrapped, event) {
  const result = wrapped.call(this, event);
  const preview = event?.interactionData?.preview;
  const destination = event?.interactionData?.destination;
  if (!preview || preview._destroyed || !destination) {
    clearSnapIndicator();
    return result;
  }

  if (!shouldSnapEndpoint(event)) {
    clearSnapIndicator();
    return result;
  }

  const c = preview.document?.c;
  if (!Array.isArray(c) || c.length < 4) return result;
  const startPt = [c[0], c[1]];

  const hit = findClosestWallEndpoint(destination, { excludePoints: [startPt] });
  if (hit) {
    preview.document.updateSource({ c: [startPt[0], startPt[1], hit.x, hit.y] });
    preview.renderFlags.set({ refreshLine: true });
    showSnapIndicator(hit.x, hit.y);
  } else {
    clearSnapIndicator();
  }

  return result;
}

/**
 * Chain Lock + Auto-End on Closed Room / Existing Vertex for native Foundry Draw Walls.
 * - Normal drop: commits wall immediately and chains automatically without holding Ctrl.
 * - Hold Ctrl/Cmd: draws a single standalone wall without chaining.
 * - Right-click / Esc: ends the chain cleanly (all placed walls stay intact).
 * - Endpoint lands on existing vertex (closing a room): ends chain automatically when enabled.
 */
function wallsLayerOnDragLeftDropWrapper(wrapped, event) {
  if (!isChainLockEnabled()) {
    return wrapped.call(this, event);
  }

  if (event.button === 2) return;
  const preview = event?.interactionData?.preview;
  if (!preview || preview._destroyed) return;

  const coords = preview.document?.c;
  if (!Array.isArray(coords) || coords.length < 4) return wrapped.call(this, event);
  const start = [coords[0], coords[1]];
  const dest = [coords[2], coords[3]];

  const invertSingle = Boolean(event.ctrlKey || event.metaKey);
  const closedOnVertex = isAutoEndChainOnVertexEnabled() && hasExistingWallVertexAt(dest[0], dest[1], start);
  const shouldContinueChain = !invertSingle && !closedOnVertex;

  if (shouldContinueChain) {
    event.preventDefault();
    this._chain = true;
  } else {
    this._chain = false;
  }

  const maybeChain = () => {
    if (!this._chain) {
      this._last = { point: null };
      return;
    }
    event.interactionData.origin = { x: dest[0], y: dest[1] };
    event.interactionData.clearPreviewContainer = true;
    this._onDragLeftStart(event);
  };

  if (coords[0] === coords[2] && coords[1] === coords[3]) {
    this.clearPreviewContainer();
    maybeChain();
    return;
  }

  this._last = { point: dest };
  this._commitDragLeftDrop(event).finally(maybeChain);
}

function wallsLayerCommitDragLeftDropWrapper(wrapped, event) {
  clearSnapIndicator();
  return wrapped.call(this, event);
}

function wallsLayerOnDragLeftCancelWrapper(wrapped, event) {
  clearSnapIndicator();
  return wrapped.call(this, event);
}

function wallsLayerClearPreviewContainerWrapper(wrapped) {
  clearSnapIndicator();
  clearActiveJointOriginals();
  return wrapped.call(this);
}

/* -------------------------------------------- */
/*  Wall Wrappers (Dragging Existing Walls)     */
/* -------------------------------------------- */

function wallInitializeDragLeftWrapper(wrapped, event) {
  const result = wrapped.call(this, event);
  clearSnapIndicator();

  const interaction = event?.interactionData;
  const clones = interaction?.clones;
  if (!Array.isArray(clones) || clones.length === 0) return result;

  if (clones.length === 1) {
    const fixed = interaction.fixed;
    const jointOrigin = fixed ? [this.coords[0], this.coords[1]] : [this.coords[2], this.coords[3]];
    const primaryFixed = fixed ? [this.coords[2], this.coords[3]] : [this.coords[0], this.coords[1]];
    const excludedWallIds = new Set([this.id]);
    const jointClones = [];

    if (isDragTogetherEnabled()) {
      const connected = findConnectedWallEndpoints(this, jointOrigin, event);
      for (const match of connected) {
        const other = match.original;
        excludedWallIds.add(other.id);

        const clone = other.clone();
        clone._previewType = 'dragging';
        clone._ppJointPreview = true;
        other._ppJointDragging = true;
        activeJointOriginals.add(other);
        clone._onDragStart();
        clone.visible = false;
        this.layer.preview.addChild(clone);
        clone.draw().then(c => {
          if (c && !c.destroyed) c.visible = true;
        });

        jointClones.push({
          clone,
          original: other,
          endpointIndex: match.endpointIndex,
          fixedPoint: match.fixedPoint
        });
      }
    }

    interaction._ppJointClones = jointClones;
    interaction._ppSnapExclude = {
      excludeWallIds: excludedWallIds,
      excludePoints: [primaryFixed]
    };
  } else {
    const excludedWallIds = new Set(clones.map(c => c._original?.id).filter(Boolean));
    interaction._ppJointClones = null;
    interaction._ppSnapExclude = {
      excludeWallIds: excludedWallIds,
      excludePoints: null
    };
  }

  return result;
}

function wallOnDragLeftMoveWrapper(wrapped, event) {
  const result = wrapped.call(this, event);
  const interaction = event?.interactionData;
  const clones = interaction?.clones;
  if (!Array.isArray(clones) || clones.length === 0) {
    clearSnapIndicator();
    return result;
  }

  const { destination, fixed, origin } = interaction;
  const snapExclude = interaction._ppSnapExclude ?? { excludeWallIds: new Set([this.id]), excludePoints: null };

  if (clones.length === 1) {
    const primaryClone = clones[0];
    let pt = fixed
      ? [primaryClone.document.c[0], primaryClone.document.c[1]]
      : [primaryClone.document.c[2], primaryClone.document.c[3]];

    if (destination && shouldSnapEndpoint(event)) {
      const hit = findClosestWallEndpoint(destination, snapExclude);
      if (hit) {
        pt = [hit.x, hit.y];
        primaryClone.document.c = fixed
          ? [pt[0], pt[1], this.coords[2], this.coords[3]]
          : [this.coords[0], this.coords[1], pt[0], pt[1]];
        primaryClone.renderFlags.set({ refreshLine: true });
        showSnapIndicator(pt[0], pt[1]);
      } else {
        clearSnapIndicator();
      }
    } else {
      clearSnapIndicator();
    }

    const jointClones = interaction._ppJointClones;
    if (Array.isArray(jointClones) && jointClones.length > 0) {
      for (const entry of jointClones) {
        if (!entry.clone || entry.clone.destroyed) continue;
        const [fx, fy] = entry.fixedPoint;
        entry.clone.document.c = entry.endpointIndex === 0
          ? [pt[0], pt[1], fx, fy]
          : [fx, fy, pt[0], pt[1]];
        entry.clone.renderFlags.set({ refreshLine: true });
      }
    }

    return result;
  }

  if (destination && origin && shouldSnapEndpoint(event)) {
    const p0 = fixed ? this.coords.slice(0, 2) : this.coords.slice(2, 4);
    const rawTarget = {
      x: destination.x + (p0[0] - origin.x),
      y: destination.y + (p0[1] - origin.y)
    };
    const hit = findClosestWallEndpoint(rawTarget, snapExclude);
    if (hit) {
      const dx = hit.x - p0[0];
      const dy = hit.y - p0[1];
      for (const clone of clones) {
        const origC = clone._original.document.c;
        clone.document.c = [origC[0] + dx, origC[1] + dy, origC[2] + dx, origC[3] + dy];
        clone.renderFlags.set({ refreshLine: true });
      }
      showSnapIndicator(hit.x, hit.y);
    } else {
      clearSnapIndicator();
    }
  } else {
    clearSnapIndicator();
  }

  return result;
}

function commitWallChanges(layer, updates, collapsedIds) {
  (async () => {
    try {
      if (updates.length > 0) {
        await canvas.scene.updateEmbeddedDocuments('Wall', updates);
      }
      if (collapsedIds.length > 0) {
        await canvas.scene.deleteEmbeddedDocuments('Wall', collapsedIds);
      }
    } catch (err) {
      console.error(`${MODULE_ID} | Easy Wall failed to commit dragged walls:`, err);
    } finally {
      layer.clearPreviewContainer();
    }
  })();
}

function wallOnDragLeftDropWrapper(wrapped, event) {
  clearSnapIndicator();
  const interaction = event?.interactionData;
  const clones = interaction?.clones;
  if (!Array.isArray(clones) || clones.length === 0) {
    return wrapped.call(this, event);
  }

  const { destination, fixed, origin } = interaction;
  const snapExclude = interaction._ppSnapExclude ?? { excludeWallIds: new Set([this.id]), excludePoints: null };
  const jointClones = Array.isArray(interaction._ppJointClones) ? interaction._ppJointClones : [];

  if (clones.length === 1) {
    const snapHit = (destination && shouldSnapEndpoint(event))
      ? findClosestWallEndpoint(destination, snapExclude)
      : null;

    if (!snapHit && jointClones.length === 0) {
      return wrapped.call(this, event);
    }

    const pt = snapHit
      ? [snapHit.x, snapHit.y]
      : this.layer._getWallEndpointCoordinates(destination, { snap: !event.shiftKey });

    const p0 = fixed ? this.coords.slice(2, 4) : this.coords.slice(0, 2);
    const primaryCoords = fixed ? [pt[0], pt[1], p0[0], p0[1]] : [p0[0], p0[1], pt[0], pt[1]];

    const updates = [];
    const collapsedIds = [];
    const primaryOriginal = clones[0]._original;

    if (primaryCoords[0] === primaryCoords[2] && primaryCoords[1] === primaryCoords[3]) {
      collapsedIds.push(primaryOriginal.id);
    } else {
      this.layer._last.point = pt;
      const origC = primaryOriginal.document.c;
      if (
        origC[0] !== primaryCoords[0] ||
        origC[1] !== primaryCoords[1] ||
        origC[2] !== primaryCoords[2] ||
        origC[3] !== primaryCoords[3]
      ) {
        updates.push({ _id: primaryOriginal.id, c: primaryCoords });
      }
    }

    for (const entry of jointClones) {
      const [fx, fy] = entry.fixedPoint;
      const nextCoords = entry.endpointIndex === 0
        ? [pt[0], pt[1], fx, fy]
        : [fx, fy, pt[0], pt[1]];

      if (nextCoords[0] === nextCoords[2] && nextCoords[1] === nextCoords[3]) {
        collapsedIds.push(entry.original.id);
      } else {
        const origC = entry.original.document.c;
        if (
          origC[0] !== nextCoords[0] ||
          origC[1] !== nextCoords[1] ||
          origC[2] !== nextCoords[2] ||
          origC[3] !== nextCoords[3]
        ) {
          updates.push({ _id: entry.original.id, c: nextCoords });
        }
      }
    }

    if (updates.length === 0 && collapsedIds.length === 0) return;

    interaction.clearPreviewContainer = false;
    commitWallChanges(this.layer, updates, collapsedIds);
    return;
  }

  if (destination && origin && shouldSnapEndpoint(event)) {
    const p0 = fixed ? this.coords.slice(0, 2) : this.coords.slice(2, 4);
    const rawTarget = {
      x: destination.x + (p0[0] - origin.x),
      y: destination.y + (p0[1] - origin.y)
    };
    const hit = findClosestWallEndpoint(rawTarget, snapExclude);
    if (hit) {
      const dx = hit.x - p0[0];
      const dy = hit.y - p0[1];
      if (dx === 0 && dy === 0) return;

      const updates = clones.map(clone => {
        const c = clone._original.document.c;
        return { _id: clone._original.id, c: [c[0] + dx, c[1] + dy, c[2] + dx, c[3] + dy] };
      });
      interaction.clearPreviewContainer = false;
      commitWallChanges(this.layer, updates, []);
      return;
    }
  }

  return wrapped.call(this, event);
}

function wallFinalizeDragLeftWrapper(wrapped, event) {
  clearSnapIndicator();
  if (event?.interactionData?.clearPreviewContainer !== false) {
    clearActiveJointOriginals();
  }
  if (event?.interactionData) {
    event.interactionData._ppJointClones = null;
    event.interactionData._ppSnapExclude = null;
  }
  return wrapped.call(this, event);
}

function wallGetTargetAlphaWrapper(wrapped) {
  const baseAlpha = wrapped.call(this);
  if (this._ppJointDragging) return 0.4;
  if (this._ppJointPreview) return 0.8;
  return baseAlpha;
}

/* -------------------------------------------- */
/*  Safe Prototype Wrapping Helper              */
/* -------------------------------------------- */

function wrapMethod(cls, targetPath, methodName, wrapperFn, type = 'WRAPPER') {
  if (!cls?.prototype || typeof cls.prototype[methodName] !== 'function') return;
  if (typeof libWrapper !== 'undefined') {
    libWrapper.register(MODULE_ID, targetPath, wrapperFn, type);
  } else {
    const orig = cls.prototype[methodName];
    cls.prototype[methodName] = function (...args) {
      return wrapperFn.call(this, orig, ...args);
    };
  }
}

/* -------------------------------------------- */
/*  Dock & Tool Bridge Wiring                   */
/* -------------------------------------------- */

function getDockToggleStates() {
  return {
    chainLock: isChainLockEnabled(),
    snapEndpoint: isEndpointSnapEnabled(),
    jointDrag: isDragTogetherEnabled(),
    gridSnap: Boolean(canvas?.forceSnapVertices),
    crossLayer: isShowOtherLayersEnabled()
  };
}

async function handleDockToggle(toggleId) {
  if (toggleId === 'chainLock') {
    await game.settings.set(MODULE_ID, SETTING_CHAIN_LOCK, !isChainLockEnabled());
  } else if (toggleId === 'snapEndpoint') {
    await game.settings.set(MODULE_ID, SETTING_SNAP_ENDPOINT, !isEndpointSnapEnabled());
  } else if (toggleId === 'jointDrag') {
    await game.settings.set(MODULE_ID, SETTING_DRAG_TOGETHER, !isDragTogetherEnabled());
  } else if (toggleId === 'gridSnap') {
    if (canvas) {
      canvas.forceSnapVertices = !canvas.forceSnapVertices;
      if (ui.controls?.tools?.snap) {
        ui.controls.tools.snap.active = canvas.forceSnapVertices;
      }
    }
  } else if (toggleId === 'crossLayer') {
    const next = !isShowOtherLayersEnabled();
    await game.settings.set(MODULE_ID, SETTING_SHOW_OTHER_LAYERS, next);
    applyCrossLayerGhosting(next);
  }
}

function handleWallsLayerActivation(active) {
  if (!game.user?.isGM || !isEasyWallEnabled()) return;
  if (active) {
    if (isAutoOpenDockEnabled()) openEasyWallDock();
    applyCrossLayerGhosting(isShowOtherLayersEnabled());
  } else {
    deactivateCustomTool();
    closeEasyWallDock();
    applyCrossLayerGhosting(false);
  }
}

/* -------------------------------------------- */
/*  API & Lifecycle Hooks                       */
/* -------------------------------------------- */

function registerApi() {
  const mod = game.modules?.get(MODULE_ID);
  if (!mod) return;
  mod.api ??= {};
  mod.api.easyWall = {
    placeSceneBorderWalls,
    findClosestWallEndpoint,
    openDock: openEasyWallDock,
    closeDock: closeEasyWallDock,
    toggleDock: toggleEasyWallDock,
    state: wallToolState
  };
}

Hooks.once('init', () => {
  setToolHooks({
    findClosestEndpoint: pt => findClosestWallEndpoint(pt),
    isEndpointSnapEnabled,
    isSplitAtTJunctionEnabled,
    isCrossLayerEnabled: isShowOtherLayersEnabled
  });

  setDockHooks({
    placeSceneBorderWalls,
    getToggleStates: getDockToggleStates,
    toggleSetting: handleDockToggle
  });

  game.settings.register(MODULE_ID, SETTING_ENABLE, {
    name: 'EASYWALL.Enable',
    hint: 'EASYWALL.EnableHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: enabled => {
      clearSnapIndicator();
      if (!enabled) {
        deactivateCustomTool();
        closeEasyWallDock();
        applyCrossLayerGhosting(false);
      }
      refreshSceneControls();
    }
  });

  game.settings.register(MODULE_ID, SETTING_TIDY_TOOLBAR, {
    name: 'EASYWALL.TidyToolbar',
    hint: 'EASYWALL.TidyToolbarHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshSceneControls
  });

  game.settings.register(MODULE_ID, SETTING_AUTO_OPEN_DOCK, {
    name: 'EASYWALL.AutoOpenDock',
    hint: 'EASYWALL.AutoOpenDockHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_CHAIN_LOCK, {
    name: 'EASYWALL.ChainLock',
    hint: 'EASYWALL.ChainLockHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshEasyWallDock
  });

  game.settings.register(MODULE_ID, SETTING_AUTO_END_VERTEX, {
    name: 'EASYWALL.AutoEndChainOnVertex',
    hint: 'EASYWALL.AutoEndChainOnVertexHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_SNAP_ENDPOINT, {
    name: 'EASYWALL.SnapEndpoint',
    hint: 'EASYWALL.SnapEndpointHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: () => {
      clearSnapIndicator();
      refreshEasyWallDock();
    }
  });

  game.settings.register(MODULE_ID, SETTING_SNAP_DISTANCE, {
    name: 'EASYWALL.SnapDistance',
    hint: 'EASYWALL.SnapDistanceHint',
    scope: 'world',
    config: false,
    type: Number,
    range: { min: 5, max: 50, step: 1 },
    default: DEFAULT_SNAP_DISTANCE
  });

  game.settings.register(MODULE_ID, SETTING_SNAP_WITH_SHIFT, {
    name: 'EASYWALL.SnapWithShift',
    hint: 'EASYWALL.SnapWithShiftHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_DRAG_TOGETHER, {
    name: 'EASYWALL.DragTogether',
    hint: 'EASYWALL.DragTogetherHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshEasyWallDock
  });

  game.settings.register(MODULE_ID, SETTING_DRAG_TOLERANCE, {
    name: 'EASYWALL.DragTolerance',
    hint: 'EASYWALL.DragToleranceHint',
    scope: 'world',
    config: false,
    type: Number,
    range: { min: 0, max: 10, step: 1 },
    default: DEFAULT_DRAG_TOLERANCE
  });

  game.settings.register(MODULE_ID, SETTING_SPLIT_T_JUNCTION, {
    name: 'EASYWALL.SplitAtTJunction',
    hint: 'EASYWALL.SplitAtTJunctionHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_SHOW_OTHER_LAYERS, {
    name: 'EASYWALL.ShowOtherLayers',
    hint: 'EASYWALL.ShowOtherLayersHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: false,
    onChange: val => {
      applyCrossLayerGhosting(val);
      refreshEasyWallDock();
    }
  });

  game.settings.register(MODULE_ID, SETTING_DOCK_POS, {
    name: 'Easy Wall Dock Position',
    scope: 'client',
    config: false,
    type: Object,
    default: null
  });

  registerApi();
});

Hooks.once('setup', () => {
  const WallsLayerClass = CONFIG.Canvas?.layers?.walls?.layerClass ?? foundry.canvas?.layers?.WallsLayer;
  const WallClass = CONFIG.Wall?.objectClass ?? foundry.canvas?.placeables?.Wall;

  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype._createDragPreviewData',
    '_createDragPreviewData',
    wallsLayerCreateDragPreviewDataWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype._onDragLeftMove',
    '_onDragLeftMove',
    wallsLayerOnDragLeftMoveWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype._onDragLeftDrop',
    '_onDragLeftDrop',
    wallsLayerOnDragLeftDropWrapper,
    'MIXED'
  );
  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype._commitDragLeftDrop',
    '_commitDragLeftDrop',
    wallsLayerCommitDragLeftDropWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype._onDragLeftCancel',
    '_onDragLeftCancel',
    wallsLayerOnDragLeftCancelWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallsLayerClass,
    'CONFIG.Canvas.layers.walls.layerClass.prototype.clearPreviewContainer',
    'clearPreviewContainer',
    wallsLayerClearPreviewContainerWrapper,
    'WRAPPER'
  );

  wrapMethod(
    WallClass,
    'CONFIG.Wall.objectClass.prototype._initializeDragLeft',
    '_initializeDragLeft',
    wallInitializeDragLeftWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallClass,
    'CONFIG.Wall.objectClass.prototype._onDragLeftMove',
    '_onDragLeftMove',
    wallOnDragLeftMoveWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallClass,
    'CONFIG.Wall.objectClass.prototype._onDragLeftDrop',
    '_onDragLeftDrop',
    wallOnDragLeftDropWrapper,
    'MIXED'
  );
  wrapMethod(
    WallClass,
    'CONFIG.Wall.objectClass.prototype._finalizeDragLeft',
    '_finalizeDragLeft',
    wallFinalizeDragLeftWrapper,
    'WRAPPER'
  );
  wrapMethod(
    WallClass,
    'CONFIG.Wall.objectClass.prototype._getTargetAlpha',
    '_getTargetAlpha',
    wallGetTargetAlphaWrapper,
    'WRAPPER'
  );
});

Hooks.once('ready', registerApi);

Hooks.on('canvasReady', () => {
  if (canvas?.activeLayer === canvas?.walls) {
    handleWallsLayerActivation(true);
  }
});

Hooks.on('canvasTearDown', () => {
  deactivateCustomTool();
  closeEasyWallDock();
  destroySnapIndicator();
  destroyToolOverlay();
  clearActiveJointOriginals();
  applyCrossLayerGhosting(false);
});

Hooks.on('controlWall', () => {
  refreshBatchAppIfOpen();
});

// Ensure clicking Select or Draw Walls in the left toolbar ALWAYS exits any active custom Easy Wall tool,
// even if Foundry's SceneControls already considered `select` the active native tool.
Hooks.on('renderSceneControls', (_app, element) => {
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root || root.dataset.ppEwBound) return;
  root.dataset.ppEwBound = '1';
  root.addEventListener('click', ev => {
    const btn = ev.target?.closest?.('button.tool[data-tool]');
    if (!btn) return;
    const tName = btn.dataset.tool;
    if (tName === 'select' || tName === 'wall') {
      deactivateCustomTool();
      if (isEasyWallDockOpen()) refreshEasyWallDock();
    }
  }, true);
});

// Tidy up the left Wall toolbar & wire automatic dock open/close on Walls layer transitions
Hooks.on('getSceneControlButtons', controls => {
  if (!isEasyWallEnabled() || !game.user?.isGM) return;

  const wallsCtrl = controls?.walls;
  if (wallsCtrl?.tools && typeof wallsCtrl.tools === 'object' && !Array.isArray(wallsCtrl.tools)) {
    // 1. Tidy left Wall toolbar: hide wall types & clutter (everything lives cleanly in the bottom-left Dock)
    if (isTidyToolbarEnabled()) {
      for (const toolKey of TIDY_HIDDEN_WALL_TOOLS) {
        if (wallsCtrl.tools[toolKey]) {
          wallsCtrl.tools[toolKey].visible = false;
        }
      }
    }

    // 2. Add compact Easy Wall Dock toggle button right below Select & Draw Walls
    const visibleOrders = Object.values(wallsCtrl.tools)
      .filter(t => t?.visible !== false)
      .map(t => Number(t?.order))
      .filter(Number.isFinite);
    const nextOrder = visibleOrders.length > 0 ? Math.max(...visibleOrders) + 1 : 3;

    wallsCtrl.tools[DOCK_TOOL_NAME] = {
      name: DOCK_TOOL_NAME,
      order: nextOrder,
      title: 'EASYWALL.DockToggleTitle',
      icon: 'fa-solid fa-compass-drafting',
      visible: true,
      button: true,
      onChange: () => {
        toggleEasyWallDock();
      }
    };

    // 3. Wrap walls control onChange / onToolChange to auto-open/close dock and sync active highlight
    const prevOnChange = wallsCtrl.onChange;
    wallsCtrl.onChange = (event, active) => {
      prevOnChange?.(event, active);
      handleWallsLayerActivation(Boolean(active));
    };

    const prevOnToolChange = wallsCtrl.onToolChange;
    wallsCtrl.onToolChange = (event, tool, active) => {
      prevOnToolChange?.(event, tool, active);
      if (active && (tool?.name === 'wall' || (tool?.name === 'select' && event?.isTrusted))) {
        deactivateCustomTool();
      }
      if (isEasyWallDockOpen()) refreshEasyWallDock();
    };
  }

  // Also offer a 1-click "Drawings -> Walls" button on the Drawings layer
  const drawingsTools = controls?.drawings?.tools;
  if (drawingsTools && typeof drawingsTools === 'object' && !Array.isArray(drawingsTools)) {
    const orders = Object.values(drawingsTools).map(t => Number(t?.order)).filter(Number.isFinite);
    drawingsTools[DRAWINGS_CONVERT_TOOL] = {
      name: DRAWINGS_CONVERT_TOOL,
      order: orders.length > 0 ? Math.max(...orders) + 1 : 10,
      title: 'EASYWALL.Tools.ConvertDrawings',
      icon: 'fa-solid fa-wand-magic-sparkles',
      visible: true,
      button: true,
      onChange: () => {
        convertSelectedDrawingsToWalls();
      }
    };
  }
});
