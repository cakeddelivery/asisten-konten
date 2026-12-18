// STORYBOARD PER SCENE, before any Flow video credit is spent: every product
// draft gets one still image per grammar beat (Hook Close-Up Produk, Model
// Ngomong, Try On/Coba Produk, Detail Produk, CTA) plus its Flow thumbnail.
// The stills are drawn in Flow from the REAL product photo as reference
// (0 image credits), QC'd against that photo, and only then may the video
// render be claimed. Pure planning/prompt/gate logic lives here; storage,
// claiming and the Gemini call live in lib/storyboard-store.
import { coverDesign, coverHash, coverHook, COVER_SAFE_ZONE } from './cover-art';

export type StoryboardMode = 'auto' | 'owner' | 'off';
export type SceneKey = 'hook' | 'model' | 'tryon' | 'detail' | 'cta' | 'thumbnail';
export type SceneQc = 'pending' | 'pass' | 'fix' | 'unverified';
export type SceneOwner = 'pending' | 'approved' | 'regenerate';

export const SCENE_ORDER: SceneKey[] = ['hook', 'model', 'tryon', 'detail', 'cta', 'thumbnail'];
export const SCENE_PARTS: Record<SceneKey, string> = {
  hook: 'Hook close-up produk',
  model: 'Model ngomong',
  tryon: 'Try on / coba produk',
  detail: 'Detail produk',
  cta: 'CTA',
  thumbnail: 'Thumbnail / cover',
};

// What each still must show, so QC can judge it against its own purpose and
// no two scenes may collapse into the same long shot of the model talking.
export const SCENE_SHOTS: Record<SceneKey, string> = {
  hook: 'hook action already in progress on the first frame: product large and readable while the presenter is mid-action/reaction (never standing still, never a logo-only macro)',
  model: 'relate beat: presenter in motion wearing/using the product so the viewer problem/target is clear, eyes on the product, expression matching the line (never a standing catalogue pose)',
  tryon: 'wider process/use shot: the presenter trying on / using the product in action with an honest reaction, full product visible on the body or in use',
  detail: 'relevant proof close-up: an action and its visible result (water running off, items going in, zipper closing, bite/texture, task finished) for at most 2 seconds, never a logo, still fabric, packaging or face alone',
  cta: 'presenter smiling and pointing down toward the comment / yellow-cart area, product clearly visible beside them',
  thumbnail: 'bold vertical cover composition: product large and sharp in the centre-lower frame, presenter reacting beside it, clean empty space in the top safe zone for the hook text',
};

// Deterministic per-draft variation so repeat posts of the same product never
// share a thumbnail or storyboard look: background, pose, accent, composition.
const BACKGROUNDS = ['bright minimalist studio with a soft pastel backdrop', 'cozy Indonesian home interior with warm window light',
  'clean boutique clothing rack softly blurred behind', 'fresh outdoor terrace with greenery bokeh',
  'modern vanity corner with a round mirror', 'warm wooden cafe-style backdrop'];
const POSES = ['holding the product up beside the face with a surprised expression', 'pointing at the product with an excited smile',
  'wearing/using the product and turning three-quarters to camera', 'presenting the product on open palms toward the lens',
  'laughing while showing the product detail to camera', 'thumbs-up beside the product, eyes wide at the camera'];
const COMPOSITIONS = ['product on the left third, presenter on the right', 'product centred low, presenter peeking from the right edge',
  'product large in the foreground, presenter behind it', 'presenter left, product right at chest height',
  'diagonal composition, product lower-left to presenter upper-right', 'product centred, presenter hands framing it from both sides'];

export function sceneVariation(seed: string, key: SceneKey, variant = 0) {
  const hash = coverHash(`${seed}|${key}|${variant}`);
  return {
    background: BACKGROUNDS[hash % BACKGROUNDS.length],
    pose: POSES[Math.floor(hash / 6) % POSES.length],
    composition: COMPOSITIONS[Math.floor(hash / 36) % COMPOSITIONS.length],
    accent: coverDesign(`${seed}|${key}|${variant}`).accent,
  };
}

