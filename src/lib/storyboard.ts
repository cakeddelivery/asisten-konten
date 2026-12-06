// THE STORYBOARD of a video, exactly as Flow gets it: the same brief, length and plan the connector films
// (connector/flow-prompt.mjs, or connector/food-review.mjs for a culinary review). One row per part of the video:
// when, what is seen, what is said. Flow is an outside service, so the real video can differ a little.
import { buildScenes, type StoryboardRow } from '../../connector/flow-prompt.mjs';
import { briefForDraft, durationForDraft, resolutionForDraft } from './connector-deliver';
import { foodPlan } from './food-plan';

const FOOD_PARTS: Record<string, [string, string]> = {
  hook: ['Hook', 'Produk diangkat ke kamera dengan wajah penasaran, lalu langsung dicicip.'],
  s1a: ['Outlet', 'Menyapa penonton di depan outlet, di bawah papan namanya.'],
  s1b: ['Outlet', 'Menunjuk outlet; kamera menyusuri etalase, dapur, dan pembeli.'],
  s1c: ['Outlet', 'Duduk di meja, produk baru disajikan, ditunjuk dengan tangan terbuka.'],
  s2a: ['Produk', 'Produk diangkat dengan dua tangan sampai memenuhi layar.'],
  s2b: ['Close-up produk', 'Produk sangat dekat ke kamera, detail terbaiknya ditunjuk.'],
  s2c: ['Harga', 'Produk di samping wajah, ekspresi kaget karena harganya.'],
  s3a: ['Dicicip', 'Suapan atau tegukan pertama, reaksi jujur.'],
  s3b: ['Ajakan', 'Jempol ke kamera, senyum, menunjuk ke bawah layar.'],
};

export type Storyboard = { duration: number; rows: StoryboardRow[] };

export function storyboardForDraft(draftId: string): Storyboard | undefined {
  const brief = briefForDraft(draftId);
  const duration = durationForDraft(draftId);
  if (!brief) return undefined;
  const resolution = resolutionForDraft(draftId) === '360p' ? '360p' : '720p';
  const food = foodPlan(brief as Parameters<typeof foodPlan>[0], resolution);
  if (food) {
    let at = 0;
    const rows = food.edit.shots.map(shot => {
      const [part, visual] = FOOD_PARTS[shot.id] ?? [shot.id, ''];
      const row = { part, clip: shot.scene + 1, start: at, end: at + shot.seconds, visual, line: shot.line };
      at += shot.seconds;
      return row;
    });
    return { duration: food.duration, rows };
  }
  if (!duration) return undefined;
  const plan = buildScenes({ ...brief, voice: brief.voice === 'male' ? 'male' : 'female', cta: brief.cta ?? '' }, { duration, resolution });
  return plan.storyboard?.length ? { duration, rows: plan.storyboard } : undefined;
}
