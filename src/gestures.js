export const Gesture = Object.freeze({
  IDLE: 'IDLE', FIRST_PINCH: 'FIRST_PINCH', TWO_HAND_PREVIEW: 'TWO_HAND_PREVIEW',
  COMMIT_PENDING: 'COMMIT_PENDING', GRAB_NODE: 'GRAB_NODE', GRAB_BODY: 'GRAB_BODY',
  STRUM: 'STRUM', DELETE_CONFIRM: 'DELETE_CONFIRM'
});

export function advanceHandPreview(preview, actors, now) {
  if (!preview) {
    const [a, b] = actors.filter(actor => actor.pinch && actor.st.phase === Gesture.FIRST_PINCH &&
      now - actor.st.pinchAt <= 650);
    if (!b) return {};
    return { preview: { phase: Gesture.TWO_HAND_PREVIEW, ids: [a.id, b.id], since: now,
      armed: false, last: { A: a.pt, B: b.pt } } };
  }
  const [a, b] = preview.ids.map(id => actors.find(actor => actor.id === id));
  if (!a || !b) return { settled: preview.ids };
  if (!a.pinch || !b.pinch) return { settled: preview.ids, commit: preview.armed ? preview.last : undefined };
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

// The index has to leave the string's dead zone on both sides. Stale samples,
// implausible jumps and movement along the string do not produce a note.
export function handCrossing(contacts, stringId, tip, a, b, now, deadZone, minSpeed) {
  const distance = relativeToString(tip, a, b).d;
  if (Math.abs(distance) < deadZone) return { reason: 'Inside contact dead zone' };
  const side = Math.sign(distance);
  const previous = contacts.get(stringId);
  contacts.set(stringId, { tip, a, b, at: now, side });
  if (!previous || previous.side === side) return { reason: 'Waiting for index to cross' };
  const elapsed = (now - previous.at) / 1000;
  if (elapsed <= 0 || elapsed > .15) return { reason: 'Crossing too slow or stale' };
  const { x, y, length } = relativeToString(tip, a, b);
  const travel = Math.abs(x * (tip.y - previous.tip.y) - y * (tip.x - previous.tip.x)) / length;
  const velocity = travel / elapsed;
  if (velocity < minSpeed || velocity > 3300) return { reason: 'Crossing velocity out of range' };
  const hit = pluckCrossing(previous.tip, tip, a, b, previous, deadZone * 1.25);
  return hit ? { hit, velocity } : { reason: 'Endpoint or moving string rejection' };
}

export function advanceDelete(hold, target, now, durationMs) {
  if (target == null) return null;
  if (!hold || hold.target !== target) return { target, since: now, progress: 0 };
  const progress = Math.min(1, (now - hold.since) / durationMs);
  return { ...hold, progress };
}
