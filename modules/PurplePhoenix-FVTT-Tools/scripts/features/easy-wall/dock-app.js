// Compact, movable bottom-left Easy Wall Dock (ApplicationV2).
// Auto-opens on the Walls layer, auto-closes when leaving it, remembers dragged position,
// keeps normal mouse wheel 100% free for zooming, and auto-expands clickable Wall Type
// buttons whenever Retype Wall or Paint Wall Type is active.

import {
  WALL_PRESETS,
  DOOR_CARVE_TYPES,
  getPresetMeta,
  buildPresetWallData
} from './presets.js';
import {
  wallToolState,
  subscribeWallToolState,
  notifyWallToolState,
  activateCustomTool,
  deactivateCustomTool,
  applyPresetSelection,
  cycleOneWayMode,
  setOneWayMode,
  convertSelectedDrawingsToWalls,
  commitActiveMerge,
  getMergePickedCount,
  clearMergeSelection,
  fillAllSceneGaps,
  renderFillGapsOverlay,
  hasStagedShape,
  commitStagedShape,
  discardStagedShape
} from './tools-controller.js';
import {
  openBatchWallProperties,
  openWallReviewDialog
} from './dialogs.js';

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';
const SETTING_DOCK_POS = 'easyWallDockPos';

const DRAW_MAIN_TOOLS = [
  { id: 'wall', icon: 'fa-sharp fa-solid fa-share-nodes', labelKey: 'EASYWALL.Tools.DrawWalls', native: true },
  { id: 'ellipse', icon: 'fa-regular fa-circle', labelKey: 'EASYWALL.Tools.Ellipse' },
  { id: 'rectangle', icon: 'fa-regular fa-square', labelKey: 'EASYWALL.Tools.Rectangle' },
  { id: 'arc', icon: 'fa-solid fa-bezier-curve', labelKey: 'EASYWALL.Tools.Arc' },
  { id: 'freehand', icon: 'fa-solid fa-signature', labelKey: 'EASYWALL.Tools.Freehand' },
  { id: 'sceneBorder', icon: 'fa-solid fa-border-outer', labelKey: 'EASYWALL.Tools.SceneBorder', actionOnly: true }
];

const DRAW_EXTRA_TOOLS = [
  { id: 'quadBezier', icon: 'fa-solid fa-wave-square', labelKey: 'EASYWALL.Tools.QuadBezier' },
  { id: 'cubicBezier', icon: 'fa-solid fa-bezier-curve', labelKey: 'EASYWALL.Tools.CubicBezier' },
  { id: 'polygon', icon: 'fa-solid fa-draw-polygon', labelKey: 'EASYWALL.Tools.Polygon' },
  { id: 'spline', icon: 'fa-solid fa-route', labelKey: 'EASYWALL.Tools.Spline' },
  { id: 'convertDrawings', icon: 'fa-solid fa-wand-magic-sparkles', labelKey: 'EASYWALL.Tools.ConvertDrawings', actionOnly: true }
];

const EDIT_MAIN_TOOLS = [
  { id: 'split', icon: 'fa-solid fa-scissors', labelKey: 'EASYWALL.Tools.SplitWall' },
  { id: 'doorWindow', icon: 'fa-solid fa-door-open', labelKey: 'EASYWALL.Tools.DoorWindow' },
  { id: 'retype', icon: 'fa-solid fa-paintbrush', labelKey: 'EASYWALL.Tools.RetypeWall' },
  { id: 'paint', icon: 'fa-solid fa-fill-drip', labelKey: 'EASYWALL.Tools.PaintWall' }
];

const EDIT_EXTRA_TOOLS = [
  { id: 'merge', icon: 'fa-solid fa-object-ungroup', labelKey: 'EASYWALL.Tools.MergeWalls' },
  { id: 'fillGaps', icon: 'fa-solid fa-magnet', labelKey: 'EASYWALL.Tools.FillGaps' },
  { id: 'batchProps', icon: 'fa-solid fa-sliders', labelKey: 'EASYWALL.Tools.BatchProps', actionOnly: true },
  { id: 'wallReview', icon: 'fa-solid fa-clipboard-check', labelKey: 'EASYWALL.Tools.WallReview', actionOnly: true }
];

let dockInstance = null;
let dockHooks = {
  placeSceneBorderWalls: null,
  getToggleStates: () => ({}),
  toggleSetting: async () => {}
};

export function setDockHooks(hooks) {
  Object.assign(dockHooks, hooks);
}

