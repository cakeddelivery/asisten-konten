// Logika gestur kamera Virtual Office, murni supaya bisa dites:
// satu jari/mouse geser = orbit, cubit dua jari = pinch zoom,
// roda mouse = zoom. Prinsip adopsi selektif UI/UX Pro Max
// (github.com/nextlevelbuilder/ui-ux-pro-max-skill, MIT,
// Copyright (c) 2024 Next Level Builder): target sentuh >=44px,
// status tidak hanya lewat warna, progressive disclosure —
// aturan UI Cak tetap menang, tanpa install/database generiknya.

export const OFFICE_MIN_DISTANCE = 9;
export const OFFICE_MAX_DISTANCE = 80;
export const OFFICE_MIN_POLAR = 0.35;
export const OFFICE_MAX_POLAR = 1.2;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function clampOfficeDistance(distance: number): number {
  return Number.isFinite(distance)
    ? clamp(distance, OFFICE_MIN_DISTANCE, OFFICE_MAX_DISTANCE)
    : OFFICE_MAX_DISTANCE;
}

/** Pinch: jarak antar-jari membesar = kamera mendekat (zoom in). */
export function pinchDistance(startPinch: number, currentPinch: number, startDistance: number): number {
  if (!(startPinch > 0) || !(currentPinch > 0)) return clampOfficeDistance(startDistance);
  return clampOfficeDistance(startDistance * startPinch / currentPinch);
}

/** Drag horizontal -> perubahan sudut orbit (rad), di-clamp per event
 * supaya satu lonjakan pointer tidak memutar kamera liar. */
export function dragTurn(deltaX: number): number {
  return clamp(deltaX * 0.005, -0.35, 0.35);
}

/** Drag vertikal -> sudut polar baru, clamp supaya kamera tidak
 * menembus lantai/atap gedung. */
export function dragPolar(currentPolar: number, deltaY: number): number {
  return clamp(currentPolar + clamp(deltaY * 0.003, -0.2, 0.2),
    OFFICE_MIN_POLAR, OFFICE_MAX_POLAR);
}

/** Roda mouse: deltaY positif menjauh, negatif mendekat, halus. */
export function wheelDistance(distance: number, deltaY: number): number {
  return clampOfficeDistance(distance * Math.exp(clamp(deltaY, -500, 500) * 0.0012));
}
