// STORYBOARD PER SCENE, before any Flow video credit is spent: every product
// draft gets one still image per grammar beat (Hook Close-Up Produk, Model
// Ngomong, Try On/Coba Produk, Detail Produk, CTA) plus its Flow thumbnail.
// The stills are drawn in Flow from the REAL product photo as reference
// (0 image credits), QC'd against that photo, and only then may the video
// render be claimed. Pure planning/prompt/gate logic lives here; storage,
// claiming and the Gemini call live in lib/storyboard-store.
import { coverDesign, coverHash, lockedCoverText } from './cover-art';
import { productEnvironment } from '../../connector/script-style.mjs';

export type StoryboardMode = 'auto' | 'owner' | 'off';
export type SceneKey = 'hook' | 'model' | 'tryon' | 'detail' | 'cta' | 'thumbnail';
export type SceneQc = 'pending' | 'pass' | 'fix' | 'unverified';
export type SceneOwner = 'pending' | 'approved' | 'regenerate';

// Automatic QC regenerations per scene before the owner is asked. This is a
// SEPARATE budget from Flow drawing failures: a scene whose Flow draws kept
// failing (or an old row exhausted under the shared counter) must still get
// its QC regenerations with the QC reason in the prompt, and only a product
// that keeps differing / a glitch that keeps repeating escalates.
export const STORYBOARD_QC_MAX_REGENERATIONS = 3;

// A verdict that could not verify the still is NOT proof the product
// differs: it must never burn the QC regeneration budget or escalate as
// "produk beda foto". The same still is simply QC'd again automatically.
const UNVERIFIED_REASON = /tidak terverifikasi|belum terverifikasi|tidak memberi verdict|verdict tidak jelas|tidak jelas|tidak bisa diverifikasi|too small to verify|cannot verify|unverif|terlalu kecil|detail[^,]*tidak terlihat|tidak terlihat jelas|kurang jelas|buram|blur/i;
export function isUnverifiedQcReason(reason: string | null | undefined): boolean {
  return !!reason && UNVERIFIED_REASON.test(reason);
}
export function classifyStoryboardVerdict(verdict: { ok: boolean; problems: string[] }):
  { qc: 'pass' | 'fix' | 'unverified'; problems: string[] } {
  if (verdict.ok) return { qc: 'pass', problems: [] };
  const proven = verdict.problems.filter(problem => !isUnverifiedQcReason(problem));
  return proven.length
    ? { qc: 'fix', problems: proven }
    : { qc: 'unverified', problems: verdict.problems.length ? verdict.problems : ['QC tidak memberi verdict jelas'] };
}

// Brief terkunci: hook -> try-on -> close-up bukti (key lama 'model') ->
// detail -> CTA, plus thumbnail krem arch dari frame hasil video.
export const SCENE_ORDER: SceneKey[] = ['hook', 'tryon', 'model', 'detail', 'cta', 'thumbnail'];
export const SCENE_PARTS: Record<SceneKey, string> = {
  hook: 'Hook — nama produk',
  model: 'Close-up bukti relevan',
  tryon: 'Try on / coba produk',
  detail: 'Detail produk',
  cta: 'CTA',
  thumbnail: 'Thumbnail krem arch',
};

