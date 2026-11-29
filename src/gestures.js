import { POSE_GAP_MS } from './tracking.js';

export const ENDPOINT_WINDOW_MS = 1200;

export const Gesture = Object.freeze({
  IDLE: 'IDLE', FIRST_PINCH: 'FIRST_PINCH', TWO_HAND_PREVIEW: 'TWO_HAND_PREVIEW',
  COMMIT_PENDING: 'COMMIT_PENDING', TRACKING_GAP: 'TRACKING_GAP', GRAB_NODE: 'GRAB_NODE', GRAB_BODY: 'GRAB_BODY',
  STRUM: 'STRUM', DELETE_CONFIRM: 'DELETE_CONFIRM'
});

export function advanceHandPreview(preview, actors, now, blocked) {
  if (blocked) return preview ? { settled: preview.ids, reason: blocked } : {};
  if (!preview) {
    const [a, b] = actors.filter(actor => actor.pinch && actor.st.phase === Gesture.FIRST_PINCH &&
      now - actor.st.pinchAt <= ENDPOINT_WINDOW_MS);
    if (!b) return {};
    return { preview: { phase: Gesture.TWO_HAND_PREVIEW, ids: [a.id, b.id], since: now,
      armed: false, last: { A: a.pt, B: b.pt } } };
  }
  const [a, b] = preview.ids.map(id => actors.find(actor => actor.id === id));
  const gap = preview.gapSince ?? now;
  if (now - gap >= POSE_GAP_MS) return { settled: preview.ids, reason: 'Lost an endpoint' };
  if (!a || !b) return { preview: { ...preview, phase: Gesture.TRACKING_GAP, gapSince: gap } };
  if (preview.gapSince !== undefined) {
    if (!a.pinch || !b.pinch || a.opening || b.opening) {
      return { settled: preview.ids, reason: 'Pinch opened during tracking loss' };
    }
    return { preview: { ...preview, phase: Gesture.TWO_HAND_PREVIEW,
      since: preview.since + now - gap, gapSince: undefined } };
  }
  if (!a.pinch || !b.pinch) return { settled: preview.ids,
    commit: preview.armed ? preview.last : undefined, reason: preview.armed ? undefined : 'Released before both endpoints settled' };
  if (a.opening || b.opening) return { preview: { ...preview, phase: Gesture.COMMIT_PENDING } };
  return { preview: { ...preview, phase: Gesture.TWO_HAND_PREVIEW, armed: now - preview.since >= 90, last: { A: a.pt, B: b.pt } } };
}

function relativeToString(point, a, b) {
  const x = b.x - a.x, y = b.y - a.y;
  const length = Math.hypot(x, y) || 1;
  return { d: (x * (point.y - a.y) - y * (point.x - a.x)) / length, length, x, y };
}

export function pluckCrossing(from, to, a, b, previous = { a, b }, minNormalTravel = 1) {
  const start = relativeToString(from, previous.a, previous.b);
  const end = relativeToString(to, a, b);
  const normalTravel = (end.x * (to.y - from.y) - end.y * (to.x - from.x)) / end.length;
  if (!start.d || start.d * end.d > 0 || Math.abs(normalTravel) < minNormalTravel ||
      Math.sign(normalTravel) === Math.sign(start.d)) return null;
  const t = start.d / (start.d - end.d);
  const ax = previous.a.x + (a.x - previous.a.x) * t, ay = previous.a.y + (a.y - previous.a.y) * t;
  const sx = previous.b.x + (b.x - previous.b.x) * t - ax;
  const sy = previous.b.y + (b.y - previous.b.y) * t - ay;
  const length2 = sx * sx + sy * sy;
  if (length2 < 60 ** 2) return null;
  const u = ((from.x + (to.x - from.x) * t - ax) * sx + (from.y + (to.y - from.y) * t - ay) * sy) / length2;
  const margin = Math.max(.055, 8 / Math.sqrt(length2));
  return u > margin && u < 1 - margin ? { u, direction: Math.sign(normalTravel) } : null;
}

export function allowPluck(cooldowns, finger, stringId, now, cooldownMs) {
  const key = `${finger}:${stringId}`;
  const last = cooldowns.get(key);
  if (last !== undefined && now - last < cooldownMs) return false;
  cooldowns.set(key, now);
  return true;
}

// Arm outside the fingertip radius, then check each real movement segment.
// Retain an intersection briefly if its first sample lands exactly on the line.
export function handCrossing(contacts, stringId, tip, a, b, now, radius, minSpeed) {
  const axis = relativeToString(tip, a, b), distance = axis.d;
  const side = Math.sign(distance), outside = Math.abs(distance) >= radius;
  const previous = contacts.get(stringId);
  const sample = { tip, a, b, at: now, distance, side: outside ? side : 0, candidate: null };
  contacts.set(stringId, sample);
  if (!previous) return { reason: 'Waiting for consecutive samples', distance };
  const elapsed = now - previous.at;
  if (elapsed < 8 || elapsed > 150) {
    sample.side = 0;
    return { reason: 'Tracking interval rejected', distance, elapsed };
  }
  if (a.x !== previous.a.x || a.y !== previous.a.y || b.x !== previous.b.x || b.y !== previous.b.y) {
    return { reason: 'String moved', distance, elapsed };
  }
  const normalTravel = distance - previous.distance;
  const speed = Math.abs(normalTravel) * 1000 / elapsed;
  const result = { distance, elapsed, speed, movement: Math.hypot(tip.x - previous.tip.x, tip.y - previous.tip.y),
    from: previous.tip, intersection: false };
  const armed = previous.side;
  if (!armed) return { ...result, reason: 'Waiting outside contact radius' };
  sample.side = armed;
  if (side === armed) return { ...result, reason: 'Index stayed on the same side' };
  let candidate = previous.candidate;
  if (!candidate && Math.sign(previous.distance) === armed) {
    const hit = pluckCrossing(previous.tip, tip, a, b);
    if (hit) candidate = { hit, velocity: speed, at: now };
    else if (side === -armed) {
      sample.side = outside ? side : 0;
      return { ...result, reason: 'Outside playable segment or tangential contact' };
    }
  }
  if (candidate && now - candidate.at <= 150) sample.candidate = candidate;
  if (!sample.candidate || Math.abs(distance) < radius * .45) {
    return { ...result, intersection: Boolean(sample.candidate), reason: 'Waiting for a clear crossing' };
  }
  sample.side = outside ? side : 0;
  sample.candidate = null;
  return candidate.velocity >= minSpeed
    ? { ...result, ...candidate, intersection: true }
    : { ...result, intersection: true, reason: 'Crossing below movement sensitivity' };
}

export function advanceDelete(hold, target, now, durationMs) {
  if (target == null) return null;
  if (!hold || hold.target !== target) return { target, since: now, progress: 0 };
  const progress = Math.min(1, (now - hold.since) / durationMs);
  return { ...hold, progress };
}
