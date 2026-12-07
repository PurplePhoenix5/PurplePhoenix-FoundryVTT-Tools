// Pure geometry, shape generation, wall editing, and wall review diagnostics for Easy Wall.
// Zero Foundry runtime side-effects so every algorithm is deterministically unit-testable.

export function roundPt(x, y) {
  return [Math.round(x), Math.round(y)];
}

export function normalizeSegmentKey(c) {
  if (!Array.isArray(c) || c.length !== 4) return null;
  const x0 = Math.round(Number(c[0]));
  const y0 = Math.round(Number(c[1]));
  const x1 = Math.round(Number(c[2]));
  const y1 = Math.round(Number(c[3]));
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  if (x0 < x1 || (x0 === x1 && y0 <= y1)) {
    return `${x0},${y0},${x1},${y1}`;
  }
  return `${x1},${y1},${x0},${y0}`;
}

export function buildSceneBorderSegments(sceneRect) {
  if (!sceneRect) return [];
  const left = Math.round(sceneRect.left ?? sceneRect.x ?? 0);
  const top = Math.round(sceneRect.top ?? sceneRect.y ?? 0);
  const right = Math.round(sceneRect.right ?? (left + (sceneRect.width ?? 0)));
  const bottom = Math.round(sceneRect.bottom ?? (top + (sceneRect.height ?? 0)));
  if (!(right > left && bottom > top)) return [];
  return [
    [left, top, right, top],
    [right, top, right, bottom],
    [right, bottom, left, bottom],
    [left, bottom, left, top]
  ];
}

function pointsToSegments(pts, closed = false) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = roundPt(pts[i].x, pts[i].y);
    const [x1, y1] = roundPt(pts[i + 1].x, pts[i + 1].y);
    if (x0 !== x1 || y0 !== y1) segs.push([x0, y0, x1, y1]);
  }
  if (closed && pts.length >= 3) {
    const [x0, y0] = roundPt(pts[pts.length - 1].x, pts[pts.length - 1].y);
    const [x1, y1] = roundPt(pts[0].x, pts[0].y);
    if (x0 !== x1 || y0 !== y1) segs.push([x0, y0, x1, y1]);
  }
  return segs;
}

/* -------------------------------------------- */
/*  Shape Generators                            */
/* -------------------------------------------- */

export function generateRectangleSegments(origin, dest, { lockSquare = false, fromCenter = false } = {}) {
  let dx = dest.x - origin.x;
  let dy = dest.y - origin.y;
  if (lockSquare) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }

  let x0, y0, x1, y1;
  if (fromCenter) {
    x0 = origin.x - dx;
    y0 = origin.y - dy;
    x1 = origin.x + dx;
    y1 = origin.y + dy;
  } else {
    x0 = origin.x;
    y0 = origin.y;
    x1 = origin.x + dx;
    y1 = origin.y + dy;
  }

  const left = Math.round(Math.min(x0, x1));
  const right = Math.round(Math.max(x0, x1));
  const top = Math.round(Math.min(y0, y1));
  const bottom = Math.round(Math.max(y0, y1));
  if (right - left < 2 || bottom - top < 2) return [];

  return [
    [left, top, right, top],
    [right, top, right, bottom],
    [right, bottom, left, bottom],
    [left, bottom, left, top]
  ];
}

export function generateEllipseSegments(origin, dest, { segments = 16, lockCircle = false, fromCenter = false } = {}) {
  const n = Math.max(4, Math.min(64, Math.round(segments)));
  let dx = dest.x - origin.x;
  let dy = dest.y - origin.y;
  if (lockCircle) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }

  let cx, cy, rx, ry;
  if (fromCenter) {
    cx = origin.x;
    cy = origin.y;
    rx = Math.abs(dx);
    ry = Math.abs(dy);
  } else {
    cx = origin.x + (dx / 2);
    cy = origin.y + (dy / 2);
    rx = Math.abs(dx / 2);
    ry = Math.abs(dy / 2);
  }

  if (rx < 2 || ry < 2) return [];

  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + (rx * Math.cos(a)), y: cy + (ry * Math.sin(a)) });
  }
  return pointsToSegments(pts, true);
}

