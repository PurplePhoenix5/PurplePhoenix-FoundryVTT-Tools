// Easy-Token Follow feature — link tokens in 3 modes (Follow, Mount, Fixed Formation)
// with simple player UI, GM overview manager, small-token-on-top sorting,
// bidirectional Mount/Fixed movement (with GM socket relay), distance-break for Follow,
// and automatic Combat unlink/pause.

const MODULE_ID = 'PurplePhoenix-FVTT-Tools';
const SOCKET_NAME = `module.${MODULE_ID}`;
const FLAG_LINKS = 'easyFollowLinks';
const TOOL_NAME = 'ppEasyFollow';

const SETTING_ENABLE = 'enableEasyFollow';
const SETTING_ALLOW_PLAYERS = 'easyFollowAllowPlayers';
const SETTING_COMBAT_BEHAVIOR = 'easyFollowCombatBehavior';
const SETTING_KEEP_MOUNT_COMBAT = 'easyFollowKeepMountInCombat';
const SETTING_DEFAULT_FOLLOW_DIST = 'easyFollowDefaultDistance';
const SETTING_DEFAULT_BREAK_DIST = 'easyFollowBreakDistance';
const SETTING_SMALL_ON_TOP = 'easyFollowSmallOnTop';
const SETTING_SHOW_LINES = 'easyFollowShowLines';

const VALID_MODES = new Set(['follow', 'mount', 'fixed']);

// Tracks ref-counted token IDs currently being updated by Easy-Token Follow to avoid feedback loops
const suppressedTokenCounts = new Map();
// Last known authoritative spatial state per token (from _source, immune to animation frame mutation)
const lastKnownTokenState = new Map();
// Queued movement records for microtask batching when multiple tokens update in one operation
const pendingMoves = new Map();
let pendingMoveFlushScheduled = false;
// Cached set of token IDs involved in any active link on the viewed scene (for fast O(1) refreshToken checks)
const linkedTokenIdsCache = new Set();
let linkLinesRafId = null;

function isTokenSuppressed(id) {
  return (suppressedTokenCounts.get(id) || 0) > 0;
}

function getDocSpatial(doc) {
  const s = doc?._source ?? doc;
  return {
    x: Number(s?.x ?? doc?.x ?? 0),
    y: Number(s?.y ?? doc?.y ?? 0),
    elevation: Number(s?.elevation ?? doc?.elevation ?? 0),
    level: s?.level ?? doc?.level,
    rotation: Number(s?.rotation ?? doc?.rotation ?? 0),
    width: Number(s?.width ?? doc?.width ?? 1) || 1,
    height: Number(s?.height ?? doc?.height ?? 1) || 1,
    sort: Number(s?.sort ?? doc?.sort ?? 0) || 0
  };
}

function snapshotTokenState(doc) {
  if (!doc?.id) return;
  const sp = getDocSpatial(doc);
  lastKnownTokenState.set(doc.id, {
    x: sp.x,
    y: sp.y,
    elevation: sp.elevation,
    level: sp.level,
    rotation: sp.rotation
  });
}

function rebuildTokenStateCache(scene = canvas?.scene) {
  lastKnownTokenState.clear();
  if (!scene?.tokens) return;
  for (const doc of scene.tokens) snapshotTokenState(doc);
  rebuildLinkedTokenIdsCache(scene);
}

function rebuildLinkedTokenIdsCache(scene = canvas?.scene) {
  linkedTokenIdsCache.clear();
  if (!scene) return;
  for (const l of getSceneLinks(scene)) {
    linkedTokenIdsCache.add(l.followerId);
    linkedTokenIdsCache.add(l.leaderId);
  }
}

function notifyUser(targetUserId, message) {
  if (!message) return;
  if (!targetUserId || targetUserId === game.user?.id) {
    ui.notifications.info(message);
    return;
  }
  ui.notifications.info(message);
  game.socket?.emit(SOCKET_NAME, {
    action: 'easyFollow:notify',
    processorUserId: targetUserId,
    payload: { message }
  });
}

// Active app & canvas overlay / target-picker state
let activeFollowApp = null;
let linkLinesGraphics = null;
let activeCanvasPicker = null;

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

function isEasyFollowEnabled() {
  return Boolean(getSetting(SETTING_ENABLE, true));
}

function canCurrentUserOpenFollowUI() {
  if (!isEasyFollowEnabled()) return false;
  if (game.user?.isGM) return true;
  return Boolean(getSetting(SETTING_ALLOW_PLAYERS, true));
}

function getCombatBehavior() {
  const val = String(getSetting(SETTING_COMBAT_BEHAVIOR, 'unlink'));
  return ['unlink', 'pause', 'keep'].includes(val) ? val : 'unlink';
}

function shouldKeepMountInCombat() {
  return Boolean(getSetting(SETTING_KEEP_MOUNT_COMBAT, false));
}

function getDefaultFollowDistance() {
  const n = Number(getSetting(SETTING_DEFAULT_FOLLOW_DIST, 1));
  return Number.isFinite(n) ? Math.clamp(n, 1, 5) : 1;
}

function getDefaultBreakDistance() {
  const n = Number(getSetting(SETTING_DEFAULT_BREAK_DIST, 3));
  return Number.isFinite(n) ? Math.clamp(n, 1, 15) : 3;
}

function isSmallOnTopEnabled() {
  return Boolean(getSetting(SETTING_SMALL_ON_TOP, true));
}

function shouldShowLinkLines() {
  return isEasyFollowEnabled() && Boolean(getSetting(SETTING_SHOW_LINES, true));
}

function isPrimaryAuthorityClient() {
  const activeGM = game.users?.activeGM;
  if (activeGM) return game.user?.id === activeGM.id;
  return Boolean(game.user?.isGM);
}

function refreshSceneControls() {
  if (canvas?.ready && ui.controls?.rendered) {
    ui.controls.render({ reset: true });
  }
}

/* -------------------------------------------- */
/*  Data Access & Link Graph Helpers            */
/* -------------------------------------------- */

function sanitizeLink(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const followerId = typeof raw.followerId === 'string' ? raw.followerId : '';
  const leaderId = typeof raw.leaderId === 'string' ? raw.leaderId : '';
  if (!followerId || !leaderId || followerId === leaderId) return null;
  const mode = VALID_MODES.has(raw.mode) ? raw.mode : 'follow';
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : foundry.utils.randomID(),
    followerId,
    leaderId,
    mode,
    paused: Boolean(raw.paused),
    pausedByCombat: Boolean(raw.pausedByCombat),
    offsetX: Number.isFinite(Number(raw.offsetX)) ? Number(raw.offsetX) : 0,
    offsetY: Number.isFinite(Number(raw.offsetY)) ? Number(raw.offsetY) : 0,
    elevationOffset: Number.isFinite(Number(raw.elevationOffset)) ? Number(raw.elevationOffset) : 0,
    syncRotation: typeof raw.syncRotation === 'boolean' ? raw.syncRotation : mode === 'mount',
    followDistance: Number.isFinite(Number(raw.followDistance))
      ? Math.clamp(Number(raw.followDistance), 1, 5)
      : getDefaultFollowDistance(),
    breakDistance: Number.isFinite(Number(raw.breakDistance))
      ? Math.clamp(Number(raw.breakDistance), 1, 15)
      : getDefaultBreakDistance()
  };
}

function getSceneLinks(scene = canvas?.scene) {
  if (!scene) return [];
  const raw = scene.getFlag(MODULE_ID, FLAG_LINKS);
  if (!Array.isArray(raw)) return [];
  const valid = [];
  for (const item of raw) {
    const clean = sanitizeLink(item);
    if (!clean) continue;
    if (!scene.tokens?.get(clean.followerId) || !scene.tokens?.get(clean.leaderId)) continue;
    valid.push(clean);
  }
  return valid;
}

async function saveSceneLinks(scene, links) {
  if (!scene) return;
  const cleaned = links.map(sanitizeLink).filter(Boolean);
  await scene.setFlag(MODULE_ID, FLAG_LINKS, cleaned);
}

/**
 * Prevent circular graphs (e.g. A -> B -> A) when adding `followerId -> leaderId`.
 */
function wouldCreateCycle(links, followerId, leaderId) {
  if (followerId === leaderId) return true;
  const parentMap = new Map();
  for (const l of links) {
    if (l.followerId !== followerId) {
      parentMap.set(l.followerId, l.leaderId);
    }
  }
  parentMap.set(followerId, leaderId);

  let cur = leaderId;
  const seen = new Set([followerId]);
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = parentMap.get(cur);
  }
  return false;
}

function canUserLinkTokens(user, followerDoc, leaderDoc, mode) {
  if (!user || !followerDoc || !leaderDoc) return false;
  if (followerDoc.id === leaderDoc.id) return false;
  if (user.isGM) return true;
  if (!Boolean(getSetting(SETTING_ALLOW_PLAYERS, true))) return false;

  const ownsFollower = followerDoc.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);
  const ownsLeader = leaderDoc.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);

  // Players cannot link to hidden/secret tokens they don't own
  if (leaderDoc.hidden && !ownsLeader) return false;
  if (followerDoc.hidden && !ownsFollower) return false;

  if (mode === 'mount' || mode === 'fixed') {
    return ownsFollower || ownsLeader;
  }
  return ownsFollower;
}

function canUserManageLink(user, scene, link) {
  if (!user || !scene || !link) return false;
  if (user.isGM) return true;
  if (!Boolean(getSetting(SETTING_ALLOW_PLAYERS, true))) return false;
  const followerDoc = scene.tokens?.get(link.followerId);
  const leaderDoc = scene.tokens?.get(link.leaderId);
  const ownsFollower = Boolean(followerDoc?.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER));
  const ownsLeader = Boolean(leaderDoc?.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER));
  if (link.mode === 'mount' || link.mode === 'fixed') {
    return ownsFollower || ownsLeader;
  }
  return ownsFollower;
}

/* -------------------------------------------- */
/*  Geometry, Sorting & Position Math           */
/* -------------------------------------------- */

function getGridSize(scene) {
  return scene?.dimensions?.size || scene?.grid?.size || canvas?.dimensions?.size || 100;
}

function getTokenFootprint(doc) {
  const sp = getDocSpatial(doc);
  return sp.width * sp.height;
}

function getTokenGridRadius(doc) {
  const sp = getDocSpatial(doc);
  return (sp.width + sp.height) / 4;
}

