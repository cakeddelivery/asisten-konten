// Types for script-style.mjs (plain JavaScript, shared server + connector).
export type ScriptStyle = {
  id: string; label: string; sector: string; index: number; styleCount: number;
  opening: string; camera: string; location: string;
  proofEn: string; proofId: string; hook: string; relate: string; proof: string; natural: string;
};
export const SECTORS: string[];
export const SCRIPT_STYLES: Record<string, ScriptStyle[]>;
export const NATURAL_HUMAN_RULES: string;
export function sectorOf(kind?: string, name?: string, knowledge?: string): string;
export function scriptStyle(input?: { kind?: string; name?: string; knowledge?: string; seed?: string }): ScriptStyle;