/**
 * Circular arc passing from `a` through `handle` to `b`.
 * Falls back smoothly to a straight segment if nearly collinear.
 */
export function generateArcSegments(a, b, handle, { segments = 12 } = {}) {
  const n = Math.max(2, Math.min(48, Math.round(segments)));
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 2) return [];

  // Circumcircle through 3 points (a, handle, b)
  const ax = a.x, ay = a.y;
  const bx = handle.x, by = handle.y;
  const cx = b.x, cy = b.y;
  const d = 2 * ((ax * (by - cy)) + (bx * (cy - ay)) + (cx * (ay - by)));

  if (Math.abs(d) < 1e-2) {
    return pointsToSegments([a, b], false);
  }

  const a2 = (ax * ax) + (ay * ay);
  const b2 = (bx * bx) + (by * by);
  const c2 = (cx * cx) + (cy * cy);
  const ux = ((a2 * (by - cy)) + (b2 * (cy - ay)) + (c2 * (ay - by))) / d;
  const uy = ((a2 * (cx - bx)) + (b2 * (ax - cx)) + (c2 * (bx - ax))) / d;
  const r = Math.hypot(ax - ux, ay - uy);

  // Guard against giant flat arcs with near-infinite radius
  if (!Number.isFinite(r) || r > chord * 50) {
    return pointsToSegments([a, b], false);
  }

  const angA = Math.atan2(ay - uy, ax - ux);
  const angH = Math.atan2(by - uy, bx - ux);
  const angB = Math.atan2(cy - uy, cx - ux);

  // Determine sweep direction (CCW vs CW) that passes through `angH`
  const norm = ang => ((ang % (Math.PI * 2)) + (Math.PI * 2)) % (Math.PI * 2);
  const ccwAB = norm(angB - angA);
  const ccwAH = norm(angH - angA);
  const sweep = ccwAH <= ccwAB ? ccwAB : -(Math.PI * 2 - ccwAB);

  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const ang = angA + (sweep * t);
    pts.push({ x: ux + (r * Math.cos(ang)), y: uy + (r * Math.sin(ang)) });
  }
  // Ensure exact anchor endpoints
  pts[0] = { x: a.x, y: a.y };
  pts[pts.length - 1] = { x: b.x, y: b.y };
  return pointsToSegments(pts, false);
}

export function generateQuadBezierSegments(p0, p1, ctrl, { segments = 12 } = {}) {
  const n = Math.max(2, Math.min(48, Math.round(segments)));
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 2) return [];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push({
      x: (u * u * p0.x) + (2 * u * t * ctrl.x) + (t * t * p1.x),
      y: (u * u * p0.y) + (2 * u * t * ctrl.y) + (t * t * p1.y)
    });
  }
  return pointsToSegments(pts, false);
}

export function generateCubicBezierSegments(p0, p1, c1, c2, { segments = 16 } = {}) {
  const n = Math.max(2, Math.min(48, Math.round(segments)));
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 2) return [];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push({
      x: (u * u * u * p0.x) + (3 * u * u * t * c1.x) + (3 * u * t * t * c2.x) + (t * t * t * p1.x),
      y: (u * u * u * p0.y) + (3 * u * u * t * c1.y) + (3 * u * t * t * c2.y) + (t * t * t * p1.y)
    });
  }
  return pointsToSegments(pts, false);
}

export function generatePolygonSegments(center, edgePt, { sides = 6, snapAngle15 = false } = {}) {
  const n = Math.max(3, Math.min(32, Math.round(sides)));
  const r = Math.hypot(edgePt.x - center.x, edgePt.y - center.y);
  if (r < 2) return [];
  let startAngle = Math.atan2(edgePt.y - center.y, edgePt.x - center.x);
  if (snapAngle15) {
    const step = (15 * Math.PI) / 180;
    startAngle = Math.round(startAngle / step) * step;
  }
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = startAngle + ((i / n) * Math.PI * 2);
    pts.push({ x: center.x + (r * Math.cos(a)), y: center.y + (r * Math.sin(a)) });
  }
  return pointsToSegments(pts, true);
}

