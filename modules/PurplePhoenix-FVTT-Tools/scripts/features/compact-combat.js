// Compact Combat Tracker — Foundry VTT v14
// Automatically compacts the right-click popped-out floating Combat Tracker (#combat-popout)
// while keeping every native button, field, status effect, and context menu intact.
// Supports resizing down to ultra-narrow widths (collapsing End Combat to an X icon and
// hiding initiative numbers automatically when they would no longer fit completely),
// remembers window position & size per user, and prevents Foundry from shrinking or
// jumping the floating window on turn changes.

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';

const SETTING_ENABLE = 'enableCompactCombat';
const SETTING_DENSITY = 'compactCombatDensity';
const SETTING_REMEMBER_POS = 'compactCombatRememberPosition';
const SETTING_SAVED_POS = 'compactCombatSavedPosition';

const CLS_COMPACT = 'pp-combat-compact';
const CLS_ULTRA = 'pp-combat-ultra';
const CLS_NARROW = 'pp-combat-narrow';
const CLS_HIDE_INIT = 'pp-combat-hide-init';

const VERTICAL_MIN_WIDTH = 156;
const VERTICAL_MAX_WIDTH = 440;
const VERTICAL_DEFAULT_WIDTH = 250;
const VERTICAL_NARROW_THRESHOLD = 235;

let suppressPositionSave = false;
let savePositionTimer = null;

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

export function isCompactCombatEnabled() {
  return Boolean(getSetting(SETTING_ENABLE, true));
}

export function getCompactCombatDensity() {
  const val = getSetting(SETTING_DENSITY, 'compact');
  return val === 'ultra' ? 'ultra' : 'compact';
}

export function isRememberPositionEnabled() {
  return Boolean(getSetting(SETTING_REMEMBER_POS, true));
}

export function getSavedPosition() {
  const raw = getSetting(SETTING_SAVED_POS, null);
  return raw && typeof raw === 'object' ? { ...raw } : null;
}

async function savePopoutPosition(pos) {
  if (!isRememberPositionEnabled() || !pos) return;
  const snapshot = {
    left: Math.round(pos.left),
    top: Math.round(pos.top),
    width: Number.isFinite(pos.width) ? Math.round(pos.width) : undefined,
    height: pos.height === 'auto' ? 'auto' : (Number.isFinite(pos.height) ? Math.round(pos.height) : 'auto')
  };
  try {
    await game.settings.set(MODULE_ID, SETTING_SAVED_POS, snapshot);
  } catch (_e) {}
}

/* -------------------------------------------- */
/*  Geometry & Responsive Width Logic           */
/* -------------------------------------------- */

/**
 * Compute target window bounds clamped safely inside the current viewport.
 */
export function computeTargetPosition(savedPos = null, viewport = null) {
  const vw = Math.max(320, viewport?.width ?? window.innerWidth ?? 1280);
  const vh = Math.max(300, viewport?.height ?? window.innerHeight ?? 720);

  const width = Number.isFinite(savedPos?.width)
    ? Math.clamp(Math.round(savedPos.width), VERTICAL_MIN_WIDTH, Math.min(VERTICAL_MAX_WIDTH, vw - 24))
    : Math.min(VERTICAL_DEFAULT_WIDTH, vw - 24);
  const height = Number.isFinite(savedPos?.height)
    ? Math.clamp(Math.round(savedPos.height), 180, Math.round(vh * 0.85))
    : 'auto';
  const defaultLeft = Math.max(8, vw - width - 360);
  const left = Number.isFinite(savedPos?.left)
    ? Math.clamp(Math.round(savedPos.left), 8, Math.max(8, vw - width - 8))
    : defaultLeft;
  const top = Number.isFinite(savedPos?.top)
    ? Math.clamp(Math.round(savedPos.top), 8, Math.max(8, vh - 200))
    : 72;

  return { left, top, width, height };
}

/**
 * Compute the exact pixel width needed for the longest initiative number (so decimals
 * like "16,10" never clip) and whether the current popout width can fit it cleanly.
 */
