// Sidebar Sort feature — per-user (client) reordering and hiding of the left Scene Controls
// sidebar tabs (works across all Foundry v14 core layers and module controls such as pp-prefabs).

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';
const SETTING_ENABLE = 'enableSidebarSort';
const SETTING_ORDER = 'sidebarSortOrder';
const SETTING_HIDDEN = 'sidebarSortHidden';

// Live registry of every sidebar control discovered from SceneControls (ordered by default order)
let discoveredControls = [];

function getSetting(key, fallback) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (_e) {
    return fallback;
  }
}

export function isSidebarSortEnabled() {
  return Boolean(getSetting(SETTING_ENABLE, true));
}

export function getSidebarSortOrder() {
  const val = getSetting(SETTING_ORDER, []);
  return Array.isArray(val) ? val.filter(x => typeof x === 'string' && x.length > 0) : [];
}

export function getSidebarHiddenList() {
  const val = getSetting(SETTING_HIDDEN, []);
  return Array.isArray(val) ? val.filter(x => typeof x === 'string' && x.length > 0) : [];
}

/**
 * Pure helper: sort & filter a list of SceneControl entries according to saved order & hidden sets.
 * Unknown/newly-added controls are appended in their original relative order.
 * Always keeps at least 1 control visible so the user can never lock themselves out.
 */
export function applySidebarSortToControls(controls, { enabled = true, order = [], hidden = [] } = {}) {
  const list = Array.isArray(controls) ? [...controls] : [];
  if (!enabled || list.length === 0) return list;

  const orderIndex = new Map();
  order.forEach((name, idx) => {
    if (!orderIndex.has(name)) orderIndex.set(name, idx);
  });

  const defaultIndex = new Map();
  list.forEach((c, idx) => defaultIndex.set(c.name, idx));

  const sorted = [...list].sort((a, b) => {
    const ia = orderIndex.has(a.name) ? orderIndex.get(a.name) : Number.MAX_SAFE_INTEGER;
    const ib = orderIndex.has(b.name) ? orderIndex.get(b.name) : Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    const oa = Number.isFinite(a.order) ? a.order : 0;
    const ob = Number.isFinite(b.order) ? b.order : 0;
    if (oa !== ob) return oa - ob;
    return (defaultIndex.get(a.name) ?? 0) - (defaultIndex.get(b.name) ?? 0);
  });

  const hiddenSet = new Set(hidden);
  if (hiddenSet.size === 0) return sorted;

  const visible = sorted.filter(c => !hiddenSet.has(c.name));
  // Safety guard: never hide every single control
  return visible.length > 0 ? visible : [sorted[0]];
}

/**
 * Return the ordered list of all currently discovered left-sidebar controls with their
 * localized label, icon, and hidden flag (used by Settings Center UI).
 */
export function getSidebarSortEntries() {
  // Fallback: pull directly from ui.controls.controls if _prepareContext hasn't populated yet
  if (discoveredControls.length === 0 && ui?.controls?.controls) {
    recordDiscoveredControls(Object.values(ui.controls.controls));
  }

  const order = getSidebarSortOrder();
  const hiddenSet = new Set(getSidebarHiddenList());

  const sorted = applySidebarSortToControls(discoveredControls, {
    enabled: true,
    order,
    hidden: []
  });

  return sorted.map(c => ({
    name: c.name,
    title: c.title ? game.i18n.localize(c.title) : c.name,
    icon: c.icon || 'fa-solid fa-layer-group',
    defaultOrder: c.order ?? 0,
    hidden: hiddenSet.has(c.name)
  }));
}

function recordDiscoveredControls(controlsList) {
  if (!Array.isArray(controlsList) || controlsList.length === 0) return;
  const seen = new Set();
  const next = [];
  for (const c of controlsList) {
    if (!c?.name || seen.has(c.name)) continue;
    seen.add(c.name);
    next.push({
      name: c.name,
      title: c.title || c.name,
      icon: c.icon || 'fa-solid fa-layer-group',
      order: Number.isFinite(c.order) ? c.order : 0
    });
  }
  next.sort((a, b) => a.order - b.order);
  discoveredControls = next;
}

export function refreshSidebarControls() {
  if (!ui?.controls?.rendered) return;
  // If the currently active control was hidden, switch smoothly to the first visible one
  if (isSidebarSortEnabled()) {
    const hiddenSet = new Set(getSidebarHiddenList());
    const activeName = ui.controls.control?.name;
    if (activeName && hiddenSet.has(activeName)) {
      const visible = getSidebarSortEntries().filter(e => !e.hidden);
      if (visible.length > 0) {
        ui.controls.render({ reset: true, control: visible[0].name });
        return;
      }
    }
  }
  ui.controls.render({ reset: true });
}

