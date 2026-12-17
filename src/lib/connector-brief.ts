// The current connector production brief. Keep in sync with
// connector/brief-version.mjs and connector/VERSION: the release is what
// makes auto-update take the bundle, the brief version is what a render
// is attributed to. A machine/render without this exact brief version is
// reported as not-yet-updated or unknown, never as using the new brief.
export const CONNECTOR_BRIEF_VERSION = 'brief-save-tinjau-autoscan-v8';
export const CONNECTOR_BRIEF_RELEASE = 2026121709;

export type BriefState = 'active' | 'outdated' | 'unknown';

export function briefStateOf(input: {
  briefVersion?: string | null;
  release?: number | null;
}): BriefState {
  if (input.briefVersion === CONNECTOR_BRIEF_VERSION) return 'active';
  if (input.briefVersion || (typeof input.release === 'number' && input.release > 0)) return 'outdated';
  return 'unknown';
}

export function briefStateText(state: BriefState) {
  return state === 'active'
    ? `brief terbaru aktif (${CONNECTOR_BRIEF_VERSION})`
    : state === 'outdated'
      ? `brief terbaru belum aktif (perlu rilis ${CONNECTOR_BRIEF_RELEASE})`
      : 'versi brief tidak diketahui (connector lama/belum melapor)';
}
