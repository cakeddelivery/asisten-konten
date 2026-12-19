// Types for flow-prompt.mjs (a plain JavaScript module), so TypeScript callers and tests know what it returns.
export type CastMember = { name: string; label: string; subject: string; possessive: string; woman: string; person: string };
export type Scene = {
  type: 'video'; model: string; aspect_ratio: '9:16'; resolution: '360p' | '720p'; duration: number; variants: number;
  reference_images?: string[]; technique: string; on_screen_text: boolean; prompt: string;
  finalDuration?: number; trimSeconds?: number; part?: string; backgroundMode?: 'active-background' | 'outdoor';
};
export type Plan = {
  scenes: Scene[]; duration?: number; error?: 'invalid_duration'; plan: string; character: string; voice: string;
  hookLine: string; estimatedCredits: number; clips: number;
  lockedBrief?: boolean; environment?: { mode: string; outdoor: boolean }; thumbnailSeconds?: number;
  // Per clip: each spoken line and when the timeline says it (seconds from the clip's start).
  speech?: SpeechWindow[][];
  // The storyboard of this script (Indonesian), one row per beat, seconds from the start of the video.
  storyboard?: StoryboardRow[];
  // Script style terpilih (sektor + rotasi slot): tiap konten beda style.
  style?: { id: string; label: string; sector: string; opening: string; camera: string; location: string };
};
export type StoryboardRow = { part: string; clip: number; start: number; end: number; visual: string; line: string };
export type SpeechWindow = { start: number; end: number; text: string };
export type BriefInput = { title?: string; goal?: string; audience?: string; tone?: string; persona?: string;
  restrictions?: string; cta?: string; duration?: string | number; voice?: 'female' | 'male';
  direction?: { lines?: string[]; product_notes?: string }; kind?: string; seed?: string; category?: string;
  greeting?: string; commentAsk?: boolean;
  product?: { name?: string; knowledge?: string; category?: string; look?: string; photo?: boolean }; productReference?: string; backgroundReference?: string; firstFrameReference?: string; characterDirection?: string; background?: boolean; characterReference?: string; characterPhoto?: boolean; repairNote?: string };
export const indonesianRule: string;
export const videoDurations: number[];
export const minClipSeconds: number;
export const maxClipsPerVideo: number;
export const maxClipSeconds: number;
export const thumbnailSeconds: number;
export const lockedSceneGenerateSeconds: number;
export const cast: Record<'female' | 'male', CastMember>;
export function castFor(value: unknown): CastMember;
export function flowCredits(seconds: number, resolution: '360p' | '720p'): number;
export function colourLocks(look: string): string;
export function criticalRules(look: string, extra?: string, wears?: string, characterImage?: boolean | string): string;
export function referenceImages(input: { character?: string; characterPhoto?: string; productPhoto?: string; backgroundPhoto?: string; firstFramePhoto?: string }): string[];
export function speechSeconds(line: string): number;
export type Beat = { weight?: number; text: string; line?: string; sayFirst?: boolean };
export function planVideo(beats: Beat[], seconds: number, maxClips?: number): { seconds: number; beats: { beat: Beat; seconds: number }[]; durations: number[] }[] | null;
export function speechWindows(durations: number[], beats: Beat[]): SpeechWindow[];
export function buildScenes(brief: BriefInput, options?: { duration?: number; resolution?: '360p' | '720p'; character?: string; voice?: 'female' | 'male'; look?: string; setting?: string; characterAsset?: boolean; repairNote?: string }): Plan;