function collectConnectedTokenIds(links, seedIds) {
  const adj = new Map();
  for (const l of links) {
    if (!adj.has(l.followerId)) adj.set(l.followerId, []);
    if (!adj.has(l.leaderId)) adj.set(l.leaderId, []);
    adj.get(l.followerId).push(l.leaderId);
    adj.get(l.leaderId).push(l.followerId);
  }
  const visited = new Set();
  const queue = [];
  for (const id of seedIds) {
    if (id && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function getTokenCenter(doc, gridSize, posOverride = null) {
  const sp = getDocSpatial(doc);
  const x = posOverride ? posOverride.x : sp.x;
  const y = posOverride ? posOverride.y : sp.y;
  if (typeof doc?.getCenterPoint === 'function') {
    const pt = doc.getCenterPoint({ x, y, width: sp.width, height: sp.height });
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      return { x: pt.x, y: pt.y };
    }
  }
  const w = sp.width * gridSize;
  const h = sp.height * gridSize;
  return { x: x + (w / 2), y: y + (h / 2) };
}

function getTokenVisualCenter(tokenObj, gridSize) {
  if (tokenObj?.mesh && Number.isFinite(tokenObj.mesh.x) && Number.isFinite(tokenObj.mesh.y)) {
    return { x: tokenObj.mesh.x, y: tokenObj.mesh.y };
  }
  if (tokenObj && Number.isFinite(tokenObj.x) && Number.isFinite(tokenObj.y)) {
    const sp = getDocSpatial(tokenObj.document);
    const w = Number.isFinite(tokenObj.w) ? tokenObj.w : (sp.width * gridSize);
    const h = Number.isFinite(tokenObj.h) ? tokenObj.h : (sp.height * gridSize);
    return { x: tokenObj.x + (w / 2), y: tokenObj.y + (h / 2) };
  }
  return getTokenCenter(tokenObj.document, gridSize);
}

function computeMountPosition(riderDoc, mountDoc, link, gridSize, mountPos = null) {
  const mSp = getDocSpatial(mountDoc);
  const rSp = getDocSpatial(riderDoc);
  const mx = mountPos ? mountPos.x : mSp.x;
  const my = mountPos ? mountPos.y : mSp.y;
  const mw = mSp.width * gridSize;
  const mh = mSp.height * gridSize;
  const rw = rSp.width * gridSize;
  const rh = rSp.height * gridSize;
  return {
    x: Math.round(mx + ((mw - rw) / 2) + (link.offsetX || 0)),
    y: Math.round(my + ((mh - rh) / 2) + (link.offsetY || 0))
  };
}

function computeMountReversePosition(mountDoc, riderDoc, link, gridSize, riderPos = null) {
  const mSp = getDocSpatial(mountDoc);
  const rSp = getDocSpatial(riderDoc);
  const rx = riderPos ? riderPos.x : rSp.x;
  const ry = riderPos ? riderPos.y : rSp.y;
  const mw = mSp.width * gridSize;
  const mh = mSp.height * gridSize;
  const rw = rSp.width * gridSize;
  const rh = rSp.height * gridSize;
  return {
    x: Math.round(rx - ((mw - rw) / 2) - (link.offsetX || 0)),
    y: Math.round(ry - ((mh - rh) / 2) - (link.offsetY || 0))
  };
}

function rotatePointAround(px, py, cx, cy, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + (dx * cos) - (dy * sin),
    y: cy + (dx * sin) + (dy * cos)
  };
}

/**
 * Compute small-tokens-in-front sort updates for a connected set of linked tokens.
 * Larger footprint tokens get lower `sort`; smaller tokens get strictly higher `sort`.
 * Tie-breaker: in `mount` mode, rider always sorts above mount.
 */
function buildSmallOnTopSortUpdates(scene, links, tokenIds) {
  if (!isSmallOnTopEnabled() || !scene) return [];
  const docs = [];
  for (const id of tokenIds) {
    const doc = scene.tokens?.get(id);
    if (doc) docs.push(doc);
  }
  if (docs.length < 2) return [];

  // Map mount relationships for equal-size tie-breaking (rider above mount)
  const mountedOn = new Map();
  for (const l of links) {
    if (l.mode === 'mount' && !l.paused) {
      mountedOn.set(l.followerId, l.leaderId);
    }
  }

  const getMountDepth = id => {
    let depth = 0;
    let cur = id;
    const seen = new Set();
    while (mountedOn.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = mountedOn.get(cur);
      depth++;
    }
    return depth;
  };

  // Sort largest (back) -> smallest (front); equal size: lower mount depth (back) -> higher mount depth (front)
  docs.sort((a, b) => {
    const areaDiff = getTokenFootprint(b) - getTokenFootprint(a);
    if (Math.abs(areaDiff) > 0.001) return areaDiff;
    const depthDiff = getMountDepth(a.id) - getMountDepth(b.id);
    if (depthDiff !== 0) return depthDiff;
    return getDocSpatial(a).sort - getDocSpatial(b).sort;
  });

  // Ensure strictly increasing sort values for smaller tokens (or riders on equal-size mounts)
  const updates = [];
  let minAllowedSort = getDocSpatial(docs[0]).sort;
  for (let i = 1; i < docs.length; i++) {
    const prev = docs[i - 1];
    const cur = docs[i];
    const mustBeAbovePrev =
      (getTokenFootprint(cur) < getTokenFootprint(prev) - 0.001) ||
      (getMountDepth(cur.id) > getMountDepth(prev.id));

    const currentSort = getDocSpatial(cur).sort;
    const desiredMin = mustBeAbovePrev ? (minAllowedSort + 10) : minAllowedSort;
    if (currentSort < desiredMin) {
      updates.push({ _id: cur.id, sort: desiredMin });
      minAllowedSort = desiredMin;
    } else {
      minAllowedSort = currentSort;
    }
  }

  return updates;
}

/**
 * Snap top-left pixel coordinate to grid cell if the scene uses a discrete grid.
 */
function snapFollowerTopLeft(scene, x, y) {
  const grid = scene?.grid;
  if (!grid || grid.type === CONST.GRID_TYPES.GRIDLESS) {
    return { x: Math.round(x), y: Math.round(y) };
  }
  if (typeof grid.getTopLeftPoint === 'function') {
    const snapped = grid.getTopLeftPoint({ x: x + (getGridSize(scene) * 0.5), y: y + (getGridSize(scene) * 0.5) });
    if (snapped && Number.isFinite(snapped.x) && Number.isFinite(snapped.y)) {
      return { x: Math.round(snapped.x), y: Math.round(snapped.y) };
    }
  }
  const gs = getGridSize(scene);
  return {
    x: Math.round(x / gs) * gs,
    y: Math.round(y / gs) * gs
  };
}

/**
 * Compute trailing destination along the leader's walked path (`follow` mode).
 */
function computeFollowTargetPosition(scene, followerDoc, leaderDoc, link, moveInfo) {
  const gridSize = getGridSize(scene);
  const fSp = getDocSpatial(followerDoc);
  const lSp = getDocSpatial(leaderDoc);
  const minTouchSquares = Math.max(1, getTokenGridRadius(leaderDoc) + getTokenGridRadius(followerDoc));
  const desiredDistPx = (minTouchSquares + Math.max(0, link.followDistance - 1)) * gridSize;

  const leaderDest = { x: lSp.x, y: lSp.y };
  const leaderCenter = getTokenCenter(leaderDoc, gridSize, leaderDest);
  const followerCenter = getTokenCenter(followerDoc, gridSize, { x: fSp.x, y: fSp.y });
  const curDistPx = Math.hypot(leaderCenter.x - followerCenter.x, leaderCenter.y - followerCenter.y);

  // Already close enough on the same level -> no jittery step needed
  if (curDistPx <= desiredDistPx + (gridSize * 0.25) && fSp.level === lSp.level) {
    return null;
  }

  // Build ordered center polyline along the leader's path
  const rawPts = [];
  if (moveInfo?.origin && Number.isFinite(moveInfo.origin.x) && Number.isFinite(moveInfo.origin.y)) {
    rawPts.push(getTokenCenter(leaderDoc, gridSize, moveInfo.origin));
  }
  const waypoints = moveInfo?.waypoints ?? [];
  for (const wp of waypoints) {
    if (Number.isFinite(wp?.x) && Number.isFinite(wp?.y)) {
      rawPts.push(getTokenCenter(leaderDoc, gridSize, wp));
    }
  }
  rawPts.push(leaderCenter);

  // Deduplicate consecutive identical points
  const path = [];
  for (const pt of rawPts) {
    const prev = path.at(-1);
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1) {
      path.push(pt);
    }
  }

  // Walk backward from leader's new center by `desiredDistPx`
  let targetCenter = null;
  if (path.length >= 2) {
    let remaining = desiredDistPx;
    for (let i = path.length - 1; i >= 1; i--) {
      const b = path[i];
      const a = path[i - 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen <= 0.001) continue;
      if (segLen >= remaining) {
        const ratio = remaining / segLen;
        targetCenter = {
          x: b.x + ((a.x - b.x) * ratio),
          y: b.y + ((a.y - b.y) * ratio)
        };
        break;
      }
      remaining -= segLen;
    }
    // If total leader path was shorter than desiredDistPx, continue remaining distance
    // from leader's origin toward the follower's current position so followDistance stays exact
    if (!targetCenter) {
      const originPt = path[0];
      const vx = followerCenter.x - originPt.x;
      const vy = followerCenter.y - originPt.y;
      const distToFollower = Math.hypot(vx, vy);
      if (distToFollower > 1 && remaining > 0) {
        const step = Math.min(remaining, distToFollower);
        targetCenter = {
          x: originPt.x + ((vx / distToFollower) * step),
          y: originPt.y + ((vy / distToFollower) * step)
        };
      } else {
        targetCenter = originPt;
      }
    }
  } else {
    // Leader jumped without origin -> step to point `desiredDistPx` from leader toward follower
    const vx = followerCenter.x - leaderCenter.x;
    const vy = followerCenter.y - leaderCenter.y;
    const len = Math.hypot(vx, vy) || 1;
    targetCenter = {
      x: leaderCenter.x + ((vx / len) * desiredDistPx),
      y: leaderCenter.y + ((vy / len) * desiredDistPx)
    };
  }

  const fw = fSp.width * gridSize;
  const fh = fSp.height * gridSize;
  const topLeftX = targetCenter.x - (fw / 2);
  const topLeftY = targetCenter.y - (fh / 2);
  return snapFollowerTopLeft(scene, topLeftX, topLeftY);
}

/* -------------------------------------------- */
/*  Core Link Operations (Authoritative)        */
/* -------------------------------------------- */

async function executeCreateLinks({ sceneId, followerIds, leaderId, mode, userId }) {
  const scene = game.scenes?.get(sceneId);
  if (!scene) return { ok: false, reason: 'noScene' };
  const user = game.users?.get(userId) ?? game.user;
  const leaderDoc = scene.tokens?.get(leaderId);
  if (!leaderDoc) return { ok: false, reason: 'noLeader' };

  const cleanMode = VALID_MODES.has(mode) ? mode : 'follow';
  const links = getSceneLinks(scene);
  const gridSize = getGridSize(scene);
  const tokenUpdates = [];
  const affectedIds = new Set([leaderId]);
  let createdCount = 0;
  let cycleBlocked = false;
  let permissionBlocked = false;

  for (const followerId of followerIds) {
    const followerDoc = scene.tokens?.get(followerId);
    if (!followerDoc || followerDoc.id === leaderDoc.id) continue;

    if (!canUserLinkTokens(user, followerDoc, leaderDoc, cleanMode)) {
      permissionBlocked = true;
      continue;
    }
    if (wouldCreateCycle(links, followerId, leaderId)) {
      cycleBlocked = true;
      continue;
    }

    // Replace any prior outgoing link for this follower
    const existingIdx = links.findIndex(l => l.followerId === followerId);
    if (existingIdx >= 0) links.splice(existingIdx, 1);

    const fSp = getDocSpatial(followerDoc);
    const lSp = getDocSpatial(leaderDoc);
    const newLink = sanitizeLink({
      id: foundry.utils.randomID(),
      followerId,
      leaderId,
      mode: cleanMode,
      paused: false,
      pausedByCombat: false,
      offsetX: cleanMode === 'fixed' ? Math.round(fSp.x - lSp.x) : 0,
      offsetY: cleanMode === 'fixed' ? Math.round(fSp.y - lSp.y) : 0,
      elevationOffset: cleanMode === 'fixed' ? (fSp.elevation - lSp.elevation) : 0,
      syncRotation: cleanMode === 'mount',
      followDistance: getDefaultFollowDistance(),
      breakDistance: getDefaultBreakDistance()
    });
    links.push(newLink);
    affectedIds.add(followerId);
    createdCount++;

    // In mount mode, immediately snap rider centered onto the mount
    if (cleanMode === 'mount') {
      const pos = computeMountPosition(followerDoc, leaderDoc, newLink, gridSize);
      const upd = {
        _id: followerId,
        x: pos.x,
        y: pos.y,
        elevation: lSp.elevation + newLink.elevationOffset
      };
      if (lSp.level && fSp.level !== lSp.level) {
        upd.level = lSp.level;
      }
      if (newLink.syncRotation && Number.isFinite(lSp.rotation)) {
        upd.rotation = lSp.rotation;
      }
      tokenUpdates.push(upd);
    }
  }

  if (createdCount === 0) {
    if (cycleBlocked) return { ok: false, reason: 'cycle' };
    if (permissionBlocked) return { ok: false, reason: 'permission' };
    return { ok: false, reason: 'none' };
  }

  // Ensure smaller tokens render in front of larger tokens across the entire connected cluster
  const clusterIds = collectConnectedTokenIds(links, affectedIds);
  const sortUpdates = buildSmallOnTopSortUpdates(scene, links, clusterIds);
  const mergedUpdates = mergeTokenUpdateArrays(tokenUpdates, sortUpdates);

  await saveSceneLinks(scene, links);
  if (mergedUpdates.length > 0) {
    await applySuppressedTokenUpdates(scene, mergedUpdates);
  }

  return { ok: true, count: createdCount };
}