function ensureDockStyles() {
  if (document.getElementById('pp-ew-dock-styles')) return;
  const style = document.createElement('style');
  style.id = 'pp-ew-dock-styles';
  style.textContent = `
    #pp-easy-wall-dock,
    .pp-easy-wall-dock {
      position: fixed;
      z-index: 65;
      width: 392px;
      max-width: calc(100vw - 24px);
      background: rgba(16, 17, 24, 0.94);
      border: 1px solid rgba(192, 132, 252, 0.42);
      border-radius: 10px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.58);
      color: #f1f5f9;
      font-family: var(--font-primary, Signika, sans-serif);
      backdrop-filter: blur(8px);
      user-select: none;
      overflow: visible;
    }
    #pp-easy-wall-dock .window-content,
    .pp-easy-wall-dock .window-content {
      padding: 0 !important;
      margin: 0 !important;
      background: transparent !important;
      overflow: visible !important;
    }
    .pp-ewd-dock-wrap {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 9px 9px 9px;
    }
    .pp-ewd-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 6px;
      margin: -7px -9px 0 -9px;
      background: rgba(155, 89, 182, 0.18);
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 9px 9px 0 0;
      cursor: grab;
    }
    .pp-ewd-header:active {
      cursor: grabbing;
    }
    .pp-ewd-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      font-size: 0.84rem;
      letter-spacing: 0.02em;
      color: #e9d5ff;
      white-space: nowrap;
    }
    .pp-ewd-toggles {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      position: relative;
    }
    #pp-easy-wall-dock button.pp-ewd-hdr-btn {
      width: 24px;
      height: 24px !important;
      min-height: 24px !important;
      padding: 0 !important;
      margin: 0 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(0, 0, 0, 0.25);
      color: rgba(241, 245, 249, 0.72);
      font-size: 0.76rem;
      line-height: 1 !important;
      cursor: pointer;
    }
    #pp-easy-wall-dock button.pp-ewd-hdr-btn:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }
    #pp-easy-wall-dock button.pp-ewd-hdr-btn.active {
      background: rgba(155, 89, 182, 0.42);
      border-color: rgba(192, 132, 252, 0.9);
      color: #ffffff;
    }
    .pp-ewd-section {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .pp-ewd-sec-label {
      font-size: 0.68rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      opacity: 0.62;
      line-height: 1.1;
    }
    .pp-ewd-tool-row {
      display: flex;
      align-items: stretch;
      gap: 4px;
      flex-wrap: nowrap;
    }
    .pp-ewd-extra-row {
      display: flex;
      align-items: stretch;
      gap: 4px;
      flex-wrap: wrap;
      padding: 5px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.09);
    }
    #pp-easy-wall-dock button.pp-ewd-tool-btn {
      flex: 1 1 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      height: auto !important;
      min-height: 42px;
      padding: 4px 3px !important;
      margin: 0 !important;
      line-height: 1.1 !important;
      white-space: normal !important;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.04);
      color: #e2e8f0;
      font-size: 0.69rem;
      font-weight: 600;
      text-align: center;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    #pp-easy-wall-dock button.pp-ewd-tool-btn i {
      font-size: 0.9rem;
      margin: 0 !important;
    }
    #pp-easy-wall-dock button.pp-ewd-tool-btn:hover {
      background: rgba(255, 255, 255, 0.1);
      border-color: rgba(255, 255, 255, 0.25);
    }
    #pp-easy-wall-dock button.pp-ewd-tool-btn.active {
      background: rgba(155, 89, 182, 0.36);
      border-color: rgba(192, 132, 252, 0.95);
      color: #ffffff;
      box-shadow: 0 0 0 1px rgba(192, 132, 252, 0.35);
    }
    #pp-easy-wall-dock button.pp-ewd-more-btn {
      flex: 0 0 34px;
      min-width: 34px;
      background: rgba(0, 0, 0, 0.28);
    }
    #pp-easy-wall-dock button.pp-ewd-extra-btn {
      flex: 1 1 calc(33.33% - 4px);
      min-height: 30px;
      flex-direction: row;
      gap: 5px;
      padding: 4px 6px !important;
      font-size: 0.72rem;
    }
    .pp-ewd-type-bar {
      display: flex;
      align-items: center;
      gap: 5px;
      padding-top: 2px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    #pp-easy-wall-dock button.pp-ewd-type-trigger {
      flex: 1 1 auto;
      display: inline-flex;
      align-items: center;
      justify-content: space-between;
      gap: 7px;
      height: auto !important;
      min-height: 30px;
      padding: 4px 9px !important;
      margin: 0 !important;
      line-height: 1.2 !important;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(0, 0, 0, 0.32);
      color: #ffffff;
      font-size: 0.78rem;
      font-weight: 700;
      cursor: pointer;
    }
    #pp-easy-wall-dock button.pp-ewd-type-trigger:hover {
      border-color: rgba(192, 132, 252, 0.75);
    }
    .pp-ewd-swatch {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      border: 1px solid rgba(0, 0, 0, 0.65);
      flex: 0 0 10px;
    }
    #pp-easy-wall-dock button.pp-ewd-mini-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: auto !important;
      min-height: 30px;
      padding: 4px 8px !important;
      margin: 0 !important;
      line-height: 1.2 !important;
      white-space: nowrap;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(0, 0, 0, 0.28);
      color: #e2e8f0;
      font-size: 0.74rem;
      font-weight: 600;
      cursor: pointer;
    }
    #pp-easy-wall-dock button.pp-ewd-mini-btn.active {
      background: rgba(245, 158, 11, 0.28);
      border-color: rgba(245, 158, 11, 0.85);
      color: #fde68a;
    }
    .pp-ewd-preset-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
      padding: 5px;
      border-radius: 6px;
      background: rgba(0, 0, 0, 0.32);
      border: 1px solid rgba(192, 132, 252, 0.28);
    }
    .pp-ewd-preset-icon {
      width: 14px;
      text-align: center;
      font-size: 0.82rem;
      flex: 0 0 14px;
      margin: 0 !important;
      filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.75));
    }
    #pp-easy-wall-dock button.pp-ewd-confirm-btn {
      background: rgba(34, 197, 94, 0.28);
      border-color: rgba(74, 222, 128, 0.85);
      color: #dcfce7;
    }
    #pp-easy-wall-dock button.pp-ewd-confirm-btn:hover {
      background: rgba(34, 197, 94, 0.42);
    }
    #pp-easy-wall-dock button.pp-ewd-preset-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: auto !important;
      min-height: 29px;
      padding: 4px 7px !important;
      margin: 0 !important;
      line-height: 1.15 !important;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.04);
      color: #e2e8f0;
      font-size: 0.73rem;
      font-weight: 600;
      cursor: pointer;
    }
    #pp-easy-wall-dock button.pp-ewd-preset-btn:hover {
      background: rgba(255, 255, 255, 0.1);
    }
    #pp-easy-wall-dock button.pp-ewd-preset-btn.active {
      background: rgba(155, 89, 182, 0.38);
      border-color: rgba(192, 132, 252, 0.95);
      color: #ffffff;
    }
    .pp-ewd-context {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      padding: 5px 7px;
      border-radius: 6px;
      background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.32);
      font-size: 0.74rem;
    }
    .pp-ewd-stepper {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    #pp-easy-wall-dock button.pp-ewd-step-btn {
      width: 22px;
      height: 22px !important;
      min-height: 22px !important;
      padding: 0 !important;
      margin: 0 !important;
      line-height: 1 !important;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(0, 0, 0, 0.3);
      color: #ffffff;
      cursor: pointer;
    }
    .pp-ewd-util-menu {
      position: absolute;
      top: 28px;
      right: 0;
      z-index: 20;
      min-width: 175px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 5px;
      border-radius: 7px;
      background: rgba(16, 17, 24, 0.98);
      border: 1px solid rgba(255, 255, 255, 0.18);
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.65);
    }
    #pp-easy-wall-dock button.pp-ewd-util-item {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: auto !important;
      min-height: 28px;
      padding: 4px 8px !important;
      margin: 0 !important;
      line-height: 1.2 !important;
      border-radius: 5px;
      border: none;
      background: transparent;
      color: #e2e8f0;
      font-size: 0.76rem;
      text-align: left;
      cursor: pointer;
    }
    #pp-easy-wall-dock button.pp-ewd-util-item:hover {
      background: rgba(255, 255, 255, 0.1);
    }
    #pp-easy-wall-dock button.pp-ewd-util-item.danger {
      color: #fca5a5;
    }
  `;
  document.head.appendChild(style);
}

