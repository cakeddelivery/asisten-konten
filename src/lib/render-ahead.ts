// How long before its posting time a video may be rendered. Rendering starts as soon as a Flow account can pay for
// it, so a week covers every draft Autopilot or the owner schedules; the soonest post is still rendered first
// (lib/connector-jobs claims by due time). Shared by the server and the dashboard (no imports).
export const RENDER_AHEAD_MS = 7 * 24 * 3600_000;