export type StoryboardScenePlan = {
  key: SceneKey; part: string; sort: number; visual: string; line: string;
  prompt: string; hook?: string;
};

const PRODUCT_LOCK = 'PRODUCT LOCK: the product must be EXACTLY the product in the reference photo — same shape, silhouette, ' +
  'dimensions and size relative to hand/body, same colour, pattern, logo/text placement and fastening. Never redesign, ' +
  'stretch, shrink, duplicate, morph or invent parts of it. The product is clearly held or resting on a surface, never ' +
  'floating, spinning on its own, appearing/disappearing or switching hands. Photorealistic, natural hands with five ' +
  'fingers, intact feet and head, no warped face, no garbled invented text, no text covering the face or chest-to-head ' +
  'of the subject, no watermark, never a black or blank frame. Vertical 9:16 composition.';

export function storyboardScenePlans(input: {
  seed: string; productName: string; title?: string; caption?: string; goal?: string;
  rows: { part: string; visual: string; line: string }[]; variant?: number;
}): StoryboardScenePlan[] {
  const variant = input.variant ?? 0;
  const rowFor = (key: SceneKey) => {
    const part = SCENE_PARTS[key].toLowerCase();
    return input.rows.find(row => row.part.toLowerCase() === part)
      ?? (key === 'model' ? input.rows.find(row => /relate/i.test(row.part)) : undefined)
      ?? (key === 'tryon' ? input.rows.find(row => /try on|bukti/i.test(row.part)) : undefined)
      ?? (key === 'detail' ? input.rows.find(row => /detail|spesifikasi|bedah|bukti/i.test(row.part)) : undefined);
  };
  const hook = coverHook({ seed: `${input.seed}|thumbnail|${variant}`, title: input.title ?? input.productName,
    caption: input.caption, goal: input.goal });
  return SCENE_ORDER.map((key, sort) => {
    const row = rowFor(key);
    const look = sceneVariation(input.seed, key, variant);
    const visual = key === 'thumbnail'
      ? `Cover thumbnail: ${look.pose}; ${look.composition}; background: ${look.background}. ` +
        `Keep the top ${COVER_SAFE_ZONE.top}px and the bottom ${COVER_SAFE_ZONE.bottom}px free of faces and product so the hook text ` +
        `"${hook}" sits inside the TikTok safe zone and is never cropped by the profile grid or feed overlay. Do not draw the text yourself.`
      : `${SCENE_SHOTS[key]}. Background: ${look.background}. ${row?.visual ? `Scene action: ${row.visual}` : ''}`;
    return {
      key, part: SCENE_PARTS[key], sort, visual, line: row?.line ?? '',
      ...(key === 'thumbnail' ? { hook } : {}),
      prompt: `Storyboard still for a TikTok affiliate product video (one video, one product, one message), scene "${SCENE_PARTS[key]}" of the product "${input.productName}". ` +
        `Use the attached real product photo as the exact reference. Shot: ${visual} ` +
        (row?.line ? `The presenter is about to say: "${row.line}". ` : '') + PRODUCT_LOCK,
    };
  });
}