async function executeRemoveLink({ sceneId, linkId, userId }) {
  const scene = game.scenes?.get(sceneId);
  if (!scene) return { ok: false };
  const user = game.users?.get(userId) ?? game.user;
  const links = getSceneLinks(scene);
  const target = links.find(l => l.id === linkId);
  if (!target) return { ok: false };
  if (!canUserManageLink(user, scene, target)) return { ok: false, reason: 'permission' };

  const remaining = links.filter(l => l.id !== linkId);
  await saveSceneLinks(scene, remaining);
  return { ok: true };
}

async function executeUpdateLink({ sceneId, linkId, patch, userId }) {
  const scene = game.scenes?.get(sceneId);
  if (!scene) return { ok: false };
  const user = game.users?.get(userId) ?? game.user;
  const links = getSceneLinks(scene);
  const idx = links.findIndex(l => l.id === linkId);
  if (idx < 0) return { ok: false };
  const cur = links[idx];
  if (!canUserManageLink(user, scene, cur)) return { ok: false, reason: 'permission' };

  const nextMode = VALID_MODES.has(patch?.mode) ? patch.mode : cur.mode;
  const followerDoc = scene.tokens?.get(cur.followerId);
  const leaderDoc = scene.tokens?.get(cur.leaderId);
  if (!followerDoc || !leaderDoc) return { ok: false };

  const merged = {
    ...cur,
    ...patch,
    id: cur.id,
    followerId: cur.followerId,
    leaderId: cur.leaderId,
    mode: nextMode
  };

  // Recompute sensible offsets when switching mode
  const fSp = getDocSpatial(followerDoc);
  const lSp = getDocSpatial(leaderDoc);
  if (patch?.mode && patch.mode !== cur.mode) {
    if (nextMode === 'fixed') {
      merged.offsetX = Math.round(fSp.x - lSp.x);
      merged.offsetY = Math.round(fSp.y - lSp.y);
      merged.elevationOffset = fSp.elevation - lSp.elevation;
    } else if (nextMode === 'mount') {
      merged.offsetX = 0;
      merged.offsetY = 0;
      merged.syncRotation = true;
    }
  }

  const updatedLink = sanitizeLink(merged);
  if (!updatedLink) return { ok: false };
  links[idx] = updatedLink;

  const tokenUpdates = [];
  if (nextMode === 'mount' && patch?.mode === 'mount') {
    const gridSize = getGridSize(scene);
    const pos = computeMountPosition(followerDoc, leaderDoc, updatedLink, gridSize);
    tokenUpdates.push({
      _id: followerDoc.id,
      x: pos.x,
      y: pos.y,
      elevation: lSp.elevation + updatedLink.elevationOffset,
      ...(lSp.level ? { level: lSp.level } : {})
    });
  }

  const clusterIds = collectConnectedTokenIds(links, [cur.followerId, cur.leaderId]);
  const sortUpdates = buildSmallOnTopSortUpdates(scene, links, clusterIds);
  const finalUpdates = mergeTokenUpdateArrays(tokenUpdates, sortUpdates);

  await saveSceneLinks(scene, links);
  if (finalUpdates.length > 0) {
    await applySuppressedTokenUpdates(scene, finalUpdates);
  }
  return { ok: true };
}

async function executeBulkAction({ sceneId, action, userId }) {
  const scene = game.scenes?.get(sceneId);
  if (!scene) return { ok: false };
  const user = game.users?.get(userId) ?? game.user;
  if (!user?.isGM) return { ok: false, reason: 'permission' };

  const links = getSceneLinks(scene);
  if (action === 'unlinkAll') {
    await saveSceneLinks(scene, []);
    return { ok: true };
  }
  if (action === 'pauseAll' || action === 'resumeAll') {
    const paused = action === 'pauseAll';
    const next = links.map(l => ({ ...l, paused, pausedByCombat: false }));
    await saveSceneLinks(scene, next);
    return { ok: true };
  }
  return { ok: false };
}

function mergeTokenUpdateArrays(...arrays) {
  const byId = new Map();
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (const u of arr) {
      if (!u?._id) continue;
      const prev = byId.get(u._id) ?? { _id: u._id };
      byId.set(u._id, { ...prev, ...u });
    }
  }
  return Array.from(byId.values());
}

async function applySuppressedTokenUpdates(scene, updates) {
  if (!scene || !Array.isArray(updates) || updates.length === 0) return;
  for (const u of updates) {
    suppressedTokenCounts.set(u._id, (suppressedTokenCounts.get(u._id) || 0) + 1);
  }
  try {
    // Bypass Foundry v14 wall/cost constraints and D&D 5e hostile token blocking so
    // Mount, Fixed Formation, and Follow never silently fail to move linked tokens.
    await scene.updateEmbeddedDocuments('Token', updates, {
      ppEasyFollow: true,
      showRuler: false,
      autoRotate: false,
      constrainOptions: {
        ignoreWalls: true,
        ignoreCost: true,
        ignoreTokens: true
      }
    });
  } catch (err) {
    console.error(`${MODULE_ID} | Easy-Token Follow failed to update linked tokens:`, err);
  } finally {
    // Keep brief microtask suppression so synchronous updateToken hooks from this batch are ignored
    queueMicrotask(() => {
      for (const u of updates) {
        const next = (suppressedTokenCounts.get(u._id) || 1) - 1;
        if (next <= 0) suppressedTokenCounts.delete(u._id);
        else suppressedTokenCounts.set(u._id, next);
      }
    });
  }
}

/* -------------------------------------------- */
/*  Client -> Active GM Socket Dispatch         */
/* -------------------------------------------- */

async function requestOperation(action, payload) {
  const fullPayload = { ...payload, userId: game.user.id };

  if (game.user.isGM) {
    return handleLocalOperation(action, fullPayload);
  }

  const activeGM = game.users?.activeGM;
  if (!activeGM) {
    ui.notifications.warn(game.i18n.localize('EASYFOLLOW.NoActiveGMWarn'));
    return { ok: false, reason: 'noGM' };
  }

  game.socket.emit(SOCKET_NAME, {
    action,
    processorUserId: activeGM.id,
    payload: fullPayload
  });
  return { ok: true, relayed: true };
}

async function handleLocalOperation(action, payload) {
  if (action === 'easyFollow:createLinks') return executeCreateLinks(payload);
  if (action === 'easyFollow:removeLink') return executeRemoveLink(payload);
  if (action === 'easyFollow:updateLink') return executeUpdateLink(payload);
  if (action === 'easyFollow:bulkAction') return executeBulkAction(payload);
  return { ok: false };
}

/* -------------------------------------------- */
/*  Movement Propagation Engine                 */
/* -------------------------------------------- */

function queueMovedToken(tokenDoc, changes, options, userId) {
  if (!isEasyFollowEnabled()) return;
  if (!tokenDoc?.parent) return;
  if (options?.ppEasyFollow || isTokenSuppressed(tokenDoc.id)) return;

  const spatialChange = ['x', 'y', 'elevation', 'level', 'rotation', 'width', 'height'].some(k => k in changes);
  if (!spatialChange) return;

  // Only the active GM executes propagation (or the initiating user if no GM is online)
  const activeGM = game.users?.activeGM;
  if (activeGM) {
    if (game.user.id !== activeGM.id) return;
  } else if (userId !== game.user.id) {
    return;
  }

  const scene = tokenDoc.parent;
  const links = getSceneLinks(scene);
  if (links.length === 0) return;

  const isLinked = links.some(l => l.followerId === tokenDoc.id || l.leaderId === tokenDoc.id);
  if (!isLinked) return;

  // IMPORTANT (Foundry v14): Token._onUpdate starts CanvasAnimation BEFORE the updateToken hook fires,
  // temporarily resetting tokenDoc.x/y back to origin for animation frame 0.
  // Always read the committed destination from `_source` / `movement.destination`, NEVER animated `doc.x/y`!
  const movement = options?._movement?.[tokenDoc.id] ?? null;
  const committed = getDocSpatial(tokenDoc);
  const dest = {
    x: Number.isFinite(movement?.destination?.x) ? movement.destination.x : committed.x,
    y: Number.isFinite(movement?.destination?.y) ? movement.destination.y : committed.y,
    elevation: Number.isFinite(movement?.destination?.elevation) ? movement.destination.elevation : committed.elevation,
    level: movement?.destination?.level ?? committed.level,
    rotation: committed.rotation
  };

  const prior = options?._ppEasyFollowPrior?.[tokenDoc.id] ?? lastKnownTokenState.get(tokenDoc.id) ?? null;
  const origin = {
    x: Number.isFinite(movement?.origin?.x) ? movement.origin.x : (Number.isFinite(prior?.x) ? prior.x : dest.x),
    y: Number.isFinite(movement?.origin?.y) ? movement.origin.y : (Number.isFinite(prior?.y) ? prior.y : dest.y),
    elevation: Number.isFinite(movement?.origin?.elevation) ? movement.origin.elevation : (Number.isFinite(prior?.elevation) ? prior.elevation : dest.elevation),
    level: movement?.origin?.level ?? prior?.level ?? dest.level,
    rotation: Number.isFinite(prior?.rotation) ? prior.rotation : dest.rotation
  };

  let sceneBucket = pendingMoves.get(scene.id);
  if (!sceneBucket) {
    sceneBucket = { scene, moves: new Map(), userId };
    pendingMoves.set(scene.id, sceneBucket);
  }
  sceneBucket.moves.set(tokenDoc.id, {
    tokenDoc,
    changes,
    dest,
    origin,
    waypoints: movement?.passed?.waypoints ?? [],
    userId
  });

  if (!pendingMoveFlushScheduled) {
    pendingMoveFlushScheduled = true;
    queueMicrotask(flushPendingMoves);
  }
}

async function flushPendingMoves() {
  pendingMoveFlushScheduled = false;
  const batches = Array.from(pendingMoves.values());
  pendingMoves.clear();

  for (const batch of batches) {
    await processMovedTokensBatch(batch.scene, batch.moves);
  }
}

