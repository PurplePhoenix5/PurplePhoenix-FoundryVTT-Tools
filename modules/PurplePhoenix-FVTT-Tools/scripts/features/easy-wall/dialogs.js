// ApplicationV2 dialogs for Easy Wall extra editing tools:
// 1. BatchWallPropertiesApp — bulk edit wall direction, senses, thresholds, door type/state/sound/animation, levels
// 2. WallReviewApp — 6-check scene wall diagnostics (zero-length, duplicate, empty, outside, gaps, loose ends)

import { WALL_PRESETS, classifyWallPreset } from './presets.js';
import { auditWalls } from './geometry.js';
import {
  wallToolState,
  activateCustomTool,
  flashCanvasPoint,
  fillAllSceneGaps
} from './tools-controller.js';

let activeBatchApp = null;
let activeReviewApp = null;

function ensureDialogStyles() {
  if (document.getElementById('pp-ew-dialog-styles')) return;
  const style = document.createElement('style');
  style.id = 'pp-ew-dialog-styles';
  style.textContent = `
    .pp-ew-dialog .window-content {
      padding: 0 !important;
      display: flex !important;
      flex-direction: column !important;
      overflow: hidden !important;
    }
    .pp-ewd-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      font-family: var(--font-primary, Signika, sans-serif);
    }
    .pp-ewd-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pp-ewd-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      background: rgba(0, 0, 0, 0.28);
      border-top: 1px solid rgba(255, 255, 255, 0.12);
      flex-shrink: 0;
    }
    .pp-ewd-card {
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.11);
      border-radius: 7px;
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .pp-ewd-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pp-ewd-check-title {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-weight: 700;
      font-size: 0.88rem;
      cursor: pointer;
    }
    .pp-ewd-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px 10px;
    }
    .pp-ewd-field {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 0.82rem;
    }
    .pp-ewd-field select,
    .pp-ewd-field input[type="number"],
    .pp-ewd-field input[type="text"] {
      width: 125px;
      height: 26px;
      font-size: 0.82rem;
    }
    .pp-ewd-rail {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .pp-ew-dialog button.pp-ewd-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: auto !important;
      min-height: 26px;
      padding: 3px 8px;
      line-height: 1.2;
      font-size: 0.78rem;
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(0, 0, 0, 0.25);
      color: inherit;
      cursor: pointer;
    }
    .pp-ew-dialog button.pp-ewd-chip:hover {
      background: rgba(155, 89, 182, 0.25);
      border-color: rgba(192, 132, 252, 0.75);
    }
    .pp-ewd-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex: 0 0 8px;
    }
    .pp-ewd-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pp-ewd-hint {
      margin: 0;
      font-size: 0.78rem;
      opacity: 0.74;
      line-height: 1.3;
    }
    .pp-ewd-badge {
      font-size: 0.75rem;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 99px;
      background: rgba(155, 89, 182, 0.28);
      border: 1px solid rgba(192, 132, 252, 0.65);
    }
    .pp-ewd-badge.is-zero {
      background: rgba(34, 197, 94, 0.18);
      border-color: rgba(34, 197, 94, 0.45);
      color: #86efac;
    }
    .pp-ew-dialog button.pp-ewd-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: auto !important;
      min-height: 27px;
      padding: 4px 9px;
      line-height: 1.2;
      font-size: 0.8rem;
      white-space: nowrap;
    }
    .pp-ew-dialog button.pp-ewd-danger {
      color: #fca5a5 !important;
      border-color: rgba(248, 113, 113, 0.45) !important;
    }
  `;
  document.head.appendChild(style);
}

/* -------------------------------------------- */
/*  1. Batch Wall Properties Dialog             */
/* -------------------------------------------- */