// QC of one storyboard still against the real product photo. Strict like the
// final video QC: an unclear verdict is a failure, never a silent pass.
export function storyboardQcPrompt(input: { productName: string; key: SceneKey; hook?: string }) {
  return [
    `IMAGE 1 is the real photo of the product being sold: ${input.productName}.`,
    `IMAGE 2 is a storyboard still for the scene "${SCENE_PARTS[input.key]}". It must show: ${SCENE_SHOTS[input.key]}.`,
    'Compare the product in IMAGE 2 with IMAGE 1 (ignore person, pose, background and lighting in IMAGE 1).',
    'Reject (ok=false) when IMAGE 2 clearly shows any of:',
    '- product shape, silhouette, dimensions or size relative to hand/body different from IMAGE 1;',
    '- another colour, pattern/print, type/cut, logo/text placement, fastening or detail;',
    '- product duplicated, floating, spinning on its own, appearing/disappearing, switching hands, clipping through hand/body/surface, impossible grip or contact, deformed/extra/missing fingers or limbs, warped face, garbled invented text;',
    '- a black or blank still, or text/graphics covering the face or chest-to-head of the subject;',
    '- the product absent or too small to verify;',
    `- the shot is not "${SCENE_PARTS[input.key]}" (for example a generic long shot of the model talking instead of the required framing);`,
    ...(input.key === 'thumbnail'
      ? ['- faces or the product intruding into the top safe zone or the bottom overlay zone, leaving no clean space for the hook text.']
      : []),
    'Lighting shade and normal perspective are fine. Do not pass a still you cannot verify: ok=false, problem "produk tidak terverifikasi".',
    'Answer only JSON: {"ok": boolean, "problems": [short Indonesian description, max 8 words]}.',
  ].join('\n');
}

export function parseStoryboardVerdict(text: string): { ok: boolean; problems: string[] } {
  try {
    const start = text.indexOf('{'); const end = text.lastIndexOf('}');
    const parsed = JSON.parse(text.slice(start, end + 1)) as { ok?: unknown; problems?: unknown };
    const problems = Array.isArray(parsed.problems)
      ? parsed.problems.map(p => String(p).replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean).slice(0, 3) : [];
    const ok = parsed.ok === true;
    return { ok, problems: ok ? [] : problems.length ? problems : ['QC tidak memberi verdict jelas'] };
  } catch {
    return { ok: false, problems: ['QC tidak memberi verdict jelas'] };
  }
}

export type SceneGateState = {
  key: SceneKey; state: string; qc: SceneQc; owner: SceneOwner;
};

/**
 * May Flow spend video credits for this draft yet?
 * - mode off: storyboard never blocks (legacy behaviour, owner's choice).
 * - mode auto: every scene drawn and QC-passed (or owner-approved) unlocks.
 * - mode owner: additionally the owner must approve every scene.
 * A scene the owner asked to regenerate, or that QC rejected, always blocks
 * until redrawn — in every mode except off.
 */
export function storyboardGate(scenes: SceneGateState[], mode: StoryboardMode):
  { ok: true } | { ok: false; code: string; detail: string } {
  if (mode === 'off') return { ok: true };
  if (!scenes.length) return { ok: false, code: 'storyboard_pending', detail: 'Storyboard belum dibuat.' };
  const missing = SCENE_ORDER.filter(key => !scenes.some(scene => scene.key === key));
  if (missing.length) return { ok: false, code: 'storyboard_pending', detail: `Scene belum lengkap: ${missing.map(k => SCENE_PARTS[k]).join(', ')}.` };
  for (const scene of scenes) {
    if (scene.owner === 'regenerate')
      return { ok: false, code: 'storyboard_regenerate', detail: `Scene ${SCENE_PARTS[scene.key]} menunggu regenerate.` };
    if (scene.state !== 'ready')
      return { ok: false, code: 'storyboard_pending', detail: `Scene ${SCENE_PARTS[scene.key]} sedang digambar dan di-QC sistem otomatis.` };
    if (scene.qc === 'fix' && scene.owner !== 'approved')
      return { ok: false, code: 'storyboard_qc_fix', detail: `Scene ${SCENE_PARTS[scene.key]} gagal QC sistem berulang — perlu keputusan pemilik (produk beda foto/glitch).` };
    if (scene.qc !== 'pass' && scene.owner !== 'approved')
      return { ok: false, code: 'storyboard_qc_unverified', detail: `Scene ${SCENE_PARTS[scene.key]} belum terverifikasi QC sistem berulang — perlu keputusan pemilik.` };
    if (mode === 'owner' && scene.owner !== 'approved')
      return { ok: false, code: 'storyboard_owner_pending', detail: `Scene ${SCENE_PARTS[scene.key]} menunggu persetujuan pemilik.` };
  }
  return { ok: true };
}