/**
 * Centripetal Catmull-Rom spline passing smoothly through every control point.
 */
export function generateSplineSegments(points, { segmentsPerSpan = 8, closed = false } = {}) {
  if (!Array.isArray(points) || points.length < 2) return [];
  if (points.length === 2) return pointsToSegments(points, false);
  const steps = Math.max(2, Math.min(24, Math.round(segmentsPerSpan)));

  const out = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const p0 = closed
      ? points[(i - 1 + points.length) % points.length]
      : points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    const p3 = closed
      ? points[(i + 2) % points.length]
      : points[Math.min(points.length - 1, i + 2)];

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const x = 0.5 * (
        (2 * p1.x) +
        ((-p0.x + p2.x) * t) +
        (((2 * p0.x) - (5 * p1.x) + (4 * p2.x) - p3.x) * t2) +
        ((-p0.x + (3 * p1.x) - (3 * p2.x) + p3.x) * t3)
      );
      const y = 0.5 * (
        (2 * p1.y) +
        ((-p0.y + p2.y) * t) +
        (((2 * p0.y) - (5 * p1.y) + (4 * p2.y) - p3.y) * t2) +
        ((-p0.y + (3 * p1.y) - (3 * p2.y) + p3.y) * t3)
      );
      out.push({ x, y });
    }
  }
  if (!closed) {
    out.push({ x: points[points.length - 1].x, y: points[points.length - 1].y });
  }
  return pointsToSegments(out, closed);
}

/**
 * Douglas-Peucker polyline simplification for Freehand wall drawing.
 */
function pointToLineDist(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = (dx * dx) + (dy * dy);
  if (lenSq < 1e-6) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = Math.max(0, Math.min(1, (((pt.x - a.x) * dx) + ((pt.y - a.y) * dy)) / lenSq));
  const px = a.x + (t * dx);
  const py = a.y + (t * dy);
  return Math.hypot(pt.x - px, pt.y - py);
}

function douglasPeucker(pts, tol) {
  if (pts.length <= 2) return pts;
  let maxDist = -1;
  let maxIdx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToLineDist(pts[i], a, b);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > tol) {
    const left = douglasPeucker(pts.slice(0, maxIdx + 1), tol);
    const right = douglasPeucker(pts.slice(maxIdx), tol);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

export function simplifyFreehandSegments(points, { tolerance = 14 } = {}) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const tol = Math.max(2, Math.min(80, Number(tolerance) || 14));
  const simplified = douglasPeucker(points, tol);
  return pointsToSegments(simplified, false);
}

/**
 * Convert a Foundry DrawingDocument (rectangle, ellipse, polygon, freehand) into wall segments.
 */