async function processMovedTokensBatch(scene, movesMap) {
  if (!scene || movesMap.size === 0) return;
  const links = getSceneLinks(scene);
  if (links.length === 0) return;

  const gridSize = getGridSize(scene);
  const initialMovedIds = new Set(movesMap.keys());
  const visited = new Set(initialMovedIds);
  const brokenLinkIds = new Set();
  const brokenMessages = [];
  const updateMap = new Map();
  const affectedSortIds = new Set(initialMovedIds);

  // Track effective authoritative positions (updated as BFS propagates through chains)
  const effectivePos = new Map();
  const effectiveOrigin = new Map();
  const effectiveWaypoints = new Map();

  for (const [id, info] of movesMap.entries()) {
    const sp = getDocSpatial(info.tokenDoc);
    const dest = info.dest ?? sp;
    effectivePos.set(id, {
      x: Number.isFinite(dest.x) ? dest.x : sp.x,
      y: Number.isFinite(dest.y) ? dest.y : sp.y,
      elevation: Number.isFinite(dest.elevation) ? dest.elevation : sp.elevation,
      level: dest.level ?? sp.level,
      rotation: Number.isFinite(dest.rotation) ? dest.rotation : sp.rotation
    });
    effectiveOrigin.set(id, {
      x: Number.isFinite(info.origin?.x) ? info.origin.x : sp.x,
      y: Number.isFinite(info.origin?.y) ? info.origin.y : sp.y,
      elevation: Number.isFinite(info.origin?.elevation) ? info.origin.elevation : sp.elevation,
      level: info.origin?.level ?? sp.level,
      rotation: Number.isFinite(info.origin?.rotation) ? info.origin.rotation : sp.rotation
    });
    effectiveWaypoints.set(id, info.waypoints ?? []);
  }

  // Step 1: Check manual movement of 'follow' followers -> break link if moved too far from leader!
  for (const movedId of initialMovedIds) {
    for (const link of links) {
      if (link.paused || link.mode !== 'follow' || link.followerId !== movedId) continue;
      if (initialMovedIds.has(link.leaderId)) continue; // Both moved together in one drag

      const followerDoc = scene.tokens?.get(link.followerId);
      const leaderDoc = scene.tokens?.get(link.leaderId);
      if (!followerDoc || !leaderDoc) continue;

      const fSp = effectivePos.get(link.followerId) ?? getDocSpatial(followerDoc);
      const lSp = getDocSpatial(leaderDoc);
      const fCenter = getTokenCenter(followerDoc, gridSize, fSp);
      const lCenter = getTokenCenter(leaderDoc, gridSize, lSp);
      const rawDistGrid = Math.hypot(fCenter.x - lCenter.x, fCenter.y - lCenter.y) / gridSize;
      const footprintExtra = Math.max(0, (getTokenGridRadius(leaderDoc) + getTokenGridRadius(followerDoc)) - 1);
      const distGrid = Math.max(0, rawDistGrid - footprintExtra);
      const levelChanged = Boolean(fSp.level && lSp.level && fSp.level !== lSp.level);

      if (levelChanged || distGrid > link.breakDistance + 0.25) {
        brokenLinkIds.add(link.id);
        brokenMessages.push({
          followerName: followerDoc.name,
          leaderName: leaderDoc.name,
          userId: movesMap.get(movedId)?.userId
        });
      }
    }
  }

  // Step 2: BFS propagation for all active links
  // - 'mount' & 'fixed': bidirectional (moving either follower or leader moves the other!)
  // - 'follow': unidirectional (moving leader moves follower behind leader!)
  const queue = Array.from(initialMovedIds);
  while (queue.length > 0) {
    const srcId = queue.shift();
    const srcDoc = scene.tokens?.get(srcId);
    if (!srcDoc) continue;
    const srcSp = getDocSpatial(srcDoc);
    const srcPos = effectivePos.get(srcId);
    const srcOrig = effectiveOrigin.get(srcId);
    const srcWps = effectiveWaypoints.get(srcId) ?? [];
    const dx = srcPos.x - srcOrig.x;
    const dy = srcPos.y - srcOrig.y;
    const dElev = srcPos.elevation - srcOrig.elevation;
    const dRot = srcPos.rotation - srcOrig.rotation;
    const srcChanges = movesMap.get(srcId)?.changes ?? {};
    const sizeChanged = ('width' in srcChanges) || ('height' in srcChanges);
    const posChanged = dx !== 0 || dy !== 0 || dElev !== 0 || srcPos.level !== srcOrig.level;
    const rotChanged = Math.abs(dRot) > 0.001;

    for (const link of links) {
      if (link.paused || brokenLinkIds.has(link.id)) continue;

      let targetId = null;
      let direction = null; // 'forward' (leader -> follower) | 'reverse' (follower -> leader)
      if (link.leaderId === srcId && !visited.has(link.followerId)) {
        targetId = link.followerId;
        direction = 'forward';
      } else if (
        link.followerId === srcId &&
        (link.mode === 'mount' || link.mode === 'fixed') &&
        !visited.has(link.leaderId)
      ) {
        targetId = link.leaderId;
        direction = 'reverse';
      }

      if (!targetId) continue;
      const targetDoc = scene.tokens?.get(targetId);
      if (!targetDoc) continue;

      // In no-GM fallback, skip tokens the current user cannot update
      if (!game.user.isGM && !targetDoc.isOwner) continue;

      const tSp = getDocSpatial(targetDoc);
      const targetOrig = {
        x: tSp.x,
        y: tSp.y,
        elevation: tSp.elevation,
        level: tSp.level,
        rotation: tSp.rotation
      };

      const update = { _id: targetId };
      let nextPos = { ...targetOrig };
      let didChange = false;

      if (link.mode === 'mount') {
        if (posChanged || sizeChanged) {
          const coords = direction === 'forward'
            ? computeMountPosition(targetDoc, srcDoc, link, gridSize, srcPos)
            : computeMountReversePosition(targetDoc, srcDoc, link, gridSize, srcPos);
          if (coords.x !== targetOrig.x) { update.x = coords.x; nextPos.x = coords.x; didChange = true; }
          if (coords.y !== targetOrig.y) { update.y = coords.y; nextPos.y = coords.y; didChange = true; }
          const nextElev = direction === 'forward'
            ? srcPos.elevation + link.elevationOffset
            : srcPos.elevation - link.elevationOffset;
          if (nextElev !== targetOrig.elevation) {
            update.elevation = nextElev;
            nextPos.elevation = nextElev;
            didChange = true;
          }
          if (srcPos.level && srcPos.level !== targetOrig.level) {
            update.level = srcPos.level;
            nextPos.level = srcPos.level;
            didChange = true;
          }
        }
        if (link.syncRotation && rotChanged) {
          update.rotation = srcPos.rotation;
          nextPos.rotation = srcPos.rotation;
          didChange = true;
        }
      } else if (link.mode === 'fixed') {
        if (posChanged) {
          let nextX = Math.round(targetOrig.x + dx);
          let nextY = Math.round(targetOrig.y + dy);
          if (link.syncRotation && rotChanged) {
            const srcCenter = getTokenCenter(srcDoc, gridSize, srcPos);
            const tCenter = getTokenCenter(targetDoc, gridSize, { x: nextX, y: nextY });
            const rotated = rotatePointAround(tCenter.x, tCenter.y, srcCenter.x, srcCenter.y, dRot);
            const tw = tSp.width * gridSize;
            const th = tSp.height * gridSize;
            nextX = Math.round(rotated.x - (tw / 2));
            nextY = Math.round(rotated.y - (th / 2));
          }
          if (nextX !== targetOrig.x) { update.x = nextX; nextPos.x = nextX; didChange = true; }
          if (nextY !== targetOrig.y) { update.y = nextY; nextPos.y = nextY; didChange = true; }
          const nextElev = targetOrig.elevation + dElev;
          if (nextElev !== targetOrig.elevation) {
            update.elevation = nextElev;
            nextPos.elevation = nextElev;
            didChange = true;
          }
          if (srcPos.level && srcPos.level !== targetOrig.level) {
            update.level = srcPos.level;
            nextPos.level = srcPos.level;
            didChange = true;
          }
        } else if (link.syncRotation && rotChanged) {
          const srcCenter = getTokenCenter(srcDoc, gridSize, srcPos);
          const tCenter = getTokenCenter(targetDoc, gridSize, targetOrig);
          const rotated = rotatePointAround(tCenter.x, tCenter.y, srcCenter.x, srcCenter.y, dRot);
          const tw = tSp.width * gridSize;
          const th = tSp.height * gridSize;
          const nextX = Math.round(rotated.x - (tw / 2));
          const nextY = Math.round(rotated.y - (th / 2));
          if (nextX !== targetOrig.x) { update.x = nextX; nextPos.x = nextX; didChange = true; }
          if (nextY !== targetOrig.y) { update.y = nextY; nextPos.y = nextY; didChange = true; }
        }
        if (link.syncRotation && rotChanged) {
          const nextRot = ((targetOrig.rotation + dRot) % 360 + 360) % 360;
          update.rotation = nextRot;
          nextPos.rotation = nextRot;
          didChange = true;
        }
      } else if (link.mode === 'follow' && direction === 'forward') {
        if (posChanged) {
          const virtualLeader = {
            x: srcPos.x,
            y: srcPos.y,
            elevation: srcPos.elevation,
            level: srcPos.level,
            width: srcSp.width,
            height: srcSp.height
          };
          const targetXY = computeFollowTargetPosition(scene, targetDoc, virtualLeader, link, {
            origin: srcOrig,
            waypoints: srcWps
          });
          if (targetXY) {
            if (targetXY.x !== targetOrig.x) { update.x = targetXY.x; nextPos.x = targetXY.x; didChange = true; }
            if (targetXY.y !== targetOrig.y) { update.y = targetXY.y; nextPos.y = targetXY.y; didChange = true; }
          }
          const nextElev = srcPos.elevation + link.elevationOffset;
          if (nextElev !== targetOrig.elevation) {
            update.elevation = nextElev;
            nextPos.elevation = nextElev;
            didChange = true;
          }
          if (srcPos.level && srcPos.level !== targetOrig.level) {
            update.level = srcPos.level;
            nextPos.level = srcPos.level;
            didChange = true;
          }
        }
        if (link.syncRotation && rotChanged) {
          update.rotation = srcPos.rotation;
          nextPos.rotation = srcPos.rotation;
          didChange = true;
        }
      }

      visited.add(targetId);
      affectedSortIds.add(targetId);
      effectivePos.set(targetId, nextPos);
      effectiveOrigin.set(targetId, targetOrig);
      effectiveWaypoints.set(targetId, [targetOrig, nextPos]);
      queue.push(targetId);

      if (didChange) {
        updateMap.set(targetId, update);
      }
    }
  }

  // Persist any broken follow links
  let remainingLinks = links;
  if (brokenLinkIds.size > 0) {
    remainingLinks = links.filter(l => !brokenLinkIds.has(l.id));
    await saveSceneLinks(scene, remainingLinks);
    for (const msg of brokenMessages) {
      notifyUser(msg.userId, game.i18n.format('EASYFOLLOW.BrokenByDistance', msg));
    }
  }

  // Keep smaller tokens visually in front of larger tokens across all affected linked clusters
  const sortClusterIds = collectConnectedTokenIds(remainingLinks, affectedSortIds);
  const sortUpdates = buildSmallOnTopSortUpdates(scene, remainingLinks, sortClusterIds);
  const allUpdates = mergeTokenUpdateArrays(Array.from(updateMap.values()), sortUpdates);

  if (allUpdates.length > 0) {
    await applySuppressedTokenUpdates(scene, allUpdates);
  }
}