// What each still must show, so QC can judge it against its own purpose and
// no two scenes may collapse into the same long shot of the model talking.
export const SCENE_SHOTS: Record<SceneKey, string> = {
  hook: 'hook in the exact active ASIKO background, medium waist-up framing (never a distant full-body long shot): presenter face and the product both large and clearly readable, product filling a large part of the frame, action already in progress. The product name is SPOKEN audio only — never written text, caption, label or overlay in the still (never standing still, never a logo-only macro)',
  model: 'relevant proof close-up: tight framing on product and hands, the proof action and its visible result happening in shot (never a logo, still fabric, packaging or face alone)',
  tryon: 'try-on/use shot with visibly different footage: presenter using/wearing the product in motion with an honest reaction, full product visible',
  detail: 'product detail back in the exact active ASIKO background at a different angle: material, stitching, fastening and finishing exactly as the reference photo, one fingertip tracing a real detail',
  cta: 'CTA back in the exact active ASIKO background: presenter smiling and pointing down toward the comment / yellow-cart area, product clearly visible',
  thumbnail: 'locked cream-arch cover frame: presenter and product fully visible in the lower panel, clean cream arch space above for the responsive product-name text, nothing covering model or product',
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
  'fingers, intact feet and head, no warped face, no garbled invented text. No captions, subtitles, labels, written product name or any overlay text in the image at all, and no text covering the face or chest-to-head ' +
  'of the subject, no watermark, never a black or blank frame. Vertical 9:16 composition.';

export function storyboardScenePlans(input: {
  seed: string; productName: string; title?: string; caption?: string; goal?: string;
  rows: { part: string; visual: string; line: string }[]; variant?: number;
  backgroundLook?: string; knowledge?: string;
}): StoryboardScenePlan[] {
  const environment = productEnvironment({ name: input.productName, knowledge: input.knowledge });
  const activeBackground = input.backgroundLook?.trim()
    ? `the exact active ASIKO background (${input.backgroundLook.trim()}), consistent room/layout/colours/light, only the camera angle changes`
    : 'the exact active ASIKO background location, consistent room/layout/colours/light, only the camera angle changes';
  const backgroundFor = (key: SceneKey) =>
    (key === 'tryon' || key === 'model') && environment.outdoor
      ? (key === 'tryon' ? environment.tryOnEn : environment.closeUpEn)
      : activeBackground;
  const variant = input.variant ?? 0;
  const rowFor = (key: SceneKey) => {
    const part = SCENE_PARTS[key].toLowerCase();
    return input.rows.find(row => row.part.toLowerCase() === part)
      ?? (key === 'model' ? input.rows.find(row => /close-up bukti|bukti/i.test(row.part)) : undefined)
      ?? (key === 'tryon' ? input.rows.find(row => /try on/i.test(row.part)) : undefined)
      ?? (key === 'detail' ? input.rows.find(row => /detail/i.test(row.part)) : undefined)
      ?? (key === 'cta' ? input.rows.find(row => /cta/i.test(row.part)) : undefined);
  };
  const coverText = lockedCoverText(input.title ?? input.productName);
  const hook = [...coverText.big, coverText.hook].join(' ');
  return SCENE_ORDER.map((key, sort) => {
    const row = rowFor(key);
    const look = sceneVariation(input.seed, key, variant);
    const visual = key === 'thumbnail'
      ? `Thumbnail krem arch terkunci: frame hasil video menempati panel bawah, model/produk utuh tidak tertutup teks; ` +
        `panel krem arch di atas untuk teks nama produk responsif "${hook}". Background panel: ${activeBackground}. Do not draw the text yourself.`
      : `${SCENE_SHOTS[key]}. Pose: ${look.pose}. Composition: ${look.composition}. Background: ${backgroundFor(key)}. ${row?.visual ? `Scene action: ${row.visual}` : ''}`;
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
    'Judge product identity from what is visibly readable at this framing: shape/silhouette, type/cut, colour and pattern. Fine detail that is simply not visible at this distance (stitching, small logo, fastening detail) is NOT a mismatch — reject only a clearly visible difference.',
    'The scene label names the spoken line: the product name is audio, so the ABSENCE of any written product name/caption in IMAGE 2 is correct and must never be a problem. Only text that is actually drawn and garbled counts.',
    'Reject (ok=false) when IMAGE 2 clearly shows any of:',
    '- product shape, silhouette, dimensions or size relative to hand/body different from IMAGE 1;',
    '- another colour, pattern/print, type/cut, logo/text placement, fastening or detail;',
    '- product duplicated, floating, spinning on its own, appearing/disappearing, switching hands, clipping through hand/body/surface, impossible grip or contact, deformed/extra/missing fingers or limbs, warped face, garbled invented text;',
    '- a black or blank still, or text/graphics covering the face or chest-to-head of the subject;',
    '- the product absent entirely;',
    '- the product is present but too small or blurry to verify: problem exactly "produk terlalu kecil untuk diverifikasi" (this is unverified, not a proven mismatch);',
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
  qcAttempts?: number; qcReason?: string | null;
  error?: string | null; machine?: string | null; attempts?: number;
  source?: string | null;
};

/** Last failure of a scene in owner words: mapped code, machine that
 * drew/failed it, and the bounded retry count — the gate must show the
 * diagnosis, not a bare "sedang digambar" while it loops (2026-12-21). */
export function sceneFailureText(scene: SceneGateState): string {
  const code = (scene.error ?? '').replace(/^(infra|flow|qc):/, '');
  const parts = [
    code ? `gagal terakhir: ${code}` : '',
    scene.machine ? `mesin ${scene.machine}` : '',
    typeof scene.attempts === 'number' && scene.attempts > 0
      ? `percobaan gambar ${scene.attempts} dari 3` : '',
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(' · ')})` : '';
}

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
      return { ok: false, code: 'storyboard_pending', detail: `Scene ${SCENE_PARTS[scene.key]} sedang digambar dan di-QC sistem otomatis${sceneFailureText(scene)} — dicoba lagi otomatis (akun Flow bergilir), kredit video belum dipakai.` };
    if (scene.qc === 'fix' && scene.owner !== 'approved') {
      // Still inside the automatic budget: the system redraws it with the
      // QC reason in the prompt — the owner is not the QC loop.
      if ((scene.qcAttempts ?? 0) < STORYBOARD_QC_MAX_REGENERATIONS)
        return { ok: false, code: 'storyboard_qc_regenerate', detail: `Scene ${SCENE_PARTS[scene.key]} gagal QC (${scene.qcReason ?? 'produk beda dengan foto'}) — digambar ulang otomatis dengan alasan QC itu, tanpa menunggu pemilik.` };
      return { ok: false, code: 'storyboard_qc_fix', detail: `Scene ${SCENE_PARTS[scene.key]} gagal QC sistem berulang sesudah ${STORYBOARD_QC_MAX_REGENERATIONS}× regenerate otomatis (alasan QC terakhir: ${scene.qcReason ?? 'produk beda dengan foto'})${sceneFailureText(scene)} — perlu keputusan pemilik (regenerate/perbaiki foto produk). Produk beda foto dan fallback komposit tidak pernah bisa disetujui masuk render.` };
    }
    if (scene.qc !== 'pass' && scene.owner !== 'approved')
      return { ok: false, code: 'storyboard_qc_unverified', detail: `Scene ${SCENE_PARTS[scene.key]} belum terverifikasi QC — QC sistem mencoba lagi otomatis pada gambar yang sama, tanpa menunggu pemilik dan tanpa memakai kredit video.` };
    if (mode === 'owner' && scene.owner !== 'approved')
      return { ok: false, code: 'storyboard_owner_pending', detail: `Scene ${SCENE_PARTS[scene.key]} menunggu persetujuan pemilik.` };
  }
  return { ok: true };
}

/** One bounded revival for scenes whose QC budget was exhausted under the
 * old Hook framing/QC contradiction (full-body shot vs "too small to
 * verify", 2026-12-24: every future Diana slot blocked on Scene Hook).
 * Keyed to this fix only: a scene revives once under it, then the normal
 * 3x budget and owner escalation apply again — never an endless loop and
 * never an approval of a differing product. */
export const STORYBOARD_QC_REVIVAL_ID = 'qc-hook-24des-v40';

/** Corrective drawing instruction for a QC reason, so a regeneration fixes
 * the actual cause instead of redrawing the same failing framing. */
export function qcFixHint(reason: string | null | undefined, key: SceneKey): string {
  const text = (reason ?? '').toLowerCase();
  const hints: string[] = [];
  if (/terlalu kecil|too small|buram|blur|tidak terlihat jelas|kurang jelas/.test(text))
    hints.push('move the camera much closer: medium waist-up framing, the product large in the foreground filling a large part of the frame, sharp and clearly readable');
  if (/teks|text|caption|tulisan|label|nama produk/.test(text))
    hints.push('draw NO text at all: no caption, subtitle, label, written product name or overlay anywhere in the image');
  if (/shot|framing|long shot|jauh|pose|berdiri/.test(text) || key === 'hook')
    hints.push('exact required framing for this scene, action already in progress, presenter face and product both clearly visible');
  if (/warna|color|colour|pola|pattern|bentuk|shape|ukuran|dimensi|logo|beda/.test(text))
    hints.push('product identical to the reference photo: same shape, dimensions, colour, pattern and logo placement, no redesign');
  return hints.length ? ` Corrective framing: ${hints.join('; ')}.` : '';
}