export class BatchWallPropertiesApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: 'pp-ew-batch-props',
    classes: ['pp-ew-dialog'],
    tag: 'div',
    window: {
      title: 'EASYWALL.Batch.Title',
      icon: 'fa-solid fa-sliders',
      resizable: true
    },
    position: {
      width: 520,
      height: 580
    }
  };

  constructor(options = {}) {
    super(options);
    const s = CONST.EDGE_SENSE_TYPES;
    const m = CONST.WALL_MOVEMENT_TYPES;
    const d = CONST.WALL_DOOR_TYPES;
    const ds = CONST.WALL_DOOR_STATES;
    const dir = CONST.EDGE_DIRECTIONS;
    this.formState = {
      enableSenses: false,
      move: m.NORMAL,
      sight: s.NORMAL,
      light: s.NORMAL,
      sound: s.NORMAL,
      thresholdLight: '',
      thresholdSight: '',
      thresholdSound: '',
      attenuation: false,
      enableDirection: false,
      dir: dir.BOTH,
      enableDoor: false,
      door: d.NONE,
      ds: ds.CLOSED,
      enableDoorSound: false,
      doorSound: '',
      enableAnimation: false,
      animType: '',
      animDouble: false,
      animFlip: false,
      animDuration: 750,
      animStrength: 1
    };
  }

  #getViewedWalls() {
    return (canvas?.walls?.placeables ?? []).filter(w => w && !w.destroyed && w.document?.viewed !== false);
  }

  #selectByType(presetId, additive) {
    if (!canvas?.walls) return;
    const matching = this.#getViewedWalls().filter(w => classifyWallPreset(w.document, canvas.scene) === presetId);
    if (!additive) canvas.walls.releaseAll();
    for (const w of matching) w.control({ releaseOthers: false });
    this.render();
  }

  #loadFromWallDocument(doc) {
    if (!doc) return;
    this.formState = {
      ...this.formState,
      enableSenses: true,
      move: doc.move,
      sight: doc.sight,
      light: doc.light,
      sound: doc.sound,
      thresholdLight: doc.threshold?.light ?? '',
      thresholdSight: doc.threshold?.sight ?? '',
      thresholdSound: doc.threshold?.sound ?? '',
      attenuation: Boolean(doc.threshold?.attenuation),
      enableDirection: true,
      dir: doc.dir ?? CONST.EDGE_DIRECTIONS.BOTH,
      enableDoor: true,
      door: doc.door ?? CONST.WALL_DOOR_TYPES.NONE,
      ds: doc.ds ?? CONST.WALL_DOOR_STATES.CLOSED,
      enableDoorSound: Boolean(doc.doorSound),
      doorSound: doc.doorSound ?? '',
      enableAnimation: Boolean(doc.animation?.type),
      animType: doc.animation?.type ?? '',
      animDouble: Boolean(doc.animation?.double),
      animFlip: Boolean(doc.animation?.flip),
      animDuration: Number(doc.animation?.duration) || 750,
      animStrength: Number(doc.animation?.strength) || 1
    };
    ui.notifications.info(game.i18n.localize('EASYWALL.Notify.BatchCopied'));
    this.render({ force: true });
  }

  async _renderHTML() {
    ensureDialogStyles();
    const esc = foundry.utils.escapeHTML;
    const loc = k => game.i18n.localize(k);
    const controlledCount = canvas?.walls?.controlled?.length ?? 0;

    // Count walls by preset on viewed level for Type Rail
    const counts = new Map();
    for (const w of this.#getViewedWalls()) {
      const pid = classifyWallPreset(w.document, canvas.scene);
      counts.set(pid, (counts.get(pid) || 0) + 1);
    }

    const railItems = [
      ...WALL_PRESETS.filter(p => counts.has(p.id)).map(p => ({
        id: p.id, label: loc(p.labelKey), color: p.color, count: counts.get(p.id)
      })),
      ...(counts.has('other') ? [{ id: 'other', label: loc('EASYWALL.Batch.Other'), color: '#94a3b8', count: counts.get('other') }] : [])
    ];

    const railHtml = railItems.length === 0
      ? `<p class="pp-ewd-hint">${esc(loc('EASYWALL.Batch.NoWallsOnScene'))}</p>`
      : railItems.map(r => `
        <button type="button" class="pp-ewd-chip" data-ew-pick-type="${esc(r.id)}">
          <span class="pp-ewd-dot" style="background:${esc(r.color)}"></span>
          <span>${esc(r.label)} (${r.count})</span>
        </button>
      `).join('');

    const s = CONST.EDGE_SENSE_TYPES;
    const m = CONST.WALL_MOVEMENT_TYPES;
    const d = CONST.WALL_DOOR_TYPES;
    const ds = CONST.WALL_DOOR_STATES;
    const dir = CONST.EDGE_DIRECTIONS;
    const st = this.formState;

    const senseOpts = (val) => `
      <option value="${s.NONE}" ${val === s.NONE ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.None'))}</option>
      <option value="${s.LIMITED}" ${val === s.LIMITED ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.Limited'))}</option>
      <option value="${s.NORMAL}" ${val === s.NORMAL ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.Normal'))}</option>
      <option value="${s.PROXIMITY}" ${val === s.PROXIMITY ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.Proximity'))}</option>
      <option value="${s.DISTANCE}" ${val === s.DISTANCE ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.Distance'))}</option>
    `;

    const doorSounds = Object.entries(CONFIG.Wall?.doorSounds ?? {});
    const animTypes = Object.entries(CONFIG.Wall?.doorAnimationTypes ?? {});

    return `
      <div class="pp-ewd-shell">
        <div class="pp-ewd-body">
          <div class="pp-ewd-card">
            <div class="pp-ewd-card-head">
              <strong>${esc(loc('EASYWALL.Batch.TypeRailTitle'))}</strong>
              <button type="button" class="pp-ewd-btn" data-ew-copy-props>
                <i class="fa-solid fa-eye-dropper" inert></i>
                <span>${esc(loc('EASYWALL.Batch.CopyBtn'))}</span>
              </button>
            </div>
            <p class="pp-ewd-hint">${esc(loc('EASYWALL.Batch.TypeRailHint'))}</p>
            <div class="pp-ewd-rail">${railHtml}</div>
          </div>

          <div class="pp-ewd-card">
            <label class="pp-ewd-check-title">
              <input type="checkbox" data-ew-bind="enableSenses" ${st.enableSenses ? 'checked' : ''}>
              <span>${esc(loc('EASYWALL.Batch.SensesTitle'))}</span>
            </label>
            <div class="pp-ewd-grid">
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Sense.Move'))}</span>
                <select data-ew-bind="move" data-ew-num>
                  <option value="${m.NONE}" ${st.move === m.NONE ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.None'))}</option>
                  <option value="${m.NORMAL}" ${st.move === m.NORMAL ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.Normal'))}</option>
                </select>
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Sense.Sight'))}</span>
                <select data-ew-bind="sight" data-ew-num>${senseOpts(st.sight)}</select>
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Sense.Light'))}</span>
                <select data-ew-bind="light" data-ew-num>${senseOpts(st.light)}</select>
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Sense.Sound'))}</span>
                <select data-ew-bind="sound" data-ew-num>${senseOpts(st.sound)}</select>
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.ThreshSight'))}</span>
                <input type="number" step="0.5" min="0" data-ew-bind="thresholdSight" value="${esc(st.thresholdSight)}">
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.ThreshLight'))}</span>
                <input type="number" step="0.5" min="0" data-ew-bind="thresholdLight" value="${esc(st.thresholdLight)}">
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.ThreshSound'))}</span>
                <input type="number" step="0.5" min="0" data-ew-bind="thresholdSound" value="${esc(st.thresholdSound)}">
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.Attenuation'))}</span>
                <input type="checkbox" data-ew-bind="attenuation" ${st.attenuation ? 'checked' : ''}>
              </label>
            </div>
          </div>

          <div class="pp-ewd-card">
            <label class="pp-ewd-check-title">
              <input type="checkbox" data-ew-bind="enableDirection" ${st.enableDirection ? 'checked' : ''}>
              <span>${esc(loc('EASYWALL.Batch.DirectionTitle'))}</span>
            </label>
            <div class="pp-ewd-field">
              <span>${esc(loc('EASYWALL.Batch.DirectionLabel'))}</span>
              <select data-ew-bind="dir" data-ew-num>
                <option value="${dir.BOTH}" ${st.dir === dir.BOTH ? 'selected' : ''}>${esc(loc('EASYWALL.OneWay.Both'))}</option>
                <option value="${dir.LEFT}" ${st.dir === dir.LEFT ? 'selected' : ''}>${esc(loc('EASYWALL.OneWay.Left'))}</option>
                <option value="${dir.RIGHT}" ${st.dir === dir.RIGHT ? 'selected' : ''}>${esc(loc('EASYWALL.OneWay.Right'))}</option>
              </select>
            </div>
          </div>

          <div class="pp-ewd-card">
            <label class="pp-ewd-check-title">
              <input type="checkbox" data-ew-bind="enableDoor" ${st.enableDoor ? 'checked' : ''}>
              <span>${esc(loc('EASYWALL.Batch.DoorTitle'))}</span>
            </label>
            <div class="pp-ewd-grid">
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.DoorType'))}</span>
                <select data-ew-bind="door" data-ew-num>
                  <option value="${d.NONE}" ${st.door === d.NONE ? 'selected' : ''}>${esc(loc('EASYWALL.Batch.NotADoor'))}</option>
                  <option value="${d.DOOR}" ${st.door === d.DOOR ? 'selected' : ''}>${esc(loc('EASYWALL.DoorType.Door'))}</option>
                  <option value="${d.SECRET}" ${st.door === d.SECRET ? 'selected' : ''}>${esc(loc('EASYWALL.DoorType.Secret'))}</option>
                </select>
              </label>
              <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.DoorState'))}</span>
                <select data-ew-bind="ds" data-ew-num>
                  <option value="${ds.CLOSED}" ${st.ds === ds.CLOSED ? 'selected' : ''}>${esc(loc('EASYWALL.Batch.Closed'))}</option>
                  <option value="${ds.OPEN}" ${st.ds === ds.OPEN ? 'selected' : ''}>${esc(loc('EASYWALL.Batch.Open'))}</option>
                  <option value="${ds.LOCKED}" ${st.ds === ds.LOCKED ? 'selected' : ''}>${esc(loc('EASYWALL.Batch.Locked'))}</option>
                </select>
              </label>
            </div>
          </div>

          <div class="pp-ewd-card">
            <label class="pp-ewd-check-title">
              <input type="checkbox" data-ew-bind="enableDoorSound" ${st.enableDoorSound ? 'checked' : ''}>
              <span>${esc(loc('EASYWALL.Batch.DoorSoundTitle'))}</span>
            </label>
            <div class="pp-ewd-field">
              <span>${esc(loc('EASYWALL.Batch.DoorSoundTitle'))}</span>
              <select data-ew-bind="doorSound">
                <option value="" ${!st.doorSound ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.None'))}</option>
                ${doorSounds.map(([k, cfg]) => `<option value="${esc(k)}" ${st.doorSound === k ? 'selected' : ''}>${esc(loc(cfg?.label || k))}</option>`).join('')}
              </select>
            </div>
          </div>

          ${animTypes.length > 0 ? `
            <div class="pp-ewd-card">
              <label class="pp-ewd-check-title">
                <input type="checkbox" data-ew-bind="enableAnimation" ${st.enableAnimation ? 'checked' : ''}>
                <span>${esc(loc('EASYWALL.Batch.DoorAnimTitle'))}</span>
              </label>
              <div class="pp-ewd-grid">
                <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.DoorType'))}</span>
                  <select data-ew-bind="animType">
                    <option value="" ${!st.animType ? 'selected' : ''}>${esc(loc('EASYWALL.Sense.None'))}</option>
                    ${animTypes.map(([k, cfg]) => `<option value="${esc(k)}" ${st.animType === k ? 'selected' : ''}>${esc(loc(cfg?.label || k))}</option>`).join('')}
                  </select>
                </label>
                <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.AnimDuration'))}</span>
                  <input type="number" min="50" max="5000" step="50" data-ew-bind="animDuration" data-ew-num value="${esc(st.animDuration)}">
                </label>
                <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.AnimDouble'))}</span>
                  <input type="checkbox" data-ew-bind="animDouble" ${st.animDouble ? 'checked' : ''}>
                </label>
                <label class="pp-ewd-field"><span>${esc(loc('EASYWALL.Batch.AnimFlip'))}</span>
                  <input type="checkbox" data-ew-bind="animFlip" ${st.animFlip ? 'checked' : ''}>
                </label>
              </div>
            </div>
          ` : ''}
        </div>
        <div class="pp-ewd-footer">
          <span class="pp-ewd-hint">${esc(game.i18n.format('EASYWALL.Batch.SelectedCount', { count: controlledCount }))}</span>
          <button type="button" class="pp-ewd-btn" data-ew-apply ${controlledCount === 0 ? 'disabled' : ''}>
            <i class="fa-solid fa-check" inert></i>
            <span>${esc(game.i18n.format('EASYWALL.Batch.ApplyBtn', { count: controlledCount }))}</span>
          </button>
        </div>
      </div>
    `;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  async _onRender() {
    activeBatchApp = this;
    const root = this.element;
    if (!root) return;

    root.querySelectorAll('[data-ew-pick-type]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        this.#selectByType(btn.dataset.ewPickType, ev.shiftKey);
      });
    });

    root.querySelector('[data-ew-copy-props]')?.addEventListener('click', ev => {
      ev.preventDefault();
      ui.notifications.info(game.i18n.localize('EASYWALL.Batch.CopyPrompt'));
      activateCustomTool('copyProps', {
        copyPropsCallback: doc => this.#loadFromWallDocument(doc)
      });
    });

    root.querySelectorAll('[data-ew-bind]').forEach(el => {
      el.addEventListener('change', () => {
        const key = el.dataset.ewBind;
        if (el.type === 'checkbox') this.formState[key] = Boolean(el.checked);
        else if (el.hasAttribute('data-ew-num')) this.formState[key] = Number(el.value);
        else this.formState[key] = el.value;
      });
    });

    root.querySelector('[data-ew-apply]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      await this.#applyToSelected();
    });
  }

  async #applyToSelected() {
    const controlled = canvas?.walls?.controlled ?? [];
    if (controlled.length === 0) {
      ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.SelectWallsFirst'));
      return;
    }

    const st = this.formState;
    const patch = {};
    if (st.enableSenses) {
      patch.move = st.move;
      patch.sight = st.sight;
      patch.light = st.light;
      patch.sound = st.sound;
      const parseNumOrNull = v => (v === '' || v === null || v === undefined) ? null : Number(v);
      patch.threshold = {
        light: parseNumOrNull(st.thresholdLight),
        sight: parseNumOrNull(st.thresholdSight),
        sound: parseNumOrNull(st.thresholdSound),
        attenuation: Boolean(st.attenuation)
      };
    }
    if (st.enableDirection) patch.dir = st.dir;
    if (st.enableDoor) {
      patch.door = st.door;
      patch.ds = st.ds;
    }
    if (st.enableDoorSound) patch.doorSound = st.doorSound || null;
    if (st.enableAnimation) {
      patch.animation = st.animType
        ? {
            type: st.animType,
            double: Boolean(st.animDouble),
            flip: Boolean(st.animFlip),
            duration: Math.clamp(Number(st.animDuration) || 750, 50, 5000),
            strength: Number(st.animStrength) || 1
          }
        : null;
    }

    if (Object.keys(patch).length === 0) {
      ui.notifications.warn(game.i18n.localize('EASYWALL.Notify.BatchNothingEnabled'));
      return;
    }

    const updates = controlled.map(w => ({ _id: w.id, ...foundry.utils.deepClone(patch) }));
    await canvas.scene.updateEmbeddedDocuments('Wall', updates);
    ui.notifications.info(game.i18n.format('EASYWALL.Notify.BatchApplied', { count: updates.length }));
  }

  async _onClose() {
    if (activeBatchApp === this) activeBatchApp = null;
  }
}