export function computeInitiativeFit({ windowWidth, maxInitChars = 0, hasResource = false, isUltra = false }) {
  // Choose box width wide enough to display all digits cleanly without clipping
  let initWidthPx = 30;
  if (maxInitChars >= 5) initWidthPx = 48;
  else if (maxInitChars === 4) initWidthPx = 42;
  else if (maxInitChars === 3) initWidthPx = 36;

  // Minimum space needed for portrait + name/controls/effects + optional resource + initiative
  const baseContentMin = (isUltra ? 148 : 162) + (hasResource ? 26 : 0);
  const minWindowWidthForInit = baseContentMin + initWidthPx;
  const hideInitiative = maxInitChars > 0 && windowWidth < minWindowWidthForInit;

  return { initWidthPx, minWindowWidthForInit, hideInitiative };
}

function getCombatPopout() {
  const popout = ui?.combat?.popout ?? ui?.sidebar?.popouts?.combat ?? null;
  return popout?.rendered ? popout : null;
}

function measureTrackerInitiativeStats(el) {
  let maxInitChars = 0;
  let hasResource = false;

  el.querySelectorAll('.combat-tracker .token-initiative').forEach(initBox => {
    const input = initBox.querySelector('input.initiative-input');
    const span = initBox.querySelector('span');
    const raw = input ? String(input.value ?? '') : (span ? String(span.textContent ?? '') : '');
    const trimmed = raw.trim();
    if (trimmed.length > maxInitChars) maxInitChars = trimmed.length;
  });

  if (el.querySelector('.combat-tracker .token-resource')) {
    hasResource = true;
  }

  return { maxInitChars, hasResource };
}

export function updateResponsiveCompactState(app, el) {
  if (!el) return;

  const posWidth = Number(app?.position?.width);
  const rectWidth = el.getBoundingClientRect?.().width;
  const width = (Number.isFinite(rectWidth) && rectWidth > 0)
    ? rectWidth
    : (Number.isFinite(posWidth) ? posWidth : VERTICAL_DEFAULT_WIDTH);

  const isNarrow = width < VERTICAL_NARROW_THRESHOLD;
  el.classList.toggle(CLS_NARROW, isNarrow);

  // Preserve accessible tooltips when End Combat / End Turn text collapses to icon-only
  if (isNarrow) {
    el.querySelectorAll('.combat-controls button.combat-control-lg').forEach(btn => {
      const label = btn.querySelector('span')?.textContent?.trim();
      if (!label) return;
      if (!btn.getAttribute('data-tooltip')) btn.setAttribute('data-tooltip', label);
      if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', label);
    });
  }

  // Size initiative column to fit full numbers (incl. decimals like "16,10"),
  // and hide rolled initiative numbers cleanly if the window is too narrow to fit them completely
  const { maxInitChars, hasResource } = measureTrackerInitiativeStats(el);
  const isUltra = el.classList.contains(CLS_ULTRA);
  const { initWidthPx, hideInitiative } = computeInitiativeFit({
    windowWidth: width,
    maxInitChars,
    hasResource,
    isUltra
  });

  if (el.style?.setProperty) {
    el.style.setProperty('--pp-init-width', `${initWidthPx}px`);
  } else if (el.style) {
    el.style['--pp-init-width'] = `${initWidthPx}px`;
  }
  el.classList.toggle(CLS_HIDE_INIT, hideInitiative);

  // Ensure truncated combatant names always have full-name hover tooltips
  el.querySelectorAll('.combatant .name').forEach(nameEl => {
    const txt = nameEl.textContent?.trim();
    if (txt && !nameEl.getAttribute('title')) {
      nameEl.setAttribute('title', txt);
    }
  });
}

/* -------------------------------------------- */
/*  Applying Compact Mode & Position Memory     */
/* -------------------------------------------- */

