// Normalized connector resource-guard report (connector/resource-guard.mjs).
// Older connectors send no `resources` field at all: that reads as undefined,
// never as a held machine, so mixed old/new fleets keep working.

export type ConnectorResources = {
  enabled: boolean;
  held: boolean;
  reason: string | null;
  reasons: { code: string; label: string }[];
  ram: { totalBytes: number | null; availableBytes: number | null; usedPercent: number | null };
  swap: { totalBytes: number | null; freeBytes: number | null; usedPercent: number | null };
  disk: { totalBytes: number | null; freeBytes: number | null; usedPercent: number | null };
  openWindows: number;
  activeWindows: number;
  maxActiveWindows: number;
  checkedAt: string | null;
  // The snapshot itself is old: readings must not be shown as current, and
  // a stale "healthy" must not vouch for the machine.
  stale: boolean;
};

export const RESOURCE_SNAPSHOT_FRESH_MS = 5 * 60_000;

const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const percent = (value: unknown) => {
  const number = num(value);
  return number === null ? null : Math.min(100, Math.round(number * 10) / 10);
};
const int = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 ? Math.min(Number(value), 1000) : 0;
const text = (value: unknown, max = 300) =>
  typeof value === 'string' && value.trim()
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : null;
const part = (value: unknown, keys: string[]) => {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(keys.map(key => [key, key === 'usedPercent' ? percent(source[key]) : num(source[key])]));
};

export function normalizeConnectorResources(value: unknown, now = Date.now()): ConnectorResources | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const reasons = Array.isArray(raw.reasons)
    ? raw.reasons.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const code = text((item as Record<string, unknown>).code, 60);
        const label = text((item as Record<string, unknown>).label, 160);
        return code && label ? [{ code, label }] : [];
      }).slice(0, 8)
    : [];
  const checkedAt = text(raw.checkedAt, 40);
  const checkedMs = checkedAt ? Date.parse(checkedAt) : NaN;
  const stale = Number.isFinite(checkedMs) && now - checkedMs > RESOURCE_SNAPSHOT_FRESH_MS;
  const held = raw.held === true;
  return {
    enabled: raw.enabled !== false,
    held,
    reason: held ? text(raw.reason) ?? 'Pekerjaan baru ditahan agar mesin tetap responsif.' : null,
    reasons,
    ram: part(raw.ram, ['totalBytes', 'availableBytes', 'usedPercent']) as ConnectorResources['ram'],
    swap: part(raw.swap, ['totalBytes', 'freeBytes', 'usedPercent']) as ConnectorResources['swap'],
    disk: part(raw.disk, ['totalBytes', 'freeBytes', 'usedPercent']) as ConnectorResources['disk'],
    openWindows: int(raw.openWindows),
    activeWindows: int(raw.activeWindows),
    maxActiveWindows: int(raw.maxActiveWindows) || 1,
    checkedAt,
    stale,
  };
}

/** One plain-language line for a machine, held or not. */
export function resourceSummary(resources: ConnectorResources | undefined): string | undefined {
  if (!resources) return undefined;
  const bits: string[] = [];
  if (resources.ram.usedPercent !== null) bits.push(`RAM ${resources.ram.usedPercent}%`);
  if (resources.swap.usedPercent !== null) bits.push(`swap ${resources.swap.usedPercent}%`);
  if (resources.disk.freeBytes !== null)
    bits.push(`disk kosong ${(resources.disk.freeBytes / 1e9).toFixed(1).replace('.', ',')} GB`);
  bits.push(`${resources.openWindows} jendela Chrome terbuka`);
  return (resources.held && resources.reason ? resources.reason + ' ' : '') +
    (resources.stale ? 'Data sumber daya sudah lama. ' : '') + bits.join(' · ');
}