export async function saveSidebarSortConfig({ order, hidden }) {
  const cleanOrder = Array.isArray(order) ? [...new Set(order.filter(Boolean))] : getSidebarSortOrder();
  let cleanHidden = Array.isArray(hidden) ? [...new Set(hidden.filter(Boolean))] : getSidebarHiddenList();

  // Safety guard: ensure at least 1 discovered control stays visible
  if (discoveredControls.length > 0) {
    const allNames = discoveredControls.map(c => c.name);
    const remaining = allNames.filter(n => !cleanHidden.includes(n));
    if (remaining.length === 0) {
      cleanHidden = cleanHidden.filter(n => n !== (cleanOrder[0] || allNames[0]));
    }
  }

  await game.settings.set(MODULE_ID, SETTING_ORDER, cleanOrder);
  await game.settings.set(MODULE_ID, SETTING_HIDDEN, cleanHidden);
  refreshSidebarControls();
}

export async function resetSidebarSortConfig() {
  await game.settings.set(MODULE_ID, SETTING_ORDER, []);
  await game.settings.set(MODULE_ID, SETTING_HIDDEN, []);
  refreshSidebarControls();
}

/* -------------------------------------------- */
/*  SceneControls._prepareContext Wrapper       */
/* -------------------------------------------- */

async function sceneControlsPrepareContextWrapper(wrapped, options) {
  const context = await wrapped.call(this, options);
  if (!context || !Array.isArray(context.controls)) return context;

  // Always capture the full pre-filtered list so the Settings UI sees every control (including hidden ones & pp-prefabs)
  recordDiscoveredControls(context.controls);

  if (!isSidebarSortEnabled()) return context;

  const order = getSidebarSortOrder();
  const hidden = getSidebarHiddenList();
  if (order.length === 0 && hidden.length === 0) return context;

  context.controls = applySidebarSortToControls(context.controls, {
    enabled: true,
    order,
    hidden
  });

  // Update numeric order metadata cleanly
  context.controls.forEach((c, idx) => {
    c.order = idx;
  });

  return context;
}

function registerApi() {
  const mod = game.modules?.get(MODULE_ID);
  if (!mod) return;
  mod.api ??= {};
  mod.api.sidebarSort = {
    getEntries: getSidebarSortEntries,
    save: saveSidebarSortConfig,
    reset: resetSidebarSortConfig,
    refresh: refreshSidebarControls
  };
}

/* -------------------------------------------- */
/*  Lifecycle Hooks                             */
/* -------------------------------------------- */

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, SETTING_ENABLE, {
    name: 'SIDEBARSORT.Enable',
    hint: 'SIDEBARSORT.EnableHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshSidebarControls
  });

  game.settings.register(MODULE_ID, SETTING_ORDER, {
    name: 'SIDEBARSORT.Order',
    hint: 'SIDEBARSORT.OrderHint',
    scope: 'client',
    config: false,
    type: Array,
    default: [],
    onChange: refreshSidebarControls
  });

  game.settings.register(MODULE_ID, SETTING_HIDDEN, {
    name: 'SIDEBARSORT.Hidden',
    hint: 'SIDEBARSORT.HiddenHint',
    scope: 'client',
    config: false,
    type: Array,
    default: [],
    onChange: refreshSidebarControls
  });

  registerApi();
});

Hooks.once('setup', () => {
  const SceneControlsClass = foundry?.applications?.ui?.SceneControls ?? ui?.controls?.constructor;
  if (!SceneControlsClass?.prototype?._prepareContext) return;

  if (typeof libWrapper !== 'undefined') {
    libWrapper.register(
      MODULE_ID,
      'foundry.applications.ui.SceneControls.prototype._prepareContext',
      sceneControlsPrepareContextWrapper,
      'WRAPPER'
    );
  } else {
    const orig = SceneControlsClass.prototype._prepareContext;
    SceneControlsClass.prototype._prepareContext = function (options) {
      return sceneControlsPrepareContextWrapper.call(this, orig, options);
    };
  }
});

Hooks.once('ready', () => {
  registerApi();
  // Re-render once on ready so saved sort order & hidden controls apply immediately
  if (isSidebarSortEnabled() && (getSidebarSortOrder().length > 0 || getSidebarHiddenList().length > 0)) {
    refreshSidebarControls();
  }
});