function applyInitialPosition(app) {
  if (!app?.element || app.minimized) return;
  const saved = isRememberPositionEnabled() ? getSavedPosition() : null;
  const target = computeTargetPosition(saved);

  suppressPositionSave = true;
  try {
    if (typeof app.setPosition === 'function') {
      app.setPosition(target);
    }
  } finally {
    suppressPositionSave = false;
  }
}

function bindPopoutObservers(app, el) {
  if (app._ppPositionListenerBound) return;
  app._ppPositionListenerBound = true;

  if (typeof app.addEventListener === 'function') {
    app.addEventListener('position', () => {
      if (suppressPositionSave || !isCompactCombatEnabled() || app.minimized) return;
      if (!app.rendered || !app.element) return;

      const pos = app.position ?? {};
      const rect = app.element.getBoundingClientRect?.();
      const snapshot = {
        left: Number.isFinite(pos.left) ? pos.left : rect?.left,
        top: Number.isFinite(pos.top) ? pos.top : rect?.top,
        width: Number.isFinite(pos.width) ? pos.width : rect?.width,
        height: pos.height === 'auto' ? 'auto' : (Number.isFinite(pos.height) ? pos.height : 'auto')
      };
      if (Number.isFinite(snapshot.left) && Number.isFinite(snapshot.top)) {
        clearTimeout(savePositionTimer);
        savePositionTimer = setTimeout(() => {
          savePopoutPosition(snapshot);
        }, 220);
      }

      updateResponsiveCompactState(app, app.element);
    });
  }

  if (typeof ResizeObserver !== 'undefined' && !app._ppResizeObserver) {
    const ro = new ResizeObserver(() => {
      if (app.element) updateResponsiveCompactState(app, app.element);
    });
    ro.observe(el);
    app._ppResizeObserver = ro;

    if (typeof app.addEventListener === 'function') {
      app.addEventListener('close', () => {
        ro.disconnect();
        app._ppResizeObserver = null;
        app._ppPositionListenerBound = false;
      }, { once: true });
    }
  }
}

export function stripCompactCombatFromPopout(app) {
  const targetApp = app ?? getCombatPopout();
  const el = targetApp?.element;
  if (!el) return;

  el.classList.remove(CLS_COMPACT, CLS_ULTRA, CLS_NARROW, CLS_HIDE_INIT);
  if (el.style?.removeProperty) el.style.removeProperty('--pp-init-width');

  if (typeof targetApp.setPosition === 'function' && !targetApp.minimized) {
    suppressPositionSave = true;
    try {
      targetApp.setPosition({ width: 300, height: 'auto' });
    } finally {
      suppressPositionSave = false;
    }
  }
}

export function refreshCompactCombatPopout() {
  const popout = getCombatPopout();
  if (!popout?.element) return;

  if (!isCompactCombatEnabled()) {
    stripCompactCombatFromPopout(popout);
    return;
  }

  applyCompactCombatToPopout(popout, popout.element, { isFirstRender: !popout._ppCompactInitialized });
}

function applyCompactCombatToPopout(app, el, { isFirstRender = false } = {}) {
  if (!app?.isPopout || !el) return;

  if (!isCompactCombatEnabled()) {
    stripCompactCombatFromPopout(app);
    return;
  }

  const firstInit = isFirstRender || !app._ppCompactInitialized;
  if (firstInit) {
    app._ppCompactInitialized = true;
  }

  el.classList.add(CLS_COMPACT);
  el.classList.toggle(CLS_ULTRA, getCompactCombatDensity() === 'ultra');

  bindPopoutObservers(app, el);

  if (firstInit) {
    applyInitialPosition(app);
  }

  updateResponsiveCompactState(app, el);
}

/* -------------------------------------------- */
/*  libWrapper / Prototype Setup                */
/* -------------------------------------------- */

