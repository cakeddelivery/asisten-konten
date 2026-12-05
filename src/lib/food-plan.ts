// The server's side of Review kuliner: the same nine-shot plan the connector films (connector/food-review.mjs), to
// estimate its Flow credits and to edit the final video from its script.
import { buildFoodReview, isFoodReview } from '../../connector/food-review.mjs';

export type FoodShot = { id: string; scene: number; seconds: number; line: string; speechStart: number; speechEnd: number; insert?: 'outlet' | 'product' };
export type FoodEdit = { shots: FoodShot[]; hookText: string[]; banner: string };

type BriefLike = Parameters<typeof buildFoodReview>[0];
export function foodPlan(brief: BriefLike | undefined, resolution: '360p' | '720p' = '720p') {
  if (!brief || !isFoodReview(brief)) return undefined;
  const plan = buildFoodReview(brief, { resolution, voice: (brief as { voice?: string }).voice, dialect: (brief as { dialect?: string }).dialect });
  if (plan.error || !plan.edit) return undefined;
  return { credits: plan.estimatedCredits as number, duration: plan.duration as number, clips: plan.clips as number, edit: plan.edit as FoodEdit };
}