/* -------------------------------------------- */
/*  Combat Auto-Stop / Auto-Pause               */
/* -------------------------------------------- */

async function handleCombatLinks(combat, onlyTokenId = null) {
  if (!isEasyFollowEnabled() || !isPrimaryAuthorityClient()) return;
  const behavior = getCombatBehavior();
  if (behavior === 'keep') return;

  const scene = combat?.scene ?? canvas?.scene;
  if (!scene) return;
  const links = getSceneLinks(scene);
  if (links.length === 0) return;

  const combatTokenIds = new Set();
  if (onlyTokenId) {
    combatTokenIds.add(onlyTokenId);
  } else {
    for (const c of combat?.combatants ?? []) {
      if (c.tokenId) combatTokenIds.add(c.tokenId);
    }
  }
  if (combatTokenIds.size === 0) return;

  const keepMounts = shouldKeepMountInCombat();
  let changedCount = 0;
  let nextLinks;

  if (behavior === 'unlink') {
    nextLinks = links.filter(l => {
      const involved = combatTokenIds.has(l.followerId) || combatTokenIds.has(l.leaderId);
      if (!involved) return true;
      if (keepMounts && l.mode === 'mount') return true;
      changedCount++;
      return false;
    });
  } else {
    // behavior === 'pause'
    nextLinks = links.map(l => {
      const involved = combatTokenIds.has(l.followerId) || combatTokenIds.has(l.leaderId);
      if (!involved || l.paused) return l;
      if (keepMounts && l.mode === 'mount') return l;
      changedCount++;
      return { ...l, paused: true, pausedByCombat: true };
    });
  }

  if (changedCount === 0) return;
  await saveSceneLinks(scene, nextLinks);

  const locKey = behavior === 'unlink' ? 'EASYFOLLOW.CombatUnlinked' : 'EASYFOLLOW.CombatPaused';
  ui.notifications.info(game.i18n.format(locKey, { count: changedCount }));
}

async function handleCombatEnded(combat) {
  if (!isEasyFollowEnabled() || !isPrimaryAuthorityClient()) return;
  if (getCombatBehavior() !== 'pause') return;
  const scene = combat?.scene ?? canvas?.scene;
  if (!scene) return;
  const links = getSceneLinks(scene);
  let resumed = 0;
  const nextLinks = links.map(l => {
    if (!l.pausedByCombat) return l;
    resumed++;
    return { ...l, paused: false, pausedByCombat: false };
  });
  if (resumed > 0) {
    await saveSceneLinks(scene, nextLinks);
    ui.notifications.info(game.i18n.format('EASYFOLLOW.CombatResumed', { count: resumed }));
  }
}

/* -------------------------------------------- */
/*  Subtle Canvas Link Lines Overlay            */
/* -------------------------------------------- */

function ensureLinkLinesGraphics() {
  if (linkLinesGraphics && !linkLinesGraphics.destroyed && linkLinesGraphics.parent) return linkLinesGraphics;
  const parent = canvas?.controls ?? canvas?.stage;
  if (!parent || typeof PIXI === 'undefined') return null;

  const g = new PIXI.Graphics();
  g.eventMode = 'none';
  g.interactiveChildren = false;
  g.zIndex = 99980;
  parent.sortableChildren = true;
  parent.addChild(g);
  linkLinesGraphics = g;
  return g;
}

function drawDashedLine(g, x0, y0, x1, y1, dashLen, gapLen) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  let dist = 0;
  while (dist < len) {
    const segEnd = Math.min(len, dist + dashLen);
    g.moveTo(x0 + (ux * dist), y0 + (uy * dist));
    g.lineTo(x0 + (ux * segEnd), y0 + (uy * segEnd));
    dist += dashLen + gapLen;
  }
}

function refreshLinkLinesOverlay() {
  if (!canvas?.ready || !canvas.scene) return;
  const g = ensureLinkLinesGraphics();
  if (!g) return;
  g.clear();

  if (!shouldShowLinkLines()) {
    g.visible = false;
    return;
  }

  const links = getSceneLinks(canvas.scene);
  if (links.length === 0) {
    g.visible = false;
    return;
  }

  const appOpen = Boolean(activeFollowApp?.rendered);
  const controlledIds = new Set((canvas.tokens?.controlled ?? []).map(t => t.id));
  const hoveredId = canvas.tokens?.hover?.id ?? null;

  const scale = Math.max(0.1, canvas?.stage?.scale?.x || 1);
  const gridSize = getGridSize(canvas.scene);
  const strokeW = 2.5 / scale;
  const dash = 8 / scale;
  const gap = 6 / scale;
  const dotR = 4.5 / scale;

  let drewAny = false;
  for (const link of links) {
    const fObj = canvas.tokens?.get(link.followerId);
    const lObj = canvas.tokens?.get(link.leaderId);
    if (!fObj || !lObj || fObj.destroyed || lObj.destroyed) continue;
    if (!fObj.visible || !lObj.visible) continue;

    // Show lines when the Follow window is open, or when hovering/selecting either token
    const isRelevant =
      appOpen ||
      controlledIds.has(link.followerId) ||
      controlledIds.has(link.leaderId) ||
      hoveredId === link.followerId ||
      hoveredId === link.leaderId;
    if (!isRelevant) continue;

    // Non-GM players only see lines for links they can see/manage
    if (!game.user.isGM && !canUserManageLink(game.user, canvas.scene, link)) continue;

    // Use live animated visual center so lines stay smoothly glued to tokens at 60fps
    const fc = getTokenVisualCenter(fObj, gridSize);
    const lc = getTokenVisualCenter(lObj, gridSize);
    const color = link.paused
      ? 0xf59e0b
      : (link.mode === 'mount' ? 0x38bdf8 : (link.mode === 'fixed' ? 0x34d399 : 0xc084fc));

    g.lineStyle(strokeW, color, link.paused ? 0.55 : 0.85);
    drawDashedLine(g, fc.x, fc.y, lc.x, lc.y, dash, gap);
    g.lineStyle(0);
    g.beginFill(color, 0.9);
    g.drawCircle(fc.x, fc.y, dotR);
    g.drawCircle(lc.x, lc.y, dotR);
    g.endFill();
    drewAny = true;
  }

  g.visible = drewAny;
}

function scheduleLinkLinesRefresh() {
  if (typeof requestAnimationFrame !== 'function') {
    refreshLinkLinesOverlay();
    return;
  }
  if (linkLinesRafId !== null) return;
  linkLinesRafId = requestAnimationFrame(() => {
    linkLinesRafId = null;
    refreshLinkLinesOverlay();
  });
}

function destroyLinkLinesOverlay() {
  if (linkLinesRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(linkLinesRafId);
    linkLinesRafId = null;
  }
  if (linkLinesGraphics && !linkLinesGraphics.destroyed) {
    linkLinesGraphics.parent?.removeChild(linkLinesGraphics);
    linkLinesGraphics.destroy();
  }
  linkLinesGraphics = null;
}

/* -------------------------------------------- */
/*  Interactive Canvas Target Picker            */
/* -------------------------------------------- */

function cancelCanvasTargetPicker() {
  if (!activeCanvasPicker) return;
  const { cleanup } = activeCanvasPicker;
  activeCanvasPicker = null;
  cleanup();
}

function startCanvasTargetPicker({ sourceIds, mode, onPicked }) {
  cancelCanvasTargetPicker();
  if (!canvas?.ready || !canvas.stage) return;

  const sourceSet = new Set(sourceIds);
  const view = canvas.app?.view;
  const prevCursor = view?.style?.cursor ?? '';
  if (view) view.style.cursor = 'crosshair';

  ui.notifications.info(game.i18n.localize('EASYFOLLOW.PickTargetPrompt'));

  const findTokenAtCanvasPoint = pt => {
    const candidates = [];
    for (const token of canvas.tokens?.placeables ?? []) {
      if (!token || token.destroyed || !token.visible) continue;
      if (sourceSet.has(token.id)) continue;
      const b = token.bounds;
      if (b && pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height) {
        candidates.push(token);
      }
    }
    if (candidates.length === 0) return null;
    // Prefer topmost visually sorted token
    candidates.sort((a, b) => (b.document.elevation - a.document.elevation) || (b.document.sort - a.document.sort));
    return candidates[0];
  };

  const onPointerDown = ev => {
    if (ev.button === 2) {
      ev.preventDefault();
      ev.stopPropagation();
      cancelCanvasTargetPicker();
      return;
    }
    if (ev.button !== 0) return;

    // Ignore clicks inside UI windows (let user click Cancel or buttons normally)
    const targetEl = ev.target;
    if (view && targetEl !== view) return;

    const rect = view.getBoundingClientRect();
    const screenX = ev.clientX - rect.left;
    const screenY = ev.clientY - rect.top;
    const worldPt = canvas.stage.worldTransform.applyInverse({ x: screenX, y: screenY });
    const pickedToken = findTokenAtCanvasPoint(worldPt);
    if (!pickedToken) return;

    ev.preventDefault();
    ev.stopPropagation();
    cancelCanvasTargetPicker();
    onPicked(pickedToken.document, mode);
  };

  const onKeyDown = ev => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cancelCanvasTargetPicker();
    }
  };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);

  activeCanvasPicker = {
    cleanup() {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      if (view) view.style.cursor = prevCursor;
      activeFollowApp?.render();
    }
  };
  activeFollowApp?.render();
}

/* -------------------------------------------- */
/*  Styles & ApplicationV2 UI                   */
/* -------------------------------------------- */

