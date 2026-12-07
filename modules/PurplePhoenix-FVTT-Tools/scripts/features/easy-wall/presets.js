// Easy Wall presets & Foundry v14 WallPalette synchronization helpers.

export const WALL_PRESETS = [
  {
    id: 'normal',
    labelKey: 'EASYWALL.Preset.Normal',
    hintKey: 'EASYWALL.Preset.NormalHint',
    icon: 'fa-solid fa-block-brick',
    color: '#ffffbb',
    hexColor: 0xffffbb
  },
  {
    id: 'door',
    labelKey: 'EASYWALL.Preset.Door',
    hintKey: 'EASYWALL.Preset.DoorHint',
    icon: 'fa-solid fa-door-closed',
    color: '#6666ee',
    hexColor: 0x6666ee
  },
  {
    id: 'secret',
    labelKey: 'EASYWALL.Preset.Secret',
    hintKey: 'EASYWALL.Preset.SecretHint',
    icon: 'fa-solid fa-user-secret',
    color: '#a612d4',
    hexColor: 0xa612d4
  },
  {
    id: 'window',
    labelKey: 'EASYWALL.Preset.Window',
    hintKey: 'EASYWALL.Preset.WindowHint',
    icon: 'fa-solid fa-window-frame',
    color: '#5ec8ff',
    hexColor: 0x5ec8ff
  },
  {
    id: 'arrowSlit',
    labelKey: 'EASYWALL.Preset.ArrowSlit',
    hintKey: 'EASYWALL.Preset.ArrowSlitHint',
    icon: 'fa-solid fa-grip-lines-vertical',
    color: '#38bdf8',
    hexColor: 0x38bdf8
  },
  {
    id: 'terrain',
    labelKey: 'EASYWALL.Preset.Terrain',
    hintKey: 'EASYWALL.Preset.TerrainHint',
    icon: 'fa-solid fa-mountain',
    color: '#44cc66',
    hexColor: 0x44cc66
  },
  {
    id: 'fence',
    labelKey: 'EASYWALL.Preset.Fence',
    hintKey: 'EASYWALL.Preset.FenceHint',
    icon: 'fa-solid fa-fence',
    color: '#86efac',
    hexColor: 0x86efac
  },
  {
    id: 'ethereal',
    labelKey: 'EASYWALL.Preset.Ethereal',
    hintKey: 'EASYWALL.Preset.EtherealHint',
    icon: 'fa-solid fa-ghost',
    color: '#cc55cc',
    hexColor: 0xcc55cc
  },
  {
    id: 'invisible',
    labelKey: 'EASYWALL.Preset.Invisible',
    hintKey: 'EASYWALL.Preset.InvisibleHint',
    icon: 'fa-solid fa-eye-slash',
    color: '#77d1d8',
    hexColor: 0x77d1d8
  }
];

export const DOOR_CARVE_TYPES = [
  { id: 'door', labelKey: 'EASYWALL.DoorType.Door', icon: 'fa-solid fa-door-closed', color: 0x6666ee },
  { id: 'window', labelKey: 'EASYWALL.DoorType.Window', icon: 'fa-solid fa-window-frame', color: 0x5ec8ff },
  { id: 'openable', labelKey: 'EASYWALL.DoorType.Openable', icon: 'fa-solid fa-window-frame-open', color: 0x38bdf8 },
  { id: 'secret', labelKey: 'EASYWALL.DoorType.Secret', icon: 'fa-solid fa-user-secret', color: 0xa612d4 }
];

export const ONE_WAY_MODES = ['both', 'left', 'right'];

export function getPresetMeta(presetId) {
  return WALL_PRESETS.find(p => p.id === presetId) ?? WALL_PRESETS[0];
}

export function getDoorCarveMeta(doorTypeId) {
  return DOOR_CARVE_TYPES.find(d => d.id === doorTypeId) ?? DOOR_CARVE_TYPES[0];
}

function getConstEnums() {
  const s = globalThis.CONST?.EDGE_SENSE_TYPES ?? { NONE: 0, LIMITED: 10, NORMAL: 20, PROXIMITY: 30, DISTANCE: 40 };
  const m = globalThis.CONST?.WALL_MOVEMENT_TYPES ?? { NONE: 0, NORMAL: 20 };
  const d = globalThis.CONST?.WALL_DOOR_TYPES ?? { NONE: 0, DOOR: 1, SECRET: 2 };
  const ds = globalThis.CONST?.WALL_DOOR_STATES ?? { CLOSED: 0, OPEN: 1, LOCKED: 2 };
  const dir = globalThis.CONST?.EDGE_DIRECTIONS ?? { BOTH: 0, LEFT: 1, RIGHT: 2 };
  return { s, m, d, ds, dir };
}

export function oneWayModeToDir(oneWayMode) {
  const { dir } = getConstEnums();
  if (oneWayMode === 'left') return dir.LEFT;
  if (oneWayMode === 'right') return dir.RIGHT;
  return dir.BOTH;
}

export function dirToOneWayMode(dirVal) {
  const { dir } = getConstEnums();
  if (dirVal === dir.LEFT) return 'left';
  if (dirVal === dir.RIGHT) return 'right';
  return 'both';
}

/**
 * Build a complete Foundry v14 WallDocument data object (without `c`) for a preset + optional one-way dir.
 */