export function openBatchWallProperties() {
  if (activeBatchApp?.rendered) {
    activeBatchApp.render({ force: true });
    activeBatchApp.bringToFront?.();
    return activeBatchApp;
  }
  const app = new BatchWallPropertiesApp();
  app.render({ force: true });
  return app;
}

export function refreshBatchAppIfOpen() {
  if (activeBatchApp?.rendered) activeBatchApp.render();
}

/* -------------------------------------------- */
/*  2. Wall Review Diagnostic Dialog            */
/* -------------------------------------------- */

const REVIEW_CHECKS = [
  { id: 'collapsed', nameKey: 'EASYWALL.Review.Collapsed', hintKey: 'EASYWALL.Review.CollapsedHint', deletable: true },
  { id: 'duplicate', nameKey: 'EASYWALL.Review.Duplicate', hintKey: 'EASYWALL.Review.DuplicateHint', deletable: true },
  { id: 'inert', nameKey: 'EASYWALL.Review.Inert', hintKey: 'EASYWALL.Review.InertHint', deletable: true },
  { id: 'outside', nameKey: 'EASYWALL.Review.Outside', hintKey: 'EASYWALL.Review.OutsideHint', deletable: true },
  { id: 'gap', nameKey: 'EASYWALL.Review.Gap', hintKey: 'EASYWALL.Review.GapHint', fillable: true },
  { id: 'orphan', nameKey: 'EASYWALL.Review.Orphan', hintKey: 'EASYWALL.Review.OrphanHint', deletable: false }
];

