import { clamp } from './pitch.js';

const PALM = [0, 5, 9, 13, 17];
const FINGERS = [[8, 5], [12, 9], [16, 13], [20, 17]];
const GRACE_MS = 280;
export const POSE_GAP_MS = 180;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function cameraCover(width, height, videoWidth, videoHeight) {
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const w = videoWidth * scale, h = videoHeight * scale;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

export function projectLandmark(point, cover) {
  const x = cover.mirrored === false ? point.x : 1 - point.x;
  return { x: cover.x + x * cover.w, y: cover.y + point.y * cover.h };
}

export function pinchRatio(landmarks, palmSize, world) {
  const imageRatio = dist(landmarks[4], landmarks[8]) / palmSize;
  const points = [0, 4, 5, 8, 9, 17].map(index => world?.[index]);
  if (!points.every(point => point && [point.x, point.y, point.z].every(Number.isFinite))) return imageRatio;
  const [wrist, thumb, left, index, middle, right] = points;
  const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const palm = Math.max(length(wrist, middle), .95 * length(left, right));
  if (palm < .025 || palm > .20) return imageRatio;
  const depth = Math.min(.65, .8 * Math.abs(thumb.z - index.z) / palm);
  return Math.hypot(imageRatio, depth);
}

function palmCenter(landmarks) {
  let x = 0, y = 0;
  for (const i of PALM) {
    x += landmarks[i].x;
    y += landmarks[i].y;
  }
  return { x: x / PALM.length, y: y / PALM.length };
}

function alpha(hertz, seconds) {
  const rate = 2 * Math.PI * hertz * seconds;
  return rate / (1 + rate);
}

// One Euro filter in normalized video coordinates. The derivative uses raw
// samples in units per second, with a 1 Hz derivative and 3.5 Hz base cutoff.
export class OneEuro {
  update(value, seconds, smoothing = .5) {
    if (this.raw === undefined) {
      this.raw = this.filtered = value;
      this.speed = 0;
      return value;
    }
    this.speed += alpha(1, seconds) * ((value - this.raw) / seconds - this.speed);
    this.filtered += alpha(5 - 3 * smoothing + 8 * Math.abs(this.speed), seconds) * (value - this.filtered);
    this.raw = value;
    return this.filtered;
  }
}

function matchCost(track, detection, now, size) {
  const age = now - track.lastSeen;
  const elapsed = Math.min(.065, age / 1000);
  const predicted = { x: track.center.x + elapsed * track.vx, y: track.center.y + elapsed * track.vy };
  const distance = dist(predicted, detection.center);
  const palm = Math.max(track.size, detection.size);
  const gate = Math.max(.13 * size, Math.min(.20 * size, palm * 1.7)) + Math.min(.07, age / 1800) * size;
  if (dist(track.center, detection.center) > gate || distance > gate) return Infinity;
  const mismatch = track.handed && detection.handed && track.handed !== detection.handed;
  const scaleChange = Math.abs(Math.log(detection.size / track.size));
  return distance / size + .09 * scaleChange + (mismatch ? .18 : 0) + Math.min(.08, age * .00025);
}

// At most two observations. Evaluate unique assignments together so swapping
// the detector's result order cannot let one hand claim both tracks.
function associate(tracks, detections, now, size) {
  const costs = detections.map(detection => tracks.map(track => matchCost(track, detection, now, size)));
  let bestCost = Infinity, secondCost = Infinity, best = [], second = [];
  function search(index, chosen, cost) {
    if (cost >= secondCost) return;
    if (index === detections.length) {
      if (cost < bestCost) {
        second = best;
        secondCost = bestCost;
        best = chosen;
        bestCost = cost;
      } else {
        second = chosen;
        secondCost = cost;
      }
      return;
    }
    search(index + 1, [...chosen, -1], cost + .26);
    for (let t = 0; t < tracks.length; t++) {
      if (!chosen.includes(t)) search(index + 1, [...chosen, t], cost + costs[index][t]);
    }
  }
  search(0, [], 0);
  const ambiguous = secondCost - bestCost < .037 && best.every((track, i) =>
    track >= 0 && second[i] >= 0 && track !== second[i]);
  return { best, ambiguous };
}

export function updatePinch(track, ratio, sensitivity = .32) {
  const requested = track.pinch ? ratio < sensitivity + .14 : ratio < sensitivity;
  track.closing = !track.pinch && requested;
  if (requested === track.pinch) track.pinchVotes = 0;
  else if (++track.pinchVotes >= 2) {
    track.pinch = requested;
    track.pinchVotes = 0;
  }
  track.opening = track.pinch && !requested;
}

export class HandTracker {
  tracks = new Map();
  nextId = 1;
  reason = 'No observation';
  overlappingPoses = [];
  lastResult = -Infinity;
  detected = 0;

  clear() {
    this.tracks.clear();
    this.reason = 'No observation';
    this.overlappingPoses = [];
    this.lastResult = -Infinity;
    this.detected = 0;
  }

  expire(now) {
    for (const [id, track] of this.tracks) {
      const age = now - track.lastSeen;
      if (age > GRACE_MS) this.tracks.delete(id);
      else if (age > track.staleAfter) track.visible = false;
    }
  }

  update(result, now, cover, { sensitivity = .32, smoothing = .5 } = {}) {
    this.expire(now);
    this.lastResult = now;
    this.overlappingPoses = [];
    const detections = [];
    for (const [index, raw] of (result.landmarks ?? []).slice(0, 2).entries()) {
      if (!raw || raw.length < 21 || !raw.slice(0, 21).every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))) continue;
      if (raw.slice(0, 21).some(point => point.x < -.2 || point.x > 1.2 || point.y < -.2 || point.y > 1.2)) continue;
      const label = (result.handedness ?? result.handednesses)?.[index]?.[0];
      const pixels = raw.slice(0, 21).map(point => projectLandmark(point, cover));
      const palmSize = Math.max(dist(pixels[0], pixels[9]), .95 * dist(pixels[5], pixels[17]));
      if (palmSize < Math.max(15, .012 * Math.max(cover.w, cover.h)) || palmSize > .43 * Math.max(cover.w, cover.h)) continue;
      detections.push({ raw, pixels, size: palmSize, center: palmCenter(pixels), world: result.worldLandmarks?.[index],
        handed: label?.score >= .76 ? label.categoryName : null, handedScore: label?.score });
    }
    const tracks = [...this.tracks.values()];
    const size = Math.max(cover.w, cover.h);
    const { best: assignment, ambiguous } = associate(tracks, detections, now, size);
    this.detected = detections.length;
    this.reason = ambiguous ? 'Overlapping hand assignments' : detections.length ? 'Pose available' : 'Missing or invalid pose';
    if (ambiguous) {
      for (const track of tracks) track.visible = false;
      this.overlappingPoses = detections.map(({ pixels, size, handedScore }) => ({
        visible: true, lastSeen: now, raw: pixels, size, handedScore
      }));
      return detections.length;
    }
    const matched = new Set();
    for (let i = 0; i < detections.length; i++) {
      let track = tracks[assignment[i]];
      if (!track) {
        track = { id: this.nextId++, generation: 0, handed: detections[i].handed, visible: false };
        this.tracks.set(track.id, track);
      }
      this.updateTrack(track, detections[i], now, size, cover, sensitivity, smoothing);
      matched.add(track);
    }
    for (const track of tracks) {
      if (!matched.has(track)) track.visible = false;
    }
    return detections.length;
  }

  updateTrack(track, detection, now, size, cover, sensitivity, smoothing) {
    const scaleChange = track.size ? Math.abs(Math.log(detection.size / track.size)) : 0;
    const wasVisible = track.visible;
    const wasPrecise = track.precise;
    const continuous = track.filters && now - track.lastSeen <= POSE_GAP_MS && scaleChange < .46
      && dist(track.center, detection.center) < Math.max(.125 * size, track.size * 1.25);
    const seconds = continuous ? clamp((now - track.lastSeen) / 1000, .008, .2) : 1 / 30;
    if (!continuous) {
      track.generation++;
      track.pinch = track.opening = track.closing = track.fist = track.neutral = false;
      track.pinchVotes = 0;
      track.openFrames = track.fistFrames = 0;
    }
    if (!continuous || !wasVisible) track.filters = Array.from({ length: 21 }, () => [new OneEuro(), new OneEuro()]);
    const raw = detection.pixels;
    // Compare the distal bone, rather than fingertip travel around the palm.
    // A swipe may travel quickly when the index joint follows the tip.
    const tip = { x: raw[8].x - raw[7].x, y: raw[8].y - raw[7].y };
    const boneChange = continuous ? Math.abs(Math.hypot(tip.x, tip.y) - Math.hypot(track.relativeTip.x, track.relativeTip.y)) : Infinity;
    track.precise = Boolean(continuous && boneChange <= Math.max(28, .65 * track.size));
    if (continuous && !wasVisible) track.pinchVotes = 0;
    const landmarks = continuous && !track.precise ? track.lm : track.filters.map(([x, y], i) => projectLandmark({
      x: x.update(detection.raw[i].x, seconds, smoothing), y: y.update(detection.raw[i].y, seconds, smoothing)
    }, cover));
    const oldCenter = track.center;
    const velocityLimit = 1.6 * size;
    track.vx = continuous ? clamp(.35 * track.vx + .65 * (detection.center.x - oldCenter.x) / seconds, -velocityLimit, velocityLimit) : 0;
    track.vy = continuous ? clamp(.35 * track.vy + .65 * (detection.center.y - oldCenter.y) / seconds, -velocityLimit, velocityLimit) : 0;
    track.center = detection.center;
    if (!track.handed) track.handed = detection.handed;
    track.handedScore = detection.handedScore;
    track.lm = landmarks;
    track.dtDet = seconds;
    track.lastSeen = now;
    track.staleAfter = clamp(seconds * 2300, 88, 140);
    track.visible = true;
    track.fresh = Boolean(wasVisible && wasPrecise && track.precise);

    track.raw = raw;
    const measuredSize = detection.size;
    track.size = continuous ? track.size + .32 * (measuredSize - track.size) : measuredSize;
    track.ratio = pinchRatio(raw, track.size, detection.world);
    track.fistCandidate = FINGERS.every(([tip, base]) => dist(raw[tip], raw[0]) < 1.08 * dist(raw[base], raw[0]));
    track.fistFrames = track.fistCandidate ? Math.min(3, track.fistFrames + 1) : 0;
    track.fist = track.fistFrames >= 2;
    if (!track.neutral) {
      // At startup, a relaxed open hand can sit below the wider release threshold.
      track.openFrames = !track.fistCandidate && track.ratio >= sensitivity + .05 ? track.openFrames + 1 : 0;
      track.neutral = track.openFrames >= 2;
    }
    if (continuous && !track.precise) {
      // Discard one implausible index sample without dropping the whole hand.
      // A second consecutive outlier invalidates the gesture generation.
      if (++track.tipOutliers === 2) {
        track.generation++;
        track.neutral = track.pinch = false;
        track.openFrames = 0;
        track.relativeTip = tip;
      }
    } else {
      track.tipOutliers = 0;
      track.relativeTip = tip;
    }
    if (track.neutral && track.precise && (track.pinch || !track.fistCandidate)) updatePinch(track, track.ratio, sensitivity);
    else {
      track.pinchVotes = 0;
      track.opening = track.closing = false;
    }
    track.pinchPt = { x: (landmarks[4].x + landmarks[8].x) / 2, y: (landmarks[4].y + landmarks[8].y) / 2 };
    track.palm = palmCenter(landmarks);
  }
}
