import { clamp } from './pitch.js';

export const MAX_STRINGS = 12;
export const MAX_LAYOUTS = 12;
export const DEFAULT_STRINGS = [
  [.20, .30, .74, .25], [.10, .64, .84, .50], [.46, .80, .76, .60]
];

export function normalizedStrings(strings, width, height) {
  return strings.slice(0, MAX_STRINGS).map(({ a, b, ci }) => ({
    a: { x: a.x / width, y: a.y / height },
    b: { x: b.x / width, y: b.y / height }, ci
  }));
}

export function readArrangement(rows) {
  if (!Array.isArray(rows)) return null;
  const point = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  return rows.filter(row => point(row?.a) && point(row?.b)).slice(0, MAX_STRINGS).map(({ a, b, ci }, index) => ({
    a: { x: clamp(a.x, 0, 1), y: clamp(a.y, 0, 1) },
    b: { x: clamp(b.x, 0, 1), y: clamp(b.y, 0, 1) },
    ci: Number.isInteger(ci) && ci >= 0 && ci < 1e6 ? ci : index
  }));
}

export function readLibrary(rows) {
  if (!Array.isArray(rows)) return [];
  const result = [];
  const used = new Set();
  for (const row of rows) {
    if (result.length >= MAX_LAYOUTS) break;
    if (typeof row?.id !== 'string' || used.has(row.id) || typeof row.name !== 'string') continue;
    const strings = readArrangement(row.strings);
    const name = row.name.trim().slice(0, 36);
    if (!name || !strings) continue;
    used.add(row.id);
    result.push({ id: row.id, name, strings });
  }
  return result;
}

export function centerCrop(width, height, ratio) {
  const w = Math.min(width, height * ratio);
  const h = Math.min(height, width / ratio);
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}