function combatInitOptionsWrapper(wrapped, options) {
  const appOptions = wrapped.call(this, options);
  if (isCompactCombatEnabled() && appOptions?.window?.frame) {
    appOptions.window.resizable = true;
    const saved = isRememberPositionEnabled() ? getSavedPosition() : null;
    const target = computeTargetPosition(saved);
    appOptions.position = {
      ...(appOptions.position ?? {}),
      left: target.left,
      top: target.top,
      width: target.width,
      height: target.height
    };
  }
  return appOptions;
}

/**
 * Prevent ApplicationV2._configureRenderOptions from re-injecting width/height: "auto"
 * on subsequent CombatTracker popout renders (e.g. clicking Next Turn), so the floating
 * window never shrinks or jumps position.
 */
function combatConfigureRenderOptionsWrapper(wrapped, options) {
  const hadExplicitPosition = Boolean(options && 'position' in options);
  const result = wrapped.call(this, options);
  if (this.isPopout && isCompactCombatEnabled() && !options?.isFirstRender && !hadExplicitPosition) {
    delete options.position;
  }
  return result;
}

function wrapCombatTrackerMethod(methodName, targetPath, wrapperFn) {
  const CombatTrackerClass = CONFIG?.ui?.combat ?? foundry?.applications?.sidebar?.tabs?.CombatTracker;
  if (!CombatTrackerClass?.prototype?.[methodName]) return;

  const lw = globalThis.libWrapper;
  if (lw && typeof lw.register === 'function') {
    try {
      lw.register(MODULE_ID, targetPath, wrapperFn, 'WRAPPER');
      return;
    } catch (err) {
      console.warn(`${MODULE_ID} | Compact Combat libWrapper fallback for ${methodName}:`, err);
    }
  }

  const orig = CombatTrackerClass.prototype[methodName];
  if (orig?._ppCompactWrapped) return;
  const wrappedFn = function (...args) {
    return wrapperFn.call(this, orig, ...args);
  };
  wrappedFn._ppCompactWrapped = true;
  CombatTrackerClass.prototype[methodName] = wrappedFn;
}

/* -------------------------------------------- */
/*  Foundry Lifecycle Hooks                     */
/* -------------------------------------------- */

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, SETTING_ENABLE, {
    name: 'COMPACTCOMBAT.Enable',
    hint: 'COMPACTCOMBAT.EnableHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true,
    onChange: () => refreshCompactCombatPopout()
  });

  game.settings.register(MODULE_ID, SETTING_DENSITY, {
    name: 'COMPACTCOMBAT.Density',
    hint: 'COMPACTCOMBAT.DensityHint',
    scope: 'client',
    config: false,
    type: String,
    choices: {
      compact: 'COMPACTCOMBAT.DensityCompact',
      ultra: 'COMPACTCOMBAT.DensityUltra'
    },
    default: 'compact',
    onChange: () => refreshCompactCombatPopout()
  });

  game.settings.register(MODULE_ID, SETTING_REMEMBER_POS, {
    name: 'COMPACTCOMBAT.RememberPosition',
    hint: 'COMPACTCOMBAT.RememberPositionHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_SAVED_POS, {
    name: 'Compact Combat Saved Position',
    scope: 'client',
    config: false,
    type: Object,
    default: null
  });
});

Hooks.once('setup', () => {
  wrapCombatTrackerMethod(
    '_initializeApplicationOptions',
    'CONFIG.ui.combat.prototype._initializeApplicationOptions',
    combatInitOptionsWrapper
  );
  wrapCombatTrackerMethod(
    '_configureRenderOptions',
    'CONFIG.ui.combat.prototype._configureRenderOptions',
    combatConfigureRenderOptionsWrapper
  );
});

Hooks.once('ready', () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api ??= {};
    mod.api.compactCombat = {
      refresh: () => refreshCompactCombatPopout()
    };
  }
});

Hooks.on('renderCombatTracker', (app, element, _context, options) => {
  if (!app?.isPopout) return;
  const el = element instanceof HTMLElement ? element : (element?.[0] ?? app.element);
  if (!el) return;
  applyCompactCombatToPopout(app, el, { isFirstRender: Boolean(options?.isFirstRender) });
});