function ensureEasyFollowStyles() {
  if (document.getElementById('pp-easy-follow-styles')) return;
  const style = document.createElement('style');
  style.id = 'pp-easy-follow-styles';
  style.textContent = `
    .pp-easy-follow-app .window-content {
      padding: 0 !important;
      display: flex !important;
      flex-direction: column !important;
      overflow: hidden !important;
    }
    .pp-ef-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      font-family: var(--font-primary, Signika, sans-serif);
    }
    .pp-ef-tabs {
      display: flex;
      gap: 6px;
      padding: 10px 14px 8px 14px;
      background: rgba(0, 0, 0, 0.25);
      border-bottom: 1px solid rgba(255, 255, 255, 0.12);
      flex-shrink: 0;
    }
    .pp-easy-follow-app .pp-ef-tab {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: auto;
      min-height: 30px;
      line-height: 1.25;
      white-space: nowrap;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.04);
      color: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      cursor: pointer;
    }
    .pp-easy-follow-app .pp-ef-tab.active {
      background: rgba(155, 89, 182, 0.32);
      border-color: rgba(186, 120, 214, 0.85);
    }
    .pp-ef-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .pp-ef-card {
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.11);
      border-radius: 8px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pp-ef-label {
      font-size: 0.78rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.72;
      line-height: 1.3;
    }
    .pp-ef-modes {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      align-items: stretch;
    }
    .pp-easy-follow-app button.pp-ef-mode-btn {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      justify-content: flex-start;
      gap: 5px;
      height: auto !important;
      min-height: 80px;
      padding: 10px 11px;
      line-height: 1.35 !important;
      white-space: normal !important;
      overflow: visible;
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(0, 0, 0, 0.24);
      color: inherit;
      text-align: left;
      cursor: pointer;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .pp-easy-follow-app button.pp-ef-mode-btn:hover {
      background: rgba(255, 255, 255, 0.07);
    }
    .pp-easy-follow-app button.pp-ef-mode-btn.active {
      background: rgba(155, 89, 182, 0.28);
      border-color: rgba(192, 132, 252, 0.9);
    }
    .pp-easy-follow-app .pp-ef-mode-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      font-size: 0.9rem;
      line-height: 1.25;
      white-space: normal;
    }
    .pp-easy-follow-app .pp-ef-mode-desc {
      font-size: 0.78rem;
      line-height: 1.35;
      opacity: 0.8;
      white-space: normal;
      word-break: break-word;
    }
    .pp-ef-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pp-ef-row select {
      flex: 1 1 180px;
    }
    .pp-easy-follow-app .pp-ef-row button {
      height: auto;
      min-height: 30px;
      line-height: 1.25;
      white-space: nowrap;
      flex: 0 0 auto;
    }
    .pp-ef-group {
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.2);
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pp-ef-group-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pp-ef-token-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-weight: 700;
      font-size: 0.9rem;
      min-width: 0;
    }
    .pp-ef-token-chip img {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      object-fit: cover;
      border: 1px solid rgba(255, 255, 255, 0.28);
      flex: 0 0 26px;
    }
    .pp-ef-link-item {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 8px 10px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.09);
    }
    .pp-ef-link-item.is-paused {
      opacity: 0.65;
    }
    .pp-ef-link-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pp-ef-link-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      font-size: 0.82rem;
    }
    .pp-ef-link-controls select {
      height: 26px;
      font-size: 0.82rem;
      padding: 0 6px;
    }
    .pp-ef-link-controls input[type="number"] {
      width: 52px;
      height: 26px;
      text-align: center;
      font-size: 0.82rem;
    }
    .pp-ef-inline-field {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: 4px;
      background: rgba(0, 0, 0, 0.22);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .pp-ef-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #2ecc71;
      flex: 0 0 8px;
    }
    .pp-ef-dot.paused {
      background: #f59e0b;
    }
    .pp-ef-badge {
      font-size: 0.72rem;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 4px;
      background: rgba(155, 89, 182, 0.24);
      border: 1px solid rgba(192, 132, 252, 0.55);
    }
    .pp-ef-empty {
      padding: 18px 12px;
      text-align: center;
      opacity: 0.75;
      font-size: 0.88rem;
      border: 1px dashed rgba(255, 255, 255, 0.16);
      border-radius: 8px;
    }
    .pp-ef-picker-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 7px;
      background: rgba(155, 89, 182, 0.26);
      border: 1px solid rgba(192, 132, 252, 0.85);
      font-size: 0.85rem;
      font-weight: 600;
    }
    .pp-ef-icon-btn {
      padding: 4px 8px !important;
      min-height: 26px !important;
      font-size: 0.8rem !important;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .pp-ef-danger {
      color: #fca5a5 !important;
      border-color: rgba(248, 113, 113, 0.45) !important;
    }
  `;
  document.head.appendChild(style);
}

function getTokenImage(doc) {
  return doc?.texture?.src || doc?.actor?.img || 'icons/svg/mystery-man.svg';
}

function getSelectableSourceTokens(scene) {
  if (!scene) return [];
  const all = Array.from(scene.tokens ?? []);
  if (game.user.isGM) return all;
  return all.filter(t => t.isOwner && !t.hidden);
}

function getSelectableTargetTokens(scene, excludeIds) {
  if (!scene) return [];
  const ex = new Set(excludeIds);
  return Array.from(scene.tokens ?? []).filter(t => {
    if (ex.has(t.id)) return false;
    if (game.user.isGM) return true;
    return !t.hidden || t.isOwner;
  });
}

class EasyFollowApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: 'pp-easy-follow-app',
    classes: ['pp-easy-follow-app'],
    tag: 'div',
    window: {
      title: 'EASYFOLLOW.WindowTitle',
      icon: 'fa-solid fa-link',
      resizable: true
    },
    position: {
      width: 600,
      height: 580
    }
  };

  constructor(options = {}) {
    super(options);
    this.activeTab = options.initialTab || (game.user.isGM ? 'overview' : 'link');
    this.selectedMode = 'follow';
    const controlled = (canvas?.tokens?.controlled ?? [])
      .map(t => t.document)
      .filter(d => d && (game.user.isGM || d.isOwner));
    this.selectedSourceId = controlled.length === 1 ? controlled[0].id : null;
    this.selectedTargetId = null;
  }

  #getActiveSourceIds(scene) {
    const controlled = (canvas?.tokens?.controlled ?? [])
      .map(t => t.document)
      .filter(d => d && (game.user.isGM || d.isOwner));
    if (controlled.length > 1) return controlled.map(d => d.id);

    const owned = getSelectableSourceTokens(scene);
    if (this.selectedSourceId && owned.some(t => t.id === this.selectedSourceId)) {
      return [this.selectedSourceId];
    }
    if (controlled.length === 1) {
      this.selectedSourceId = controlled[0].id;
      return [controlled[0].id];
    }
    if (owned.length > 0) {
      this.selectedSourceId = owned[0].id;
      return [owned[0].id];
    }
    return [];
  }

  async _renderHTML(_context, _options) {
    ensureEasyFollowStyles();
    const scene = canvas?.scene;
    if (!scene) {
      return `<div class="pp-ef-shell"><div class="pp-ef-body"><div class="pp-ef-empty">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.NoScene'))}</div></div></div>`;
    }

    const isGM = game.user.isGM;
    const links = getSceneLinks(scene);
    const visibleLinks = isGM ? links : links.filter(l => canUserManageLink(game.user, scene, l));

    // If GM opens with 0 links and hasn't explicitly picked overview, default smoothly to linker
    if (isGM && this.activeTab === 'overview' && links.length === 0 && !this._userSwitchedTab) {
      this.activeTab = 'link';
    }

    const tabsHtml = isGM
      ? `
        <div class="pp-ef-tabs">
          <button type="button" class="pp-ef-tab ${this.activeTab === 'overview' ? 'active' : ''}" data-ef-tab="overview">
            <i class="fa-solid fa-diagram-project" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.format('EASYFOLLOW.TabOverview', { count: links.length }))}</span>
          </button>
          <button type="button" class="pp-ef-tab ${this.activeTab === 'link' ? 'active' : ''}" data-ef-tab="link">
            <i class="fa-solid fa-link" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.TabLink'))}</span>
          </button>
        </div>
      `
      : '';

    const pickerBannerHtml = activeCanvasPicker
      ? `
        <div class="pp-ef-picker-banner">
          <span><i class="fa-solid fa-crosshairs" inert></i> ${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.PickTargetBanner'))}</span>
          <button type="button" class="pp-ef-icon-btn" data-ef-action="cancelPicker">
            ${foundry.utils.escapeHTML(game.i18n.localize('Cancel'))}
          </button>
        </div>
      `
      : '';

    let bodyHtml = '';
    if (isGM && this.activeTab === 'overview') {
      bodyHtml = this.#renderGMOverview(scene, links);
    } else {
      bodyHtml = this.#renderLinkerView(scene, visibleLinks, isGM);
    }

    return `
      <div class="pp-ef-shell">
        ${tabsHtml}
        <div class="pp-ef-body">
          ${pickerBannerHtml}
          ${bodyHtml}
        </div>
      </div>
    `;
  }

  #renderLinkerView(scene, visibleLinks, isGM) {
    const sourceIds = this.#getActiveSourceIds(scene);
    const selectableSources = getSelectableSourceTokens(scene);
    const controlledCount = (canvas?.tokens?.controlled ?? []).filter(t => isGM || t.document?.isOwner).length;
    const targets = getSelectableTargetTokens(scene, sourceIds);

    if (!this.selectedTargetId || !targets.some(t => t.id === this.selectedTargetId)) {
      this.selectedTargetId = targets[0]?.id ?? '';
    }

    const sourceControlHtml = controlledCount > 1
      ? `<div class="pp-ef-row"><span class="pp-ef-badge">${foundry.utils.escapeHTML(game.i18n.format('EASYFOLLOW.MultiSelected', { count: controlledCount }))}</span></div>`
      : selectableSources.length === 0
        ? `<div class="pp-ef-empty">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.NoOwnedTokens'))}</div>`
        : `
          <div class="pp-ef-row">
            <select data-ef-source-select>
              ${selectableSources.map(t => {
                const selected = sourceIds.includes(t.id) ? 'selected' : '';
                return `<option value="${foundry.utils.escapeHTML(t.id)}" ${selected}>${foundry.utils.escapeHTML(t.name)}</option>`;
              }).join('')}
            </select>
          </div>
        `;

    const modes = [
      { id: 'follow', icon: 'fa-solid fa-paw', title: 'EASYFOLLOW.ModeFollow', desc: 'EASYFOLLOW.ModeFollowDesc' },
      { id: 'mount', icon: 'fa-solid fa-horse', title: 'EASYFOLLOW.ModeMount', desc: 'EASYFOLLOW.ModeMountDesc' },
      { id: 'fixed', icon: 'fa-solid fa-people-arrows', title: 'EASYFOLLOW.ModeFixed', desc: 'EASYFOLLOW.ModeFixedDesc' }
    ];

    const modesHtml = modes.map(m => `
      <button type="button" class="pp-ef-mode-btn ${this.selectedMode === m.id ? 'active' : ''}" data-ef-mode="${m.id}">
        <span class="pp-ef-mode-title"><i class="${m.icon}" inert></i> ${foundry.utils.escapeHTML(game.i18n.localize(m.title))}</span>
        <span class="pp-ef-mode-desc">${foundry.utils.escapeHTML(game.i18n.localize(m.desc))}</span>
      </button>
    `).join('');

    const targetSelectHtml = targets.length === 0
      ? `<div class="pp-ef-empty">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.NoTargetTokens'))}</div>`
      : `
        <div class="pp-ef-row">
          <select data-ef-target-select>
            ${targets.map(t => {
              const selected = t.id === this.selectedTargetId ? 'selected' : '';
              return `<option value="${foundry.utils.escapeHTML(t.id)}" ${selected}>${foundry.utils.escapeHTML(t.name)}</option>`;
            }).join('')}
          </select>
          <button type="button" data-ef-action="linkSelected" ${sourceIds.length === 0 ? 'disabled' : ''}>
            <i class="fa-solid fa-link" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.LinkBtn'))}</span>
          </button>
          <button type="button" data-ef-action="pickOnCanvas" ${sourceIds.length === 0 ? 'disabled' : ''}>
            <i class="fa-solid fa-crosshairs" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.PickOnMapBtn'))}</span>
          </button>
        </div>
      `;

    const myLinksHtml = visibleLinks.length === 0
      ? `<div class="pp-ef-empty">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.NoActiveLinks'))}</div>`
      : visibleLinks.map(link => {
        const fDoc = scene.tokens?.get(link.followerId);
        const lDoc = scene.tokens?.get(link.leaderId);
        if (!fDoc || !lDoc) return '';
        const modeLabel = game.i18n.localize(
          link.mode === 'mount' ? 'EASYFOLLOW.ModeMount'
            : (link.mode === 'fixed' ? 'EASYFOLLOW.ModeFixed' : 'EASYFOLLOW.ModeFollow')
        );
        return `
          <div class="pp-ef-link-item ${link.paused ? 'is-paused' : ''}">
            <div class="pp-ef-link-top">
              <div class="pp-ef-row">
                <span class="pp-ef-dot ${link.paused ? 'paused' : ''}"></span>
                <span class="pp-ef-token-chip">
                  <img src="${foundry.utils.escapeHTML(getTokenImage(fDoc))}" alt="">
                  <span>${foundry.utils.escapeHTML(fDoc.name)}</span>
                </span>
                <i class="fa-solid fa-arrow-right" inert></i>
                <span class="pp-ef-token-chip">
                  <img src="${foundry.utils.escapeHTML(getTokenImage(lDoc))}" alt="">
                  <span>${foundry.utils.escapeHTML(lDoc.name)}</span>
                </span>
                <span class="pp-ef-badge">${foundry.utils.escapeHTML(modeLabel)}</span>
              </div>
              <button type="button" class="pp-ef-icon-btn pp-ef-danger" data-ef-action="unlink" data-link-id="${foundry.utils.escapeHTML(link.id)}">
                <i class="fa-solid fa-link-slash" inert></i>
                <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.UnlinkBtn'))}</span>
              </button>
            </div>
          </div>
        `;
      }).join('');

    return `
      <div class="pp-ef-card">
        <span class="pp-ef-label">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.StepSource'))}</span>
        ${sourceControlHtml}
      </div>

      <div class="pp-ef-card">
        <span class="pp-ef-label">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.StepMode'))}</span>
        <div class="pp-ef-modes">${modesHtml}</div>
      </div>

      <div class="pp-ef-card">
        <span class="pp-ef-label">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.StepTarget'))}</span>
        ${targetSelectHtml}
      </div>

      <div class="pp-ef-card">
        <span class="pp-ef-label">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ActiveLinksHeading'))}</span>
        ${myLinksHtml}
      </div>
    `;
  }

  #renderGMOverview(scene, links) {
    if (links.length === 0) {
      return `<div class="pp-ef-empty">${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.NoActiveLinksGM'))}</div>`;
    }

    const allPaused = links.every(l => l.paused);
    const toolbarHtml = `
      <div class="pp-ef-row" style="justify-content: space-between;">
        <span class="pp-ef-label">${foundry.utils.escapeHTML(game.i18n.format('EASYFOLLOW.GMSceneSummary', { count: links.length, scene: scene.name }))}</span>
        <div class="pp-ef-row">
          <button type="button" class="pp-ef-icon-btn" data-ef-action="${allPaused ? 'resumeAll' : 'pauseAll'}">
            <i class="fa-solid ${allPaused ? 'fa-play' : 'fa-pause'}" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.localize(allPaused ? 'EASYFOLLOW.ResumeAllBtn' : 'EASYFOLLOW.PauseAllBtn'))}</span>
          </button>
          <button type="button" class="pp-ef-icon-btn pp-ef-danger" data-ef-action="unlinkAll">
            <i class="fa-solid fa-trash" inert></i>
            <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.UnlinkAllBtn'))}</span>
          </button>
        </div>
      </div>
    `;

    // Group links by leaderId
    const byLeader = new Map();
    for (const l of links) {
      const arr = byLeader.get(l.leaderId) ?? [];
      arr.push(l);
      byLeader.set(l.leaderId, arr);
    }

    const groupsHtml = Array.from(byLeader.entries()).map(([leaderId, groupLinks]) => {
      const lDoc = scene.tokens?.get(leaderId);
      if (!lDoc) return '';
      const rowsHtml = groupLinks.map(link => {
        const fDoc = scene.tokens?.get(link.followerId);
        if (!fDoc) return '';

        const modeFieldsHtml = link.mode === 'follow'
          ? `
            <label class="pp-ef-inline-field" title="${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.FollowDistLabel'))}">
              <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.DistShort'))}:</span>
              <input type="number" min="1" max="5" step="1" value="${link.followDistance}" data-ef-field="followDistance" data-link-id="${foundry.utils.escapeHTML(link.id)}">
            </label>
            <label class="pp-ef-inline-field" title="${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.BreakDistLabel'))}">
              <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.BreakShort'))}:</span>
              <input type="number" min="1" max="15" step="1" value="${link.breakDistance}" data-ef-field="breakDistance" data-link-id="${foundry.utils.escapeHTML(link.id)}">
            </label>
          `
          : `
            <label class="pp-ef-inline-field">
              <input type="checkbox" ${link.syncRotation ? 'checked' : ''} data-ef-field="syncRotation" data-link-id="${foundry.utils.escapeHTML(link.id)}">
              <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.SyncRotation'))}</span>
            </label>
            <label class="pp-ef-inline-field" title="${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ElevOffsetLabel'))}">
              <span>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ElevShort'))}:</span>
              <input type="number" min="-100" max="100" step="5" value="${link.elevationOffset}" data-ef-field="elevationOffset" data-link-id="${foundry.utils.escapeHTML(link.id)}">
            </label>
          `;

        return `
          <div class="pp-ef-link-item ${link.paused ? 'is-paused' : ''}">
            <div class="pp-ef-link-top">
              <div class="pp-ef-row">
                <span class="pp-ef-dot ${link.paused ? 'paused' : ''}"></span>
                <span class="pp-ef-token-chip">
                  <img src="${foundry.utils.escapeHTML(getTokenImage(fDoc))}" alt="">
                  <span>${foundry.utils.escapeHTML(fDoc.name)}</span>
                </span>
              </div>
              <div class="pp-ef-row">
                <button type="button" class="pp-ef-icon-btn" data-ef-action="focusToken" data-token-id="${foundry.utils.escapeHTML(fDoc.id)}" title="${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.FocusTokenTip'))}">
                  <i class="fa-solid fa-location-crosshairs" inert></i>
                </button>
                <button type="button" class="pp-ef-icon-btn" data-ef-action="togglePause" data-link-id="${foundry.utils.escapeHTML(link.id)}">
                  <i class="fa-solid ${link.paused ? 'fa-play' : 'fa-pause'}" inert></i>
                  <span>${foundry.utils.escapeHTML(game.i18n.localize(link.paused ? 'EASYFOLLOW.ResumeBtn' : 'EASYFOLLOW.PauseBtn'))}</span>
                </button>
                <button type="button" class="pp-ef-icon-btn pp-ef-danger" data-ef-action="unlink" data-link-id="${foundry.utils.escapeHTML(link.id)}">
                  <i class="fa-solid fa-link-slash" inert></i>
                </button>
              </div>
            </div>
            <div class="pp-ef-link-controls">
              <select data-ef-field="mode" data-link-id="${foundry.utils.escapeHTML(link.id)}">
                <option value="follow" ${link.mode === 'follow' ? 'selected' : ''}>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ModeFollow'))}</option>
                <option value="mount" ${link.mode === 'mount' ? 'selected' : ''}>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ModeMount'))}</option>
                <option value="fixed" ${link.mode === 'fixed' ? 'selected' : ''}>${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.ModeFixed'))}</option>
              </select>
              ${modeFieldsHtml}
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="pp-ef-group">
          <div class="pp-ef-group-head">
            <span class="pp-ef-token-chip">
              <img src="${foundry.utils.escapeHTML(getTokenImage(lDoc))}" alt="">
              <span>${foundry.utils.escapeHTML(lDoc.name)}</span>
              <span class="pp-ef-badge">${foundry.utils.escapeHTML(game.i18n.format('EASYFOLLOW.LeaderCount', { count: groupLinks.length }))}</span>
            </span>
            <button type="button" class="pp-ef-icon-btn" data-ef-action="focusToken" data-token-id="${foundry.utils.escapeHTML(lDoc.id)}" title="${foundry.utils.escapeHTML(game.i18n.localize('EASYFOLLOW.FocusTokenTip'))}">
              <i class="fa-solid fa-location-crosshairs" inert></i>
            </button>
          </div>
          ${rowsHtml}
        </div>
      `;
    }).join('');

    return `${toolbarHtml}${groupsHtml}`;
  }

  _replaceHTML(result, content, _options) {
    content.innerHTML = result;
  }

  async _onRender(_context, _options) {
    activeFollowApp = this;
    refreshLinkLinesOverlay();
    const root = this.element;
    const scene = canvas?.scene;
    if (!root || !scene) return;

    // Tab switching (GM)
    root.querySelectorAll('[data-ef-tab]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        this._userSwitchedTab = true;
        this.activeTab = btn.dataset.efTab;
        this.render();
      });
    });

    // Mode buttons
    root.querySelectorAll('[data-ef-mode]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        this.selectedMode = btn.dataset.efMode;
        this.render();
      });
    });

    // Source / Target dropdowns
    root.querySelector('[data-ef-source-select]')?.addEventListener('change', ev => {
      this.selectedSourceId = ev.currentTarget.value;
      this.render();
    });
    root.querySelector('[data-ef-target-select]')?.addEventListener('change', ev => {
      this.selectedTargetId = ev.currentTarget.value;
    });

    // Link via dropdown
    root.querySelector('[data-ef-action="linkSelected"]')?.addEventListener('click', async ev => {
      ev.preventDefault();
      const sourceIds = this.#getActiveSourceIds(scene);
      const targetId = root.querySelector('[data-ef-target-select]')?.value || this.selectedTargetId;
      if (sourceIds.length === 0 || !targetId) return;
      await this.#performLink(scene, sourceIds, targetId, this.selectedMode);
    });

    // Link via canvas click picker
    root.querySelector('[data-ef-action="pickOnCanvas"]')?.addEventListener('click', ev => {
      ev.preventDefault();
      const sourceIds = this.#getActiveSourceIds(scene);
      if (sourceIds.length === 0) return;
      startCanvasTargetPicker({
        sourceIds,
        mode: this.selectedMode,
        onPicked: async (targetDoc, mode) => {
          await this.#performLink(scene, sourceIds, targetDoc.id, mode);
        }
      });
    });

    root.querySelector('[data-ef-action="cancelPicker"]')?.addEventListener('click', ev => {
      ev.preventDefault();
      cancelCanvasTargetPicker();
    });

    // Unlink single
    root.querySelectorAll('[data-ef-action="unlink"]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        const linkId = btn.dataset.linkId;
        await requestOperation('easyFollow:removeLink', { sceneId: scene.id, linkId });
      });
    });

    // Pause / Resume single
    root.querySelectorAll('[data-ef-action="togglePause"]').forEach(btn => {
      btn.addEventListener('click', async ev => {
        ev.preventDefault();
        const linkId = btn.dataset.linkId;
        const link = getSceneLinks(scene).find(l => l.id === linkId);
        if (!link) return;
        await requestOperation('easyFollow:updateLink', {
          sceneId: scene.id,
          linkId,
          patch: { paused: !link.paused, pausedByCombat: false }
        });
      });
    });

    // Focus / pan to token
    root.querySelectorAll('[data-ef-action="focusToken"]').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.preventDefault();
        const tokenObj = canvas?.tokens?.get(btn.dataset.tokenId);
        if (!tokenObj) return;
        canvas.animatePan({ x: tokenObj.center.x, y: tokenObj.center.y, duration: 250 });
        canvas.ping?.(tokenObj.center);
      });
    });

    // GM bulk actions
    for (const action of ['pauseAll', 'resumeAll', 'unlinkAll']) {
      root.querySelector(`[data-ef-action="${action}"]`)?.addEventListener('click', async ev => {
        ev.preventDefault();
        await requestOperation('easyFollow:bulkAction', { sceneId: scene.id, action });
      });
    }

    // GM inline link field edits
    root.querySelectorAll('[data-ef-field]').forEach(el => {
      el.addEventListener('change', async () => {
        const linkId = el.dataset.linkId;
        const field = el.dataset.efField;
        let value;
        if (el.type === 'checkbox') value = Boolean(el.checked);
        else if (el.type === 'number') value = Number(el.value);
        else value = el.value;
        await requestOperation('easyFollow:updateLink', {
          sceneId: scene.id,
          linkId,
          patch: { [field]: value }
        });
      });
    });
  }

  async #performLink(scene, sourceIds, leaderId, mode) {
    // Immediate client-side pre-validation so players get instant feedback before GM socket relay
    const links = getSceneLinks(scene);
    const leaderDoc = scene.tokens?.get(leaderId);
    if (!leaderDoc) return;
    let anyValid = false;
    let hadCycle = false;
    let hadPermError = false;
    for (const fid of sourceIds) {
      const fDoc = scene.tokens?.get(fid);
      if (!fDoc || fid === leaderId) continue;
      if (!canUserLinkTokens(game.user, fDoc, leaderDoc, mode)) {
        hadPermError = true;
        continue;
      }
      if (wouldCreateCycle(links, fid, leaderId)) {
        hadCycle = true;
        continue;
      }
      anyValid = true;
    }
    if (!anyValid) {
      if (hadCycle) ui.notifications.warn(game.i18n.localize('EASYFOLLOW.CycleWarn'));
      else if (hadPermError) ui.notifications.warn(game.i18n.localize('EASYFOLLOW.PermissionWarn'));
      return;
    }

    const res = await requestOperation('easyFollow:createLinks', {
      sceneId: scene.id,
      followerIds: sourceIds,
      leaderId,
      mode
    });
    if (!res?.ok) {
      if (res?.reason === 'cycle') {
        ui.notifications.warn(game.i18n.localize('EASYFOLLOW.CycleWarn'));
      } else if (res?.reason === 'permission') {
        ui.notifications.warn(game.i18n.localize('EASYFOLLOW.PermissionWarn'));
      }
      return;
    }
    ui.notifications.info(game.i18n.format('EASYFOLLOW.LinkedNotification', { target: leaderDoc.name }));
  }

  async _onClose(_options) {
    cancelCanvasTargetPicker();
    if (activeFollowApp === this) activeFollowApp = null;
    refreshLinkLinesOverlay();
  }
}