export function convertDrawingToWallSegments(drawingDoc, { curveSegments = 16, freehandTolerance = 10 } = {}) {
  if (!drawingDoc?.shape) return [];
  const { x = 0, y = 0, rotation = 0, shape } = drawingDoc;
  const w = Number(shape.width) || 0;
  const h = Number(shape.height) || 0;
  const type = shape.type;
  const cx = x + (w / 2);
  const cy = y + (h / 2);
  const rad = ((Number(rotation) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const rotatePt = pt => {
    if (Math.abs(rad) < 1e-6) return pt;
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    return {
      x: cx + (dx * cos) - (dy * sin),
      y: cy + (dx * sin) + (dy * cos)
    };
  };

  let rawSegs = [];
  if (type === 'r') {
    rawSegs = generateRectangleSegments({ x, y }, { x: x + w, y: y + h });
  } else if (type === 'e') {
    rawSegs = generateEllipseSegments({ x, y }, { x: x + w, y: y + h }, { segments: curveSegments });
  } else if ((type === 'p' || type === 'f') && Array.isArray(shape.points) && shape.points.length >= 4) {
    const pts = [];
    for (let i = 0; i < shape.points.length - 1; i += 2) {
      pts.push({ x: x + shape.points[i], y: y + shape.points[i + 1] });
    }
    if (type === 'f') {
      const closed = pts.length > 3 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 12;
      const simplified = douglasPeucker(pts, freehandTolerance);
      rawSegs = pointsToSegments(simplified, closed);
    } else {
      const closed = pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 2;
      rawSegs = pointsToSegments(closed ? pts.slice(0, -1) : pts, closed);
    }
  } else {
    return [];
  }

  return rawSegs.map(([x0, y0, x1, y1]) => {
    const p0 = rotatePt({ x: x0, y: y0 });
    const p1 = rotatePt({ x: x1, y: y1 });
    return [Math.round(p0.x), Math.round(p0.y), Math.round(p1.x), Math.round(p1.y)];
  }).filter(([x0, y0, x1, y1]) => x0 !== x1 || y0 !== y1);
}

/* -------------------------------------------- */
/*  Editing & Audit Geometry                    */
/* -------------------------------------------- */

export function projectPointOntoSegment(pt, c) {
  const [x0, y0, x1, y1] = c;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = (dx * dx) + (dy * dy);
  if (lenSq < 1e-6) {
    return { x: x0, y: y0, t: 0, dist: Math.hypot(pt.x - x0, pt.y - y0), len: 0 };
  }
  const t = Math.max(0, Math.min(1, (((pt.x - x0) * dx) + ((pt.y - y0) * dy)) / lenSq));
  const px = x0 + (t * dx);
  const py = y0 + (t * dy);
  return {
    x: px,
    y: py,
    t,
    dist: Math.hypot(pt.x - px, pt.y - py),
    len: Math.sqrt(lenSq)
  };
}

export function doesSegmentIntersectCircle(c, center, radius) {
  const proj = projectPointOntoSegment(center, c);
  return proj.dist <= radius;
}

/**
 * Split a wall segment `c` at `splitPt` (projected onto `c`).
 * Returns `[segA, segB]` or `null` if the split point is too close to an endpoint.
 */
export function computeSplitWall(c, splitPt, minEndpointMargin = 4) {
  const proj = projectPointOntoSegment(splitPt, c);
  if (proj.len < minEndpointMargin * 2) return null;
  const sx = Math.round(proj.x);
  const sy = Math.round(proj.y);
  const d0 = Math.hypot(sx - c[0], sy - c[1]);
  const d1 = Math.hypot(sx - c[2], sy - c[3]);
  if (d0 < minEndpointMargin || d1 < minEndpointMargin) return null;
  return [
    [c[0], c[1], sx, sy],
    [sx, sy, c[2], c[3]]
  ];
}

/**
 * Carve an opening (door/window) of width `widthPx` centered at the projection of `hitPt` onto wall `c`.
 * Clamps cleanly within the wall if the wall is shorter or the cursor is near an end.
 */
export function computeDoorCarve(c, hitPt, widthPx) {
  const proj = projectPointOntoSegment(hitPt, c);
  if (proj.len < 6) return null;

  const half = Math.min(widthPx / 2, proj.len / 2);
  let startDist = (proj.t * proj.len) - half;
  let endDist = (proj.t * proj.len) + half;

  if (startDist < 0) {
    endDist = Math.min(proj.len, endDist - startDist);
    startDist = 0;
  }
  if (endDist > proj.len) {
    startDist = Math.max(0, startDist - (endDist - proj.len));
    endDist = proj.len;
  }

  const ux = (c[2] - c[0]) / proj.len;
  const uy = (c[3] - c[1]) / proj.len;
  const snapEndTol = 3;

  const pStart = startDist <= snapEndTol
    ? [c[0], c[1]]
    : [Math.round(c[0] + (ux * startDist)), Math.round(c[1] + (uy * startDist))];
  const pEnd = (proj.len - endDist) <= snapEndTol
    ? [c[2], c[3]]
    : [Math.round(c[0] + (ux * endDist)), Math.round(c[1] + (uy * endDist))];

  if (pStart[0] === pEnd[0] && pStart[1] === pEnd[1]) return null;

  const leftSeg = (pStart[0] !== c[0] || pStart[1] !== c[1]) ? [c[0], c[1], pStart[0], pStart[1]] : null;
  const openingSeg = [pStart[0], pStart[1], pEnd[0], pEnd[1]];
  const rightSeg = (pEnd[0] !== c[2] || pEnd[1] !== c[3]) ? [pEnd[0], pEnd[1], c[2], c[3]] : null;

  return { leftSeg, openingSeg, rightSeg };
}

function wallPropertySignature(w) {
  const thr = w.threshold ?? {};
  return JSON.stringify([
    w.move, w.sight, w.light, w.sound, w.dir, w.door, w.ds,
    thr.light ?? null, thr.sight ?? null, thr.sound ?? null, Boolean(thr.attenuation)
  ]);
}

function areSegmentsCollinear(cA, cB, angleTolDeg = 2.0) {
  const ax = cA[2] - cA[0], ay = cA[3] - cA[1];
  const bx = cB[2] - cB[0], by = cB[3] - cB[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-3 || lb < 1e-3) return false;
  const cross = Math.abs(((ax * by) - (ay * bx)) / (la * lb));
  return cross <= Math.sin((angleTolDeg * Math.PI) / 180);
}

/**
 * Merge connected, collinear wall chains with identical properties.
 * Input: `walls` = array of `{ id, c, move, sight, light, sound, dir, door, ds, threshold }`.
 * Returns `{ updates: [{ _id, c }], deleteIds: string[], mergedRuns: number, ignoredCount: number }`.
 */
export function computeCollinearMerges(walls, { angleTolDeg = 2.0, endpointTolPx = 2.0 } = {}) {
  if (!Array.isArray(walls) || walls.length < 2) {
    return { updates: [], deleteIds: [], mergedRuns: 0, ignoredCount: walls?.length ?? 0 };
  }

  const visited = new Set();
  const updates = [];
  const deleteIds = [];
  let mergedRuns = 0;
  let mergedWallCount = 0;

  const closePt = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) <= endpointTolPx;

  for (let i = 0; i < walls.length; i++) {
    const seed = walls[i];
    if (visited.has(seed.id)) continue;
    const seedSig = wallPropertySignature(seed);
    const run = [seed];
    visited.add(seed.id);

    // Grow chain iteratively while collinear & connected with matching properties
    let grew = true;
    while (grew) {
      grew = false;
      for (const cand of walls) {
        if (visited.has(cand.id)) continue;
        if (wallPropertySignature(cand) !== seedSig) continue;
        if (!areSegmentsCollinear(seed.c, cand.c, angleTolDeg)) continue;

        const touchesRun = run.some(r =>
          closePt(r.c[0], r.c[1], cand.c[0], cand.c[1]) ||
          closePt(r.c[0], r.c[1], cand.c[2], cand.c[3]) ||
          closePt(r.c[2], r.c[3], cand.c[0], cand.c[1]) ||
          closePt(r.c[2], r.c[3], cand.c[2], cand.c[3])
        );
        if (touchesRun) {
          run.push(cand);
          visited.add(cand.id);
          grew = true;
        }
      }
    }

    if (run.length < 2) continue;

    // Project all endpoints onto seed's unit axis to find the two extreme endpoints
    const vx = seed.c[2] - seed.c[0];
    const vy = seed.c[3] - seed.c[1];
    const vLen = Math.hypot(vx, vy) || 1;
    const ux = vx / vLen;
    const uy = vy / vLen;

    let minT = Infinity, maxT = -Infinity;
    let minPt = null, maxPt = null;
    for (const w of run) {
      for (const pt of [[w.c[0], w.c[1]], [w.c[2], w.c[3]]]) {
        const t = ((pt[0] - seed.c[0]) * ux) + ((pt[1] - seed.c[1]) * uy);
        if (t < minT) { minT = t; minPt = pt; }
        if (t > maxT) { maxT = t; maxPt = pt; }
      }
    }

    if (minPt && maxPt && (minPt[0] !== maxPt[0] || minPt[1] !== maxPt[1])) {
      // Preserve seed orientation (for one-way walls!)
      updates.push({ _id: seed.id, c: [minPt[0], minPt[1], maxPt[0], maxPt[1]] });
      for (let k = 1; k < run.length; k++) deleteIds.push(run[k].id);
      mergedRuns++;
      mergedWallCount += run.length;
    }
  }

  return {
    updates,
    deleteIds,
    mergedRuns,
    ignoredCount: walls.length - mergedWallCount
  };
}

/**
 * Detect loose wall endpoints that nearly meet another endpoint (or T-junction on another wall).
 * Returns array of gap descriptors:
 * `{ id, kind: 'endpoint' | 'tjunction', fromWallId, fromEndIdx: 0|1, toWallId, toEndIdx?: 0|1, fromPt, toPt, dist }`
 */
export function findWallGaps(walls, { tolerancePx = 20, splitTJunctions = true } = {}) {
  if (!Array.isArray(walls) || walls.length < 2) return [];
  const tol = Math.max(2, Number(tolerancePx) || 20);

  // Count how many endpoints share each coordinate (within 1px) to identify loose (degree-1) ends
  const endpoints = [];
  for (const w of walls) {
    if (!Array.isArray(w.c) || w.c.length !== 4) continue;
    endpoints.push({ wall: w, endIdx: 0, x: w.c[0], y: w.c[1] });
    endpoints.push({ wall: w, endIdx: 1, x: w.c[2], y: w.c[3] });
  }

  const degree = new Map();
  for (let i = 0; i < endpoints.length; i++) {
    let count = 0;
    const ei = endpoints[i];
    for (let j = 0; j < endpoints.length; j++) {
      if (i === j) continue;
      const ej = endpoints[j];
      if (ej.wall.id === ei.wall.id) continue;
      if (Math.hypot(ei.x - ej.x, ei.y - ej.y) <= 1.5) count++;
    }
    degree.set(`${ei.wall.id}:${ei.endIdx}`, count);
  }

  const loose = endpoints.filter(e => (degree.get(`${e.wall.id}:${e.endIdx}`) || 0) === 0);
  const gaps = [];
  const seenPairs = new Set();

  for (const a of loose) {
    let best = null;

    // 1. Check nearby endpoints on other walls
    for (const b of endpoints) {
      if (b.wall.id === a.wall.id) continue;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 1.5 && dist <= tol && (!best || dist < best.dist)) {
        best = {
          kind: 'endpoint',
          fromWallId: a.wall.id,
          fromEndIdx: a.endIdx,
          toWallId: b.wall.id,
          toEndIdx: b.endIdx,
          fromPt: { x: a.x, y: a.y },
          toPt: { x: b.x, y: b.y },
          dist
        };
      }
    }

    // 2. Check T-junctions onto the interior of other walls
    if (splitTJunctions) {
      for (const w of walls) {
        if (w.id === a.wall.id) continue;
        const proj = projectPointOntoSegment({ x: a.x, y: a.y }, w.c);
        if (proj.dist > 1.5 && proj.dist <= tol && proj.t > 0.02 && proj.t < 0.98) {
          if (!best || proj.dist < best.dist) {
            best = {
              kind: 'tjunction',
              fromWallId: a.wall.id,
              fromEndIdx: a.endIdx,
              toWallId: w.id,
              fromPt: { x: a.x, y: a.y },
              toPt: { x: Math.round(proj.x), y: Math.round(proj.y) },
              dist: proj.dist
            };
          }
        }
      }
    }

    if (!best) continue;
    const pairKey = best.kind === 'endpoint'
      ? [`${best.fromWallId}:${best.fromEndIdx}`, `${best.toWallId}:${best.toEndIdx}`].sort().join('|')
      : `T:${best.fromWallId}:${best.fromEndIdx}:${best.toWallId}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    gaps.push({ id: pairKey, ...best });
  }

  return gaps.sort((a, b) => a.dist - b.dist);
}

/**
 * Run all 6 Wall Review diagnostics over the walls of a scene/level:
 * 1. collapsed (zero-length)
 * 2. duplicate (identical endpoints)
 * 3. inert (empty — all senses & movement are NONE)
 * 4. outside (both endpoints outside sceneRect)
 * 5. gap (loose endpoints near another endpoint/wall within tolerance)
 * 6. orphan (loose ends connected to nothing)
 */
export function auditWalls(walls, sceneRect, { gapTolerancePx = 20 } = {}) {
  const list = Array.isArray(walls) ? walls : [];
  const collapsed = [];
  const duplicate = [];
  const inert = [];
  const outside = [];
  const seenKeys = new Map();

  const left = sceneRect ? (sceneRect.left ?? sceneRect.x ?? 0) : -Infinity;
  const top = sceneRect ? (sceneRect.top ?? sceneRect.y ?? 0) : -Infinity;
  const right = sceneRect ? (sceneRect.right ?? (left + (sceneRect.width ?? 0))) : Infinity;
  const bottom = sceneRect ? (sceneRect.bottom ?? (top + (sceneRect.height ?? 0))) : Infinity;
  const inRect = (x, y) => x >= left - 2 && x <= right + 2 && y >= top - 2 && y <= bottom + 2;

  for (const w of list) {
    if (!Array.isArray(w.c) || w.c.length !== 4) continue;
    const [x0, y0, x1, y1] = w.c;
    const len = Math.hypot(x1 - x0, y1 - y0);

    if (len < 1.5) {
      collapsed.push({ wallId: w.id, x: x0, y: y0 });
      continue;
    }

    const key = normalizeSegmentKey(w.c);
    if (key) {
      if (seenKeys.has(key)) {
        duplicate.push({ wallId: w.id, otherId: seenKeys.get(key), x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      } else {
        seenKeys.set(key, w.id);
      }
    }

    if ((w.move || 0) === 0 && (w.sight || 0) === 0 && (w.light || 0) === 0 && (w.sound || 0) === 0) {
      inert.push({ wallId: w.id, x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
    }

    if (sceneRect && !inRect(x0, y0) && !inRect(x1, y1)) {
      outside.push({ wallId: w.id, x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
    }
  }

  const gap = findWallGaps(list, { tolerancePx: gapTolerancePx, splitTJunctions: true });

  // Loose ends (orphan endpoints with degree 0 that are NOT already collapsed)
  const orphan = [];
  const validWalls = list.filter(w => Array.isArray(w.c) && Math.hypot(w.c[2] - w.c[0], w.c[3] - w.c[1]) >= 1.5);
  for (const w of validWalls) {
    for (const [endIdx, pt] of [[0, { x: w.c[0], y: w.c[1] }], [1, { x: w.c[2], y: w.c[3] }]]) {
      let connected = false;
      for (const other of validWalls) {
        if (other.id === w.id) continue;
        if (
          Math.hypot(pt.x - other.c[0], pt.y - other.c[1]) <= 1.5 ||
          Math.hypot(pt.x - other.c[2], pt.y - other.c[3]) <= 1.5 ||
          projectPointOntoSegment(pt, other.c).dist <= 1.5
        ) {
          connected = true;
          break;
        }
      }
      if (!connected) {
        orphan.push({ wallId: w.id, endIdx, x: pt.x, y: pt.y });
      }
    }
  }

  return { collapsed, duplicate, inert, outside, gap, orphan };
}