function getSavedDockPos() {
  try {
    const val = game.settings.get(MODULE_ID, SETTING_DOCK_POS);
    if (val && Number.isFinite(val.left) && Number.isFinite(val.top)) return val;
  } catch (_e) {}
  return null;
}

async function saveDockPos(pos) {
  try {
    await game.settings.set(MODULE_ID, SETTING_DOCK_POS, pos);
  } catch (_e) {}
}

function computeDefaultBottomLeftPos(elHeight = 290) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const left = 112;
  const top = Math.max(16, vh - elHeight - 24);
  return {
    left: Math.min(left, Math.max(12, vw - 404)),
    top: Math.min(top, Math.max(12, vh - 120))
  };
}

function clampToViewport(left, top, width = 392, height = 260) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  return {
    left: Math.round(Math.clamp(left, 8, Math.max(8, vw - width - 8))),
    top: Math.round(Math.clamp(top, 8, Math.max(8, vh - height - 8)))
  };
}

export class EasyWallDockApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: 'pp-easy-wall-dock',
    classes: ['pp-easy-wall-dock'],
    tag: 'aside',
    window: {
      frame: false,
      positioned: false
    }
  };

  constructor(options = {}) {
    super(options);
    this.showDrawExtras = false;
    this.showEditExtras = false;
    this.showPresetsManual = false;
    this.showUtilMenu = false;
    this._unsub = null;
  }

  #getActiveToolKey() {
    if (wallToolState.activeTool) return wallToolState.activeTool;
    if (ui?.controls?.control?.name === 'walls') {
      return ui.controls.tool?.name || 'select';
    }
    return 'select';
  }

  #renderStagedActionsHtml() {
    if (!hasStagedShape()) return '';
    const esc = foundry.utils.escapeHTML;
    const loc = k => game.i18n.localize(k);
    return `
      <span style="display:inline-flex;gap:4px;">
        <button type="button" class="pp-ewd-mini-btn pp-ewd-confirm-btn" data-ew-action="commitStaged" title="${esc(loc('EASYWALL.Ctx.BuildHint'))}">
          <i class="fa-solid fa-check" inert></i>
          <span>${esc(loc('EASYWALL.Ctx.BuildBtn'))}</span>
        </button>
        <button type="button" class="pp-ewd-mini-btn" data-ew-action="discardStaged" title="${esc(loc('Cancel'))}">
          <i class="fa-solid fa-xmark" inert></i>
        </button>
      </span>
    `;
  }

  #renderContextStrip(activeTool) {
    const esc = foundry.utils.escapeHTML;
    const loc = k => game.i18n.localize(k);
    const stagedBtns = this.#renderStagedActionsHtml();

    if (activeTool === 'doorWindow') {
      const typeBtns = DOOR_CARVE_TYPES.map(dt => `
        <button type="button" class="pp-ewd-mini-btn ${wallToolState.doorType === dt.id ? 'active' : ''}" data-ew-door-type="${dt.id}" title="${esc(loc(dt.labelKey))}">
          <i class="${dt.icon}" inert></i>
          <span>${esc(loc(dt.labelKey))}</span>
        </button>
      `).join('');
      return `
        <div class="pp-ewd-context">
          <div style="display:flex;gap:3px;flex-wrap:wrap;width:100%;">${typeBtns}</div>
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:6px;">
            <span class="pp-ewd-stepper">
              <span>${esc(loc('EASYWALL.Ctx.Width'))}:</span>
              <button type="button" class="pp-ewd-step-btn" data-ew-step="doorWidth:-0.25">−</button>
              <strong style="min-width:46px;text-align:center;">${wallToolState.doorWidthGrid.toFixed(2)} sq</strong>
              <button type="button" class="pp-ewd-step-btn" data-ew-step="doorWidth:0.25">+</button>
            </span>
            <span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.DoorWheelHint'))}</span>
          </div>
        </div>
      `;
    }

    if (activeTool === 'paint') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper" style="flex:1 1 auto;">
            <span>${esc(loc('EASYWALL.Ctx.Brush'))}:</span>
            <input type="range" min="15" max="250" step="5" value="${wallToolState.paintBrushPx}" data-ew-brush-slider style="flex:1 1 90px;min-width:70px;">
            <strong style="min-width:42px;text-align:right;">${wallToolState.paintBrushPx} px</strong>
          </span>
          <span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.ZoomFreeHint'))}</span>
        </div>
      `;
    }

    if (activeTool === 'retype') {
      return `
        <div class="pp-ewd-context">
          <span>${esc(loc('EASYWALL.Ctx.RetypeHint'))}</span>
          <span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.ZoomFreeHint'))}</span>
        </div>
      `;
    }

    if (activeTool === 'ellipse') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Segments'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="ellipseSegments:-2">−</button>
            <strong style="min-width:24px;text-align:center;">${wallToolState.ellipseSegments}</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="ellipseSegments:2">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.EllipseHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'rectangle') {
      return `
        <div class="pp-ewd-context">
          <span>${esc(loc('EASYWALL.Ctx.RectangleHint'))}</span>
          ${stagedBtns}
        </div>
      `;
    }

    if (activeTool === 'arc') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Segments'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="arcSegments:-1">−</button>
            <strong style="min-width:24px;text-align:center;">${wallToolState.arcSegments}</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="arcSegments:1">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.ArcHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'quadBezier' || activeTool === 'cubicBezier') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Segments'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="bezierSegments:-1">−</button>
            <strong style="min-width:24px;text-align:center;">${wallToolState.bezierSegments}</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="bezierSegments:1">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc(activeTool === 'cubicBezier' ? 'EASYWALL.Ctx.CubicHint' : 'EASYWALL.Ctx.QuadHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'polygon') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Sides'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="polygonSides:-1">−</button>
            <strong style="min-width:24px;text-align:center;">${wallToolState.polygonSides}</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="polygonSides:1">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.PolygonHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'freehand') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Smoothing'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="freehandTolerance:-2">−</button>
            <strong style="min-width:34px;text-align:center;">${wallToolState.freehandTolerance} px</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="freehandTolerance:2">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.FreehandHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'spline') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Segments'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="splineSegments:-1">−</button>
            <strong style="min-width:24px;text-align:center;">${wallToolState.splineSegments}</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="splineSegments:1">+</button>
          </span>
          ${stagedBtns || `<span style="opacity:0.75;font-size:0.7rem;">${esc(loc('EASYWALL.Ctx.SplineHint'))}</span>`}
        </div>
      `;
    }

    if (activeTool === 'split') {
      return `<div class="pp-ewd-context"><span>${esc(loc('EASYWALL.Ctx.SplitHint'))}</span></div>`;
    }

    if (activeTool === 'fillGaps') {
      return `
        <div class="pp-ewd-context">
          <span class="pp-ewd-stepper">
            <span>${esc(loc('EASYWALL.Ctx.Tolerance'))}:</span>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="gapTolerancePx:-5">−</button>
            <strong style="min-width:36px;text-align:center;">${wallToolState.gapTolerancePx} px</strong>
            <button type="button" class="pp-ewd-step-btn" data-ew-step="gapTolerancePx:5">+</button>
          </span>
          <button type="button" class="pp-ewd-mini-btn" data-ew-action="fillAllGaps">
            <i class="fa-solid fa-magnet" inert></i>
            <span>${esc(loc('EASYWALL.Ctx.FillAllBtn'))}</span>
          </button>
        </div>
      `;
    }

    if (activeTool === 'merge') {
      const picked = getMergePickedCount();
      return `
        <div class="pp-ewd-context">
          <span>${esc(game.i18n.format('EASYWALL.Ctx.MergeCount', { count: picked }))}</span>
          <span style="display:inline-flex;gap:4px;">
            <button type="button" class="pp-ewd-mini-btn" data-ew-action="commitMerge" ${picked < 2 ? 'disabled' : ''}>
              <i class="fa-solid fa-check" inert></i>
              <span>${esc(loc('EASYWALL.Ctx.MergeBtn'))}</span>
            </button>
            <button type="button" class="pp-ewd-mini-btn" data-ew-action="clearMerge">
              <i class="fa-solid fa-xmark" inert></i>
            </button>
          </span>
        </div>
      `;
    }

    return '';
  }

  async _renderHTML() {
    ensureDockStyles();
    const esc = foundry.utils.escapeHTML;
    const loc = k => game.i18n.localize(k);
    const activeTool = this.#getActiveToolKey();
    const toggles = dockHooks.getToggleStates?.() ?? {};
    const activePresetMeta = getPresetMeta(wallToolState.activePreset);

    // Auto-expand clickable Wall Type button list during Retype or Paint so user NEVER fights the mouse wheel!
    const autoShowPresets = activeTool === 'retype' || activeTool === 'paint';
    const presetsExpanded = autoShowPresets || this.showPresetsManual;

    const drawMainHtml = DRAW_MAIN_TOOLS.map(t => `
      <button type="button" class="pp-ewd-tool-btn ${activeTool === t.id ? 'active' : ''}" data-ew-tool="${t.id}" title="${esc(loc(t.labelKey))}">
        <i class="${t.icon}" inert></i>
        <span>${esc(loc(t.labelKey))}</span>
      </button>
    `).join('');

    const drawExtraHtml = this.showDrawExtras ? `
      <div class="pp-ewd-extra-row">
        ${DRAW_EXTRA_TOOLS.map(t => `
          <button type="button" class="pp-ewd-tool-btn pp-ewd-extra-btn ${activeTool === t.id ? 'active' : ''}" data-ew-tool="${t.id}" title="${esc(loc(t.labelKey))}">
            <i class="${t.icon}" inert></i>
            <span>${esc(loc(t.labelKey))}</span>
          </button>
        `).join('')}
      </div>
    ` : '';

    const editMainHtml = EDIT_MAIN_TOOLS.map(t => `
      <button type="button" class="pp-ewd-tool-btn ${activeTool === t.id ? 'active' : ''}" data-ew-tool="${t.id}" title="${esc(loc(t.labelKey))}">
        <i class="${t.icon}" inert></i>
        <span>${esc(loc(t.labelKey))}</span>
      </button>
    `).join('');

    const editExtraHtml = this.showEditExtras ? `
      <div class="pp-ewd-extra-row">
        ${EDIT_EXTRA_TOOLS.map(t => `
          <button type="button" class="pp-ewd-tool-btn pp-ewd-extra-btn ${activeTool === t.id ? 'active' : ''}" data-ew-tool="${t.id}" title="${esc(loc(t.labelKey))}">
            <i class="${t.icon}" inert></i>
            <span>${esc(loc(t.labelKey))}</span>
          </button>
        `).join('')}
      </div>
    ` : '';

    const oneWayBadge = wallToolState.oneWay === 'left'
      ? loc('EASYWALL.OneWay.LeftShort')
      : (wallToolState.oneWay === 'right' ? loc('EASYWALL.OneWay.RightShort') : loc('EASYWALL.OneWay.Label'));

    const presetsGridHtml = presetsExpanded ? `
      <div class="pp-ewd-preset-grid">
        ${WALL_PRESETS.map(p => `
          <button type="button" class="pp-ewd-preset-btn ${wallToolState.activePreset === p.id ? 'active' : ''}" data-ew-preset="${p.id}" title="${esc(loc(p.hintKey))}">
            <i class="${esc(p.icon)} pp-ewd-preset-icon" style="color:${esc(p.color)}" inert></i>
            <span>${esc(loc(p.labelKey))}</span>
          </button>
        `).join('')}
      </div>
    ` : '';

    const utilMenuHtml = this.showUtilMenu ? `
      <div class="pp-ewd-util-menu">
        <button type="button" class="pp-ewd-util-item" data-ew-util="closeDoors">
          <i class="fa-regular fa-door-closed" inert></i>
          <span>${esc(loc('EASYWALL.Util.CloseDoors'))}</span>
        </button>
        <button type="button" class="pp-ewd-util-item" data-ew-util="resetPos">
          <i class="fa-solid fa-arrows-to-dot" inert></i>
          <span>${esc(loc('EASYWALL.Util.ResetDockPos'))}</span>
        </button>
        <button type="button" class="pp-ewd-util-item danger" data-ew-util="clearAll">
          <i class="fa-solid fa-trash" inert></i>
          <span>${esc(loc('EASYWALL.Util.ClearWalls'))}</span>
        </button>
      </div>
    ` : '';

    const ctxHtml = this.#renderContextStrip(activeTool);

    return `
      <div class="pp-ewd-dock-wrap">
        <div class="pp-ewd-header" data-ew-drag-handle>
          <span class="pp-ewd-title">
            <i class="fa-solid fa-block-brick" inert></i>
            <span>Easy Wall</span>
          </span>
          <div class="pp-ewd-toggles">
            <button type="button" class="pp-ewd-hdr-btn ${toggles.chainLock ? 'active' : ''}" data-ew-toggle="chainLock" title="${esc(loc('EASYWALL.Toggle.ChainLock'))}">
              <i class="fa-solid fa-link" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn ${toggles.snapEndpoint ? 'active' : ''}" data-ew-toggle="snapEndpoint" title="${esc(loc('EASYWALL.Toggle.EndpointSnap'))}">
              <i class="fa-solid fa-magnet" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn ${toggles.jointDrag ? 'active' : ''}" data-ew-toggle="jointDrag" title="${esc(loc('EASYWALL.Toggle.JointDrag'))}">
              <i class="fa-solid fa-arrows-up-down-left-right" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn ${toggles.gridSnap ? 'active' : ''}" data-ew-toggle="gridSnap" title="${esc(loc('EASYWALL.Toggle.GridSnap'))}">
              <i class="fa-solid fa-border-all" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn ${toggles.crossLayer ? 'active' : ''}" data-ew-toggle="crossLayer" title="${esc(loc('EASYWALL.Toggle.CrossLayer'))}">
              <i class="fa-solid fa-layer-group" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn ${this.showUtilMenu ? 'active' : ''}" data-ew-toggle-util title="${esc(loc('EASYWALL.Util.Menu'))}">
              <i class="fa-solid fa-ellipsis-vertical" inert></i>
            </button>
            <button type="button" class="pp-ewd-hdr-btn" data-ew-close title="${esc(loc('Close'))}">
              <i class="fa-solid fa-xmark" inert></i>
            </button>
            ${utilMenuHtml}
          </div>
        </div>

        <div class="pp-ewd-section">
          <span class="pp-ewd-sec-label">${esc(loc('EASYWALL.Section.Draw'))}</span>
          <div class="pp-ewd-tool-row">
            ${drawMainHtml}
            <button type="button" class="pp-ewd-tool-btn pp-ewd-more-btn ${this.showDrawExtras ? 'active' : ''}" data-ew-toggle-drawer="draw" title="${esc(loc('EASYWALL.Section.MoreTools'))}">
              <i class="fa-solid ${this.showDrawExtras ? 'fa-chevron-up' : 'fa-plus'}" inert></i>
            </button>
          </div>
          ${drawExtraHtml}
        </div>

        <div class="pp-ewd-section">
          <span class="pp-ewd-sec-label">${esc(loc('EASYWALL.Section.Edit'))}</span>
          <div class="pp-ewd-tool-row">
            ${editMainHtml}
            <button type="button" class="pp-ewd-tool-btn pp-ewd-more-btn ${this.showEditExtras ? 'active' : ''}" data-ew-toggle-drawer="edit" title="${esc(loc('EASYWALL.Section.MoreTools'))}">
              <i class="fa-solid ${this.showEditExtras ? 'fa-chevron-up' : 'fa-plus'}" inert></i>
            </button>
          </div>
          ${editExtraHtml}
        </div>

        <div class="pp-ewd-section">
          <div class="pp-ewd-type-bar">
            <button type="button" class="pp-ewd-type-trigger" data-ew-toggle-presets title="${esc(loc('EASYWALL.Section.WallTypeTip'))}">
              <span style="display:inline-flex;align-items:center;gap:7px;">
                <i class="${esc(activePresetMeta.icon)} pp-ewd-preset-icon" style="color:${esc(activePresetMeta.color)}" inert></i>
                <span>${esc(loc(activePresetMeta.labelKey))}</span>
              </span>
              <i class="fa-solid ${presetsExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}" inert></i>
            </button>
            <button type="button" class="pp-ewd-mini-btn ${wallToolState.oneWay !== 'both' ? 'active' : ''}" data-ew-oneway title="${esc(loc('EASYWALL.OneWay.Hint'))}">
              <i class="fa-solid fa-arrows-left-right" inert></i>
              <span>${esc(oneWayBadge)}</span>
            </button>
            <button type="button" class="pp-ewd-mini-btn" data-ew-palette title="${esc(loc('EASYWALL.Section.OpenPalette'))}">
              <i class="fa-solid fa-gear" inert></i>
            </button>
          </div>
          ${presetsGridHtml}
        </div>

        ${ctxHtml}
      </div>
    `;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  #applyDockPosition() {
    const el = this.element;
    if (!el) return;
    const saved = getSavedDockPos();
    const h = el.offsetHeight || 290;
    const w = el.offsetWidth || 392;
    const pos = saved
      ? clampToViewport(saved.left, saved.top, w, h)
      : computeDefaultBottomLeftPos(h);
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
  }

  #bindHeaderDrag(root) {
    const handle = root.querySelector('[data-ew-drag-handle]');
    if (!handle) return;

    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.target.closest('button')) return;
      ev.preventDefault();
      const rect = root.getBoundingClientRect();
      const offsetX = ev.clientX - rect.left;
      const offsetY = ev.clientY - rect.top;

      const onMove = moveEv => {
        const clamped = clampToViewport(
          moveEv.clientX - offsetX,
          moveEv.clientY - offsetY,
          rect.width,
          rect.height
        );
        root.style.left = `${clamped.left}px`;
        root.style.top = `${clamped.top}px`;
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        const finalRect = root.getBoundingClientRect();
        saveDockPos({ left: Math.round(finalRect.left), top: Math.round(finalRect.top) });
      };

      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
    });
  }

  async _onRender() {
    dockInstance = this;
    const root = this.element;
    if (!root) return;

    this.#applyDockPosition();
    this.#bindHeaderDrag(root);

    if (!this._unsub) {
      this._unsub = subscribeWallToolState(() => {
        if (this.rendered) this.render();
      });
    }

    // Header toggles
    root.querySelectorAll('[data-ew-toggle]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        ev.stopPropagation();
        await dockHooks.toggleSetting?.(btn.dataset.ewToggle);
        this.render();
      });
    });

    root.querySelector('[data-ew-toggle-util]')?.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      this.showUtilMenu = !this.showUtilMenu;
      this.render();
    });

    root.querySelectorAll('[data-ew-util]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const act = btn.dataset.ewUtil;
        this.showUtilMenu = false;
        if (act === 'closeDoors') {
          const updates = (canvas.walls?.placeables ?? []).reduce((arr, w) => {
            if (w.isDoor && w.document.ds === CONST.WALL_DOOR_STATES.OPEN) {
              arr.push({ _id: w.id, ds: CONST.WALL_DOOR_STATES.CLOSED });
            }
            return arr;
          }, []);
          if (updates.length > 0) {
            await canvas.scene.updateEmbeddedDocuments('Wall', updates, { sound: false });
            ui.notifications.info(game.i18n.format('CONTROLS.WallDoorsClosed', { number: updates.length }));
          }
        } else if (act === 'clearAll') {
          canvas.walls?.deleteAll();
        } else if (act === 'resetPos') {
          await saveDockPos(null);
          this.#applyDockPosition();
        }
        this.render();
      });
    });

    root.querySelector('[data-ew-close]')?.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      this.close({ animate: false });
    });

    // Drawers (+ More)
    root.querySelectorAll('[data-ew-toggle-drawer]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        if (btn.dataset.ewToggleDrawer === 'draw') this.showDrawExtras = !this.showDrawExtras;
        else this.showEditExtras = !this.showEditExtras;
        this.render();
      });
    });

    // Tool buttons
    root.querySelectorAll('[data-ew-tool]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        const id = btn.dataset.ewTool;
        this.showUtilMenu = false;

        if (id === 'sceneBorder') {
          await dockHooks.placeSceneBorderWalls?.();
          return;
        }
        if (id === 'convertDrawings') {
          await convertSelectedDrawingsToWalls();
          return;
        }
        if (id === 'batchProps') {
          deactivateCustomTool();
          openBatchWallProperties();
          return;
        }
        if (id === 'wallReview') {
          deactivateCustomTool();
          openWallReviewDialog();
          return;
        }
        if (id === 'wall') {
          activateCustomTool('wall');
          this.render();
          return;
        }

        // Toggle off custom tool if clicked again -> return to native Select
        if (wallToolState.activeTool === id) {
          deactivateCustomTool();
        } else {
          activateCustomTool(id);
        }
        this.render();
      });
    });

    // Wall Type collapse trigger
    root.querySelector('[data-ew-toggle-presets]')?.addEventListener('click', ev => {
      ev.preventDefault();
      this.showPresetsManual = !this.showPresetsManual;
      this.render();
    });

    // Preset buttons
    root.querySelectorAll('[data-ew-preset]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        await applyPresetSelection(btn.dataset.ewPreset);
        // If user opened manually outside Retype/Paint, auto-collapse neatly after picking
        if (wallToolState.activeTool !== 'retype' && wallToolState.activeTool !== 'paint') {
          this.showPresetsManual = false;
        }
        this.render();
      });
    });

    // One-Way button (left-click cycles Both -> Left -> Right; right-click resets to Both)
    const oneWayBtn = root.querySelector('[data-ew-oneway]');
    oneWayBtn?.addEventListener('click', async ev => {
      ev.preventDefault();
      await cycleOneWayMode();
    });
    oneWayBtn?.addEventListener('contextmenu', async ev => {
      ev.preventDefault();
      await setOneWayMode('both');
    });

    // Native Foundry Wall Palette (works even when togglePalette is tidied away from left toolbar)
    root.querySelector('[data-ew-palette]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      if (ui.placeablesPalette?.rendered) {
        await ui.placeablesPalette.close({ animate: false });
      } else if (ui.controls?.tools && ('togglePalette' in ui.controls.tools)) {
        ui.controls.togglePlaceablePalette(true);
      } else {
        const PaletteClass = canvas.walls?.constructor?.paletteClass;
        if (PaletteClass) {
          const initialData = buildPresetWallData(wallToolState.activePreset, {
            oneWay: wallToolState.oneWay,
            scene: canvas.scene
          });
          new PaletteClass({ initialData, position: { top: 140, left: 112 } }).render({ force: true });
        }
      }
    });

    // Context strip: Door/Window type buttons
    root.querySelectorAll('[data-ew-door-type]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        wallToolState.doorType = btn.dataset.ewDoorType;
        notifyWallToolState();
      });
    });

    // Context strip: numeric steppers (- / +)
    root.querySelectorAll('[data-ew-step]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        const [field, deltaStr] = btn.dataset.ewStep.split(':');
        const delta = Number(deltaStr);
        if (field === 'doorWidth') {
          wallToolState.doorWidthGrid = Math.clamp(Math.round((wallToolState.doorWidthGrid + delta) * 100) / 100, 0.25, 6.0);
        } else if (field === 'ellipseSegments') {
          wallToolState.ellipseSegments = Math.clamp(wallToolState.ellipseSegments + delta, 6, 48);
        } else if (field === 'arcSegments') {
          wallToolState.arcSegments = Math.clamp(wallToolState.arcSegments + delta, 3, 32);
        } else if (field === 'bezierSegments') {
          wallToolState.bezierSegments = Math.clamp(wallToolState.bezierSegments + delta, 4, 32);
        } else if (field === 'polygonSides') {
          wallToolState.polygonSides = Math.clamp(wallToolState.polygonSides + delta, 3, 24);
        } else if (field === 'splineSegments') {
          wallToolState.splineSegments = Math.clamp(wallToolState.splineSegments + delta, 2, 20);
        } else if (field === 'freehandTolerance') {
          wallToolState.freehandTolerance = Math.clamp(wallToolState.freehandTolerance + delta, 4, 50);
        } else if (field === 'gapTolerancePx') {
          wallToolState.gapTolerancePx = Math.clamp(wallToolState.gapTolerancePx + delta, 2, 100);
          if (wallToolState.activeTool === 'fillGaps') renderFillGapsOverlay();
        }
        notifyWallToolState();
      });
    });

    // Context strip: paint brush slider
    root.querySelector('[data-ew-brush-slider]')?.addEventListener('input', ev => {
      wallToolState.paintBrushPx = Math.clamp(Number(ev.currentTarget.value) || 60, 15, 250);
      const strong = ev.currentTarget.parentElement?.querySelector('strong');
      if (strong) strong.textContent = `${wallToolState.paintBrushPx} px`;
    });

    // Context strip actions
    root.querySelector('[data-ew-action="commitStaged"]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      await commitStagedShape();
    });
    root.querySelector('[data-ew-action="discardStaged"]')?.addEventListener('click', ev => {
      ev.preventDefault();
      discardStagedShape();
    });
    root.querySelector('[data-ew-action="fillAllGaps"]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      await fillAllSceneGaps(wallToolState.gapTolerancePx);
    });
    root.querySelector('[data-ew-action="commitMerge"]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      await commitActiveMerge();
    });
    root.querySelector('[data-ew-action="clearMerge"]')?.addEventListener('click', ev => {
      ev.preventDefault();
      clearMergeSelection();
    });
  }

  async close(options = {}) {
    if (this.element) this.element.style.display = 'none';
    return super.close({ animate: false, ...options });
  }

  async _onClose() {
    this._unsub?.();
    this._unsub = null;
    if (dockInstance === this) dockInstance = null;
  }
}

export function openEasyWallDock() {
  if (dockInstance?.rendered) {
    dockInstance.render();
    return dockInstance;
  }
  const app = new EasyWallDockApp();
  dockInstance = app;
  app.render({ force: true });
  return app;
}

export function closeEasyWallDock() {
  if (dockInstance) {
    const inst = dockInstance;
    dockInstance = null;
    if (inst.element) inst.element.style.display = 'none';
    inst.close({ animate: false });
  }
}

export function toggleEasyWallDock() {
  if (dockInstance?.rendered) closeEasyWallDock();
  else openEasyWallDock();
}

export function isEasyWallDockOpen() {
  return Boolean(dockInstance?.rendered);
}

export function refreshEasyWallDock() {
  if (dockInstance?.rendered) dockInstance.render();
}