export class WallReviewApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: 'pp-ew-wall-review',
    classes: ['pp-ew-dialog'],
    tag: 'div',
    window: {
      title: 'EASYWALL.Review.Title',
      icon: 'fa-solid fa-clipboard-check',
      resizable: true
    },
    position: {
      width: 490,
      height: 540
    }
  };

  constructor(options = {}) {
    super(options);
    this.cycleIndex = {};
    this.results = null;
  }

  #runScan() {
    const walls = (canvas?.walls?.placeables ?? [])
      .filter(w => w && !w.destroyed && w.document?.viewed !== false)
      .map(w => ({
        id: w.id,
        c: [...w.document.c],
        move: w.document.move,
        sight: w.document.sight,
        light: w.document.light,
        sound: w.document.sound
      }));
    const sceneRect = canvas?.dimensions?.sceneRect ?? canvas?.scene?.dimensions?.sceneRect ?? null;
    this.results = auditWalls(walls, sceneRect, { gapTolerancePx: wallToolState.gapTolerancePx });
    return this.results;
  }

  async _renderHTML() {
    ensureDialogStyles();
    const esc = foundry.utils.escapeHTML;
    const loc = k => game.i18n.localize(k);
    const res = this.#runScan();

    const total = REVIEW_CHECKS.reduce((sum, ch) => sum + (res[ch.id]?.length ?? 0), 0);

    const cardsHtml = REVIEW_CHECKS.map(ch => {
      const items = res[ch.id] ?? [];
      const count = items.length;
      const actionsHtml = count === 0
        ? ''
        : `
          <div class="pp-ewd-row" style="justify-content:flex-start;">
            <button type="button" class="pp-ewd-btn" data-ew-show="${ch.id}">
              <i class="fa-solid fa-location-crosshairs" inert></i>
              <span>${esc(loc('EASYWALL.Review.Show'))}</span>
            </button>
            <button type="button" class="pp-ewd-btn" data-ew-select="${ch.id}">
              <i class="fa-solid fa-object-group" inert></i>
              <span>${esc(loc('EASYWALL.Review.SelectAll'))}</span>
            </button>
            ${ch.deletable ? `
              <button type="button" class="pp-ewd-btn pp-ewd-danger" data-ew-delete="${ch.id}">
                <i class="fa-solid fa-trash" inert></i>
                <span>${esc(game.i18n.format('EASYWALL.Review.Delete', { count }))}</span>
              </button>
            ` : ''}
            ${ch.fillable ? `
              <button type="button" class="pp-ewd-btn" data-ew-fill-gaps>
                <i class="fa-solid fa-magnet" inert></i>
                <span>${esc(loc('EASYWALL.Tools.FillGaps'))}</span>
              </button>
            ` : ''}
          </div>
        `;
      return `
        <div class="pp-ewd-card">
          <div class="pp-ewd-card-head">
            <strong>${esc(loc(ch.nameKey))}</strong>
            <span class="pp-ewd-badge ${count === 0 ? 'is-zero' : ''}">${count}</span>
          </div>
          <p class="pp-ewd-hint">${esc(loc(ch.hintKey))}</p>
          ${actionsHtml}
        </div>
      `;
    }).join('');

    return `
      <div class="pp-ewd-shell">
        <div class="pp-ewd-body">
          <div class="pp-ewd-card">
            <div class="pp-ewd-row">
              <strong>${esc(total === 0
                ? loc('EASYWALL.Review.Clean')
                : game.i18n.format('EASYWALL.Review.Total', { count: total }))}</strong>
              <label class="pp-ewd-field">
                <span>${esc(loc('EASYWALL.Review.Tolerance'))}</span>
                <input type="number" min="2" max="100" step="2" value="${wallToolState.gapTolerancePx}" data-ew-gap-tol style="width:64px;">
              </label>
            </div>
          </div>
          ${cardsHtml}
        </div>
        <div class="pp-ewd-footer">
          <span class="pp-ewd-hint">${esc(loc('EASYWALL.Review.FooterHint'))}</span>
          <button type="button" class="pp-ewd-btn" data-ew-rescan>
            <i class="fa-solid fa-rotate" inert></i>
            <span>${esc(loc('EASYWALL.Review.Rescan'))}</span>
          </button>
        </div>
      </div>
    `;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  async _onRender() {
    activeReviewApp = this;
    const root = this.element;
    if (!root) return;

    root.querySelector('[data-ew-gap-tol]')?.addEventListener('change', ev => {
      wallToolState.gapTolerancePx = Math.clamp(Number(ev.currentTarget.value) || 20, 2, 100);
      this.render();
    });

    root.querySelector('[data-ew-rescan]')?.addEventListener('click', ev => {
      ev.preventDefault();
      this.render();
    });

    root.querySelectorAll('[data-ew-show]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        const kind = btn.dataset.ewShow;
        const items = this.results?.[kind] ?? [];
        if (items.length === 0) return;
        const idx = (this.cycleIndex[kind] || 0) % items.length;
        this.cycleIndex[kind] = idx + 1;
        const item = items[idx];

        const pt = kind === 'gap'
          ? { x: (item.fromPt.x + item.toPt.x) / 2, y: (item.fromPt.y + item.toPt.y) / 2 }
          : { x: item.x, y: item.y };
        const wallId = kind === 'gap' ? item.fromWallId : item.wallId;
        const doc = canvas.scene?.walls?.get(wallId);
        canvas.animatePan({ x: pt.x, y: pt.y, duration: 250 });
        flashCanvasPoint(pt.x, pt.y, doc?.c ?? null);
      });
    });

    root.querySelectorAll('[data-ew-select]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        const kind = btn.dataset.ewSelect;
        const items = this.results?.[kind] ?? [];
        const ids = new Set(items.map(it => (kind === 'gap' ? it.fromWallId : it.wallId)).filter(Boolean));
        if (ui.controls?.control?.name !== 'walls') {
          ui.controls?.activate({ control: 'walls', tool: 'select' });
        }
        canvas.walls?.releaseAll();
        for (const id of ids) {
          canvas.walls?.get(id)?.control({ releaseOthers: false });
        }
      });
    });

    root.querySelectorAll('[data-ew-delete]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        const kind = btn.dataset.ewDelete;
        const items = this.results?.[kind] ?? [];
        const ids = Array.from(new Set(items.map(it => it.wallId).filter(Boolean)));
        if (ids.length === 0 || !canvas.scene) return;
        await canvas.scene.deleteEmbeddedDocuments('Wall', ids);
        ui.notifications.info(game.i18n.format('EASYWALL.Review.Culled', { count: ids.length }));
        this.render();
      });
    });

    root.querySelector('[data-ew-fill-gaps]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      await fillAllSceneGaps(wallToolState.gapTolerancePx);
      this.render();
    });
  }

  async _onClose() {
    if (activeReviewApp === this) activeReviewApp = null;
  }
}

export function openWallReviewDialog() {
  if (activeReviewApp?.rendered) {
    activeReviewApp.render({ force: true });
    activeReviewApp.bringToFront?.();
    return activeReviewApp;
  }
  const app = new WallReviewApp();
  app.render({ force: true });
  return app;
}