export function buildPresetWallData(presetId, { oneWay = 'both', scene = globalThis.canvas?.scene } = {}) {
  const { s, m, d, ds } = getConstEnums();
  const distance = Number(scene?.dimensions?.distance ?? scene?.grid?.distance ?? globalThis.canvas?.dimensions?.distance ?? 5) || 5;

  const base = {
    light: s.NORMAL,
    move: m.NORMAL,
    sight: s.NORMAL,
    sound: s.NORMAL,
    door: d.NONE,
    ds: ds.CLOSED,
    dir: oneWayModeToDir(oneWay),
    threshold: {
      light: null,
      sight: null,
      sound: null,
      attenuation: false
    }
  };

  switch (presetId) {
    case 'door':
      return { ...base, door: d.DOOR };
    case 'secret':
      return { ...base, door: d.SECRET };
    case 'window':
      return {
        ...base,
        light: s.PROXIMITY,
        sight: s.PROXIMITY,
        threshold: { light: 2 * distance, sight: 2 * distance, sound: null, attenuation: true }
      };
    case 'arrowSlit':
      return {
        ...base,
        light: s.PROXIMITY,
        sight: s.PROXIMITY,
        threshold: { light: 0.5 * distance, sight: 0.5 * distance, sound: null, attenuation: true }
      };
    case 'terrain':
      return {
        ...base,
        light: s.LIMITED,
        sight: s.LIMITED,
        sound: s.LIMITED,
        move: m.NORMAL
      };
    case 'fence':
      return {
        ...base,
        light: s.NONE,
        sight: s.LIMITED,
        sound: s.NONE,
        move: m.NORMAL
      };
    case 'ethereal':
      return {
        ...base,
        light: s.NORMAL,
        sight: s.NORMAL,
        sound: s.NONE,
        move: m.NONE
      };
    case 'invisible':
      return {
        ...base,
        light: s.NONE,
        sight: s.NONE,
        sound: s.NONE,
        move: m.NORMAL
      };
    case 'normal':
    default:
      return base;
  }
}

/**
 * Build WallDocument data for the Door / Window carving tool (4 modes: door, window, openable, secret).
 */
export function buildDoorCarveWallData(doorTypeId, { oneWay = 'both', scene = globalThis.canvas?.scene } = {}) {
  const { d } = getConstEnums();
  if (doorTypeId === 'door') return buildPresetWallData('door', { oneWay, scene });
  if (doorTypeId === 'secret') return buildPresetWallData('secret', { oneWay, scene });
  if (doorTypeId === 'window') return buildPresetWallData('window', { oneWay, scene });
  if (doorTypeId === 'openable') {
    const win = buildPresetWallData('window', { oneWay, scene });
    return { ...win, door: d.DOOR };
  }
  return buildPresetWallData('door', { oneWay, scene });
}

/**
 * Classify an existing WallDocument into one of our preset IDs (or 'other').
 */
export function classifyWallPreset(wallDoc, scene = globalThis.canvas?.scene) {
  if (!wallDoc) return 'other';
  const { s, m, d } = getConstEnums();
  const distance = Number(scene?.dimensions?.distance ?? scene?.grid?.distance ?? globalThis.canvas?.dimensions?.distance ?? 5) || 5;

  const door = wallDoc.door ?? d.NONE;
  const move = wallDoc.move ?? m.NORMAL;
  const sight = wallDoc.sight ?? s.NORMAL;
  const light = wallDoc.light ?? s.NORMAL;
  const sound = wallDoc.sound ?? s.NORMAL;

  if (door === d.SECRET) return 'secret';
  if (door === d.DOOR) {
    if (sight === s.PROXIMITY && light === s.PROXIMITY) return 'window';
    return 'door';
  }
  if (move === m.NORMAL && sound === s.NORMAL && sight === s.PROXIMITY && light === s.PROXIMITY) {
    const thr = Number(wallDoc.threshold?.sight ?? wallDoc.threshold?.light ?? 0);
    if (thr > 0 && thr <= distance * 0.75) return 'arrowSlit';
    return 'window';
  }
  if (move === m.NORMAL && sight === s.NORMAL && light === s.NORMAL && sound === s.NORMAL) return 'normal';
  if (move === m.NORMAL && sight === s.LIMITED && light === s.LIMITED && sound === s.LIMITED) return 'terrain';
  if (move === m.NORMAL && sight === s.LIMITED && light === s.NONE && sound === s.NONE) return 'fence';
  if (move === m.NONE && sight === s.NORMAL && light === s.NORMAL && sound === s.NONE) return 'ethereal';
  if (move === m.NORMAL && sight === s.NONE && light === s.NONE && sound === s.NONE) return 'invisible';
  return 'other';
}

/**
 * Sync our active preset into Foundry v14's native `core.wallPalette` setting so both
 * Foundry's native Draw Walls tool AND our Easy Wall shape tools create identical walls.
 */
export async function syncWallPalettePreset(presetId, oneWay = 'both') {
  const data = buildPresetWallData(presetId, { oneWay });
  try {
    await game.settings.set('core', 'wallPalette', data);
    if (ui?.placeablesPalette?.rendered) {
      ui.placeablesPalette.render({ preset: data, preservePlacement: true });
    }
  } catch (_e) {
    // Non-critical if core setting not registered in headless tests
  }
  return data;
}

/**
 * Extract level array for newly created walls on the currently viewed Foundry v14 level.
 */
export function getViewedLevelIds() {
  const lvl = globalThis.canvas?.level?.id;
  return lvl ? [lvl] : undefined;
}