function openEasyFollowApp(options = {}) {
  if (!canCurrentUserOpenFollowUI()) {
    ui.notifications.warn(game.i18n.localize('EASYFOLLOW.DisabledWarn'));
    return null;
  }
  if (activeFollowApp?.rendered) {
    if (options.initialTab) activeFollowApp.activeTab = options.initialTab;
    activeFollowApp.render({ force: true });
    activeFollowApp.bringToFront?.();
    return activeFollowApp;
  }
  const app = new EasyFollowApp(options);
  app.render({ force: true });
  return app;
}

/* -------------------------------------------- */
/*  API & Lifecycle Hooks                       */
/* -------------------------------------------- */

function registerApi() {
  const mod = game.modules?.get(MODULE_ID);
  if (!mod) return;
  mod.api ??= {};
  mod.api.easyFollow = {
    open: openEasyFollowApp,
    getLinks: getSceneLinks,
    link: (followerIds, leaderId, mode = 'follow', scene = canvas?.scene) => {
      if (!scene) return Promise.resolve({ ok: false });
      const ids = Array.isArray(followerIds) ? followerIds : [followerIds];
      return requestOperation('easyFollow:createLinks', {
        sceneId: scene.id,
        followerIds: ids,
        leaderId,
        mode
      });
    },
    unlink: (linkId, scene = canvas?.scene) => {
      if (!scene) return Promise.resolve({ ok: false });
      return requestOperation('easyFollow:removeLink', { sceneId: scene.id, linkId });
    }
  };
}

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, SETTING_ENABLE, {
    name: 'EASYFOLLOW.Enable',
    hint: 'EASYFOLLOW.EnableHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: () => {
      refreshSceneControls();
      refreshLinkLinesOverlay();
    }
  });

  game.settings.register(MODULE_ID, SETTING_ALLOW_PLAYERS, {
    name: 'EASYFOLLOW.AllowPlayers',
    hint: 'EASYFOLLOW.AllowPlayersHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshSceneControls
  });

  game.settings.register(MODULE_ID, SETTING_COMBAT_BEHAVIOR, {
    name: 'EASYFOLLOW.CombatBehavior',
    hint: 'EASYFOLLOW.CombatBehaviorHint',
    scope: 'world',
    config: false,
    type: String,
    default: 'unlink',
    choices: {
      unlink: 'EASYFOLLOW.CombatBehaviorUnlink',
      pause: 'EASYFOLLOW.CombatBehaviorPause',
      keep: 'EASYFOLLOW.CombatBehaviorKeep'
    }
  });

  game.settings.register(MODULE_ID, SETTING_KEEP_MOUNT_COMBAT, {
    name: 'EASYFOLLOW.KeepMountCombat',
    hint: 'EASYFOLLOW.KeepMountCombatHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, SETTING_DEFAULT_FOLLOW_DIST, {
    name: 'EASYFOLLOW.DefaultFollowDist',
    hint: 'EASYFOLLOW.DefaultFollowDistHint',
    scope: 'world',
    config: false,
    type: Number,
    range: { min: 1, max: 5, step: 1 },
    default: 1
  });

  game.settings.register(MODULE_ID, SETTING_DEFAULT_BREAK_DIST, {
    name: 'EASYFOLLOW.DefaultBreakDist',
    hint: 'EASYFOLLOW.DefaultBreakDistHint',
    scope: 'world',
    config: false,
    type: Number,
    range: { min: 1, max: 15, step: 1 },
    default: 3
  });

  game.settings.register(MODULE_ID, SETTING_SMALL_ON_TOP, {
    name: 'EASYFOLLOW.SmallOnTop',
    hint: 'EASYFOLLOW.SmallOnTopHint',
    scope: 'world',
    config: false,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, SETTING_SHOW_LINES, {
    name: 'EASYFOLLOW.ShowLines',
    hint: 'EASYFOLLOW.ShowLinesHint',
    scope: 'client',
    config: false,
    type: Boolean,
    default: true,
    onChange: refreshLinkLinesOverlay
  });

  registerApi();
});

Hooks.once('ready', () => {
  registerApi();

  // Share the module socket cleanly via action prefix 'easyFollow:'
  game.socket.on(SOCKET_NAME, async message => {
    try {
      if (!message || message.processorUserId !== game.user.id) return;
      if (typeof message.action !== 'string' || !message.action.startsWith('easyFollow:')) return;
      if (message.action === 'easyFollow:notify') {
        if (message.payload?.message) ui.notifications.info(message.payload.message);
        return;
      }
      await handleLocalOperation(message.action, message.payload);
    } catch (err) {
      console.error(`${MODULE_ID} | Easy-Token Follow socket error:`, err);
    }
  });
});

// Add Easy-Token Follow button to the left Token Controls bar (for both Players & GMs)
Hooks.on('getSceneControlButtons', controls => {
  if (!canCurrentUserOpenFollowUI()) return;
  const tokenTools = controls?.tokens?.tools;
  if (!tokenTools || typeof tokenTools !== 'object' || Array.isArray(tokenTools)) return;

  const orders = Object.values(tokenTools)
    .map(tool => Number(tool?.order))
    .filter(Number.isFinite);
  const nextOrder = orders.length > 0 ? Math.max(...orders) + 1 : 5;

  tokenTools[TOOL_NAME] = {
    name: TOOL_NAME,
    order: nextOrder,
    title: 'EASYFOLLOW.ButtonTitle',
    icon: 'fa-solid fa-link',
    visible: true,
    button: true,
    onChange: () => {
      openEasyFollowApp();
    }
  };
});

// Record pre-update authoritative _source positions so we always have accurate origin coords
Hooks.on('preUpdateToken', (tokenDoc, changes, options) => {
  if (!isEasyFollowEnabled()) return;
  const spatialChange = ['x', 'y', 'elevation', 'level', 'rotation', 'width', 'height'].some(k => k in changes);
  if (!spatialChange) return;
  const sp = getDocSpatial(tokenDoc);
  options._ppEasyFollowPrior ??= {};
  options._ppEasyFollowPrior[tokenDoc.id] = {
    x: sp.x,
    y: sp.y,
    elevation: sp.elevation,
    level: sp.level,
    rotation: sp.rotation
  };
});

Hooks.on('updateToken', (tokenDoc, changes, options, userId) => {
  queueMovedToken(tokenDoc, changes, options, userId);
  snapshotTokenState(tokenDoc);
  if (['x', 'y', 'elevation', 'level', 'width', 'height'].some(k => k in changes)) {
    scheduleLinkLinesRefresh();
  }
});

// Keep dashed connection lines glued at 60fps during token slide animations
Hooks.on('refreshToken', tokenObj => {
  if (!tokenObj?.id || !linkedTokenIdsCache.has(tokenObj.id)) return;
  if (!shouldShowLinkLines()) return;
  scheduleLinkLinesRefresh();
});

Hooks.on('canvasPan', () => {
  if (linkLinesGraphics?.visible) scheduleLinkLinesRefresh();
});

// Prune links automatically when a linked token is deleted
Hooks.on('deleteToken', async tokenDoc => {
  lastKnownTokenState.delete(tokenDoc?.id);
  const scene = tokenDoc?.parent;
  if (!scene) return;
  if (isPrimaryAuthorityClient()) {
    const raw = scene.getFlag(MODULE_ID, FLAG_LINKS);
    if (Array.isArray(raw) && raw.length > 0) {
      const remaining = getSceneLinks(scene).filter(l => l.followerId !== tokenDoc.id && l.leaderId !== tokenDoc.id);
      if (remaining.length !== raw.length) {
        await saveSceneLinks(scene, remaining);
      }
    }
  }
  rebuildLinkedTokenIdsCache(scene);
  refreshLinkLinesOverlay();
  if (activeFollowApp?.rendered) activeFollowApp.render();
});

Hooks.on('createToken', tokenDoc => {
  snapshotTokenState(tokenDoc);
  if (activeFollowApp?.rendered) activeFollowApp.render();
});

Hooks.on('updateScene', (scene, changes) => {
  if (scene.id !== canvas?.scene?.id) return;
  const modFlags = changes?.flags?.[MODULE_ID];
  if (modFlags && ((FLAG_LINKS in modFlags) || (`-=${FLAG_LINKS}` in modFlags))) {
    rebuildLinkedTokenIdsCache(scene);
    refreshLinkLinesOverlay();
    if (activeFollowApp?.rendered) activeFollowApp.render();
  }
});

Hooks.on('controlToken', () => {
  if (activeFollowApp?.rendered) {
    const controlled = (canvas?.tokens?.controlled ?? [])
      .map(t => t.document)
      .filter(d => d && (game.user.isGM || d.isOwner));
    if (controlled.length === 1) {
      activeFollowApp.selectedSourceId = controlled[0].id;
    }
    activeFollowApp.render();
  }
  refreshLinkLinesOverlay();
});

Hooks.on('hoverToken', () => {
  refreshLinkLinesOverlay();
});

Hooks.on('canvasReady', () => {
  cancelCanvasTargetPicker();
  rebuildTokenStateCache(canvas?.scene);
  refreshLinkLinesOverlay();
  if (activeFollowApp?.rendered) activeFollowApp.render();
});

Hooks.on('canvasTearDown', () => {
  cancelCanvasTargetPicker();
  lastKnownTokenState.clear();
  linkedTokenIdsCache.clear();
  destroyLinkLinesOverlay();
});

// Combat hooks: automatically unlink (or pause) linked tokens when combat starts
Hooks.on('combatStart', combat => {
  handleCombatLinks(combat);
});

Hooks.on('createCombatant', combatant => {
  const combat = combatant?.combat;
  if (combat?.started && combatant?.tokenId) {
    handleCombatLinks(combat, combatant.tokenId);
  }
});

Hooks.on('deleteCombat', combat => {
  handleCombatEnded(combat);
});
