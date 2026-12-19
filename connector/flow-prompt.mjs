// Builds the Flow scenes for a draft's brief. Pure functions: no I/O, so they can be tested on their own.
//
// Written from the Flow pilot's own playbook (src/playbook.ts), which is where the earlier version went wrong:
//  - "The film has to hook someone who is scrolling. Open in the middle of danger, a chase or an impossible image,
//     never on a character standing still, waking up or looking around."
//  - "Put every spoken line INSIDE the second-by-second timeline, at the moment it is said... A separate DIALOGUE
//     block lets the model choose the order, and it did: she tapped the lamp first, then said 'Watch this.'"
//  - "Give every clip ONE specific action with a beginning and an end... 'wandering' makes the model loop
//     aimless fidgeting for the whole clip."
// So every scene is a SECOND-BY-SECOND timeline, the hook line is spoken at 0.0 s, and each beat is one action
// with a start and an end.
//
// Directions are English (the pilot's schema calls `prompt` a "Full English prompt"); the film is Indonesian:
// every spoken line is Indonesian and in quotes. This module does NOT write the no-subtitles rule or the character
// lock: the pilot appends both to every scene.

import { beatAction, beatLine, commentAsk, ctaLineFor, greetingFor, hookLine, misfit, pick, productKind, shortCtaLine, shortCtaWithGreeting, valueLines, withGreeting, wornSlot } from "./product-lexicon.mjs";
import { NATURAL_HUMAN_RULES, scriptStyle, productEnvironment, lockedSceneLines, LOCKED_BRIEF_RULES } from "./script-style.mjs";

export const indonesianRule = 'Everyone speaks INDONESIAN (Bahasa Indonesia), with a natural Indonesian accent.';

// Credits per second for Omni 1.2 Flash at 720p, as the pilot's playbook quotes it: 3/s up to 10 s, then 6/s.
// This is only an ESTIMATE used to refuse a job the account cannot pay for. The real charge is what Flow quotes
// on the page (read by the pilot before anything is generated) and what it reports per scene afterwards.
export function flowCredits(seconds, resolution) {
  if (resolution === '360p') return Math.round(flowCredits(seconds, '720p') / 3);
  return seconds <= 10 ? seconds * 3 : 30 + (seconds - 10) * 6;
}

// Total lengths on offer, in seconds. Each is split into clips by what the script needs (see groupBeats).
// 8 s is the cheapest (24 credits at 720p): its three lines are each kept to at most four words and timed tightly
// (see TIGHT_SECONDS), so they are said in full with no dead air left between them.
export const videoDurations = [8, 10, 15, 20, 25, 30];
// Up to this length a video is timed tightly: the speech windows sit close together, because a short video has no
// room for silence (and silence is where a video model lets the presenter freeze).
const TIGHT_SECONDS = 10;
// The most words a line may have in a tightly timed video: 4 words take 1.8 s at 2.2 words a second.
const TIGHT_WORDS = 4;
// Clips that Flow can film: at least 3 s, at most 10 s.
export const minClipSeconds = 3;
export const maxClipSeconds = 10;
// The most clips one video is made of: 3 joins at most.
// Brief terkunci 2026-12-19: video pendek = 5 scene klip terpisah
// (hook, try-on, close-up bukti, detail, CTA), jadi batas klip 5.
export const maxClipsPerVideo = 5;
// Thumbnail krem arch dari frame hasil video dimasukkan ke awal video
// mentok 0,1 detik untuk pemilihan thumbnail TikTok (keputusan Cak).
export const thumbnailSeconds = 0.1;
// Tiap scene brief terkunci digenerate minimum 4 detik di Flow lalu
// dipotong ke durasi finalnya saat edit (10 detik -> 5 x 2 detik).
export const lockedSceneGenerateSeconds = 4;

// The cast. The speaker's gender follows the CHARACTER chosen on the AsKO profile, never a separate switch, so a
// video can never show a woman and sound like a man. `name` is the Flow character referenced in every scene;
// `she`/`he` wording is derived from it so every sentence agrees.
export const cast = {
  female: { name: 'AsKO Rani', label: 'Perempuan', subject: 'she', possessive: 'her', woman: 'woman', person: 'Indonesian woman in her late twenties' },
  male: { name: 'AsKO Bima', label: 'Laki-laki', subject: 'he', possessive: 'his', woman: 'man', person: 'Indonesian man in his early thirties' },
};
export function castFor(value) {
  if (value && typeof value === 'object' && 'name' in value) return value; // already a cast entry
  if (value === 'male' || value === cast.male.name) return cast.male;
  // A character that already exists in the Flow project (e.g. "AsKO Pilot Rani") is used by its own name; the
  // wording follows its gender, which the name alone cannot tell, so a female default is assumed unless "male"
  // or a known male name is given.
  if (typeof value === 'string' && value.trim() && value !== 'female' && value !== cast.female.name) {
    return { ...cast.female, name: value.trim() };
  }
  return cast.female;
}

// THE HOOK (0.0-2.0 s). It must land in the very first second, in picture AND in sound.
//  - Sound: the hook line is spoken at 0.0 s, before anything else.
//  - Picture: one specific action already in progress on the very first frame, with a start and an end.
//  - Never opens on a character standing still, looking around, or on camera movement alone.
const hookActions = {
  AFFILIATOR: (p, product) => `snaps ${p.subject === 'she' ? 'her' : 'his'} fingers and ${product} lands in ${p.possessive} open palm with a satisfying slap`,
  SELLER: (p, product) => `slams ${product} down onto the table toward the lens, hard enough to make the frame shake`,
  SERVICE: p => `claps ${p.possessive} hands together once, right up close to the lens, so the sound hits first`,
  UMKM_OFFLINE: (p, product) => `lifts ${product} straight up into the lens until it fills the frame`,
};
// Hook lines are short enough to say in about two seconds whatever the product is called: the name is cut to
// its two most telling words at most ("Kopi Susu Aren" -> "Kopi Aren") and the sentence around it stays minimal.
const shortName = product => {
  // Only real words: "AG - Jisoo Blazer" is "AG Jisoo", never "AG -".
  const parts = product.split(/\s+/).filter(part => /[\p{L}\p{N}]/u.test(part));
  if (!parts.length) return product;
  // Indonesian puts the head first ("Es Dawet Ayu" -> "Es Dawet", "Nasi Goreng Kampung" -> "Nasi Goreng").
  return parts.length > 2 ? parts.slice(0, 2).join(' ') : product;
};
// The kind of product (lib: product-lexicon) may bring its own hook: a drink is set down with ice rattling, not
// slammed. The hook LINE is picked per video (the draft is the seed) from several, so two videos, of the same
// product or not, rarely open with the same words.
// Clothing the presenter wears is never tossed into a palm or slammed on a table: it is shown off on the body.
function hook(persona, title, member, kind, seed, worn) {
  const product = title || 'produknya';
  const own = beatAction(kind, 'hook', { subjectCap: '', possessive: member.possessive }, product);
  const action = worn ? `does a quick half-turn toward the lens so the ${product} ${member.subject} is wearing swings and settles, ${member.possessive} hand sweeping down along it`
    : own && persona !== 'SERVICE' ? own : (hookActions[persona] ?? hookActions.SELLER)(member, product);
  const line = hookLine(kind, persona, shortName(product), seed);
  // The same action in Indonesian, for the storyboard Asiko shows.
  const visual = worn ? `Berputar setengah ke kamera, ${product} yang dipakai ikut berayun.`
    : own && persona !== 'SERVICE' ? `Aksi pembuka dengan ${product} sudah berjalan di frame pertama.`
    : (hookVisuals[persona] ?? hookVisuals.SELLER)(product);
  return { action, line, visual };
}
const hookVisuals = {
  AFFILIATOR: product => `Menjentikkan jari, ${product} mendarat di telapak tangan.`,
  SELLER: product => `${product} dihentakkan ke meja ke arah kamera.`,
  SERVICE: () => 'Menepuk tangan sekali tepat di depan kamera.',
  UMKM_OFFLINE: product => `${product} diangkat ke kamera sampai memenuhi layar.`,
};
// THE STORYBOARD Asiko shows for each video (Indonesian): the part of the video, what is seen, what is said.
const beatLabels = { hook: 'Hook — nama produk', relate: 'Relate / masalah penonton', proofBeat: 'Close-up bukti relevan', payoff: 'Model ngomong', reveal: 'Perkenalan', actOut: 'Bedah produk', tryIt: 'Try on / coba produk', spec: 'Spesifikasi',
  detail: 'Detail produk', tryDetail: 'Try on + detail produk', proof: 'Bukti', showcase: 'Pamer produk', cta: 'CTA' };
const beatVisuals = {
  payoff: 'Mengangkat {p} ke kamera, lalu tertawa kecil.',
  reveal: 'Memutar {p} perlahan sampai terlihat utuh, lalu berhenti menghadap kamera.',
  actOut: 'Membuka atau membedah {p}, isi atau bahannya ditunjukkan dari dekat.',
  tryIt: 'Memakai atau mencoba {p}, lalu bereaksi jujur.',
  spec: 'Menunjuk bagian-bagian {p} satu per satu dengan ujung jari.',
  detail: 'Jari menyusuri permukaan {p}, teksturnya terlihat dari dekat.',
  proof: 'Menimbang {p} di telapak tangan, lalu mengangguk puas.',
  showcase: 'Memamerkan {p} dengan dua tangan, berputar sekali, wajah jelas.',
  cta: 'Menatap kamera, menunjuk ke bawah layar, ditutup senyum hangat.',
};

// WHAT EACH LENGTH MUST SAY, in order. A beat is one action with a start and an end plus the line spoken
// at that moment. The clips are then cut from this list where the sentences end (see groupBeats), so the video
// always follows the durations written in the prompt and no line is cut off or talked over.
//   8-10 s: a fast, to-the-point hook, the payoff, the call to action. Nothing else.
//  15-20 s: a dynamic hook, then the product taken apart / tried out (mandatory for a physical product), then CTA.
//  25-30 s: full storytelling: hook, specification detail, a showcase, a strong call to action.
// Every product video uses the same five-shot grammar, compressed or expanded to fit:
// hook close-up -> model talking -> try-on/use -> product detail -> CTA. Short cuts keep
// try/detail as brief visual beats so an 8 s video is never one long talking shot.
const plans = {
  // RESTRUKTUR 10 DETIK (Cak, 2026-12-18): fungsi hook -> relate -> bukti
  // relevan -> satu CTA, empat beat bicara tanpa beat visual-only yang bikin
  // jeda. Style (pembuka/kamera/lokasi/bukti) dirotasi per sektor+slot di
  // script-style.mjs, jadi tiap konten beda style. 8 dtk: hook-bukti-CTA.
  // BRIEF TERKUNCI (Cak, 2026-12-19): 8/10 detik = 5 scene klip terpisah
  // hook -> try-on -> close-up bukti relevan -> detail -> CTA. Tiap scene
  // digenerate 4 detik lalu dipotong ke durasi finalnya saat edit.
  8: { name: 'Brief terkunci 5 scene', beats: ['hook', 'tryIt', 'proofBeat', 'detail', 'cta'],
    legacy: { name: 'Hook-bukti-CTA', beats: ['hook', 'proofBeat', 'cta'] } },
  10: { name: 'Brief terkunci 5 scene', beats: ['hook', 'tryIt', 'proofBeat', 'detail', 'cta'],
    legacy: { name: 'Hook-relate-bukti-CTA', beats: ['hook', 'relate', 'proofBeat', 'cta'] } },
  15: { name: '5 shot + bedah produk', beats: ['hook', 'payoff', 'tryIt', 'detail', 'cta'] },
  20: { name: '5 shot + bedah produk', beats: ['hook', 'payoff', 'actOut', 'tryIt', 'detail', 'cta'] },
  25: { name: 'Storytelling 5 shot lengkap', beats: ['hook', 'payoff', 'spec', 'tryIt', 'detail', 'showcase', 'cta'] },
  30: { name: 'Storytelling 5 shot lengkap', beats: ['hook', 'payoff', 'reveal', 'spec', 'tryIt', 'detail', 'actOut', 'showcase', 'cta'] },
};
// One camera technique per clip (the playbook: "one camera move per scene"), in order.
const techniquesByClip = ['handheld', 'lateral-track', 'crane-up', 'pull-back-reveal'];
// Every technique id is one the pilot accepts with no extra requirement of its own (no product photo, no
// first frame: either would compete with the character reference that keeps the face consistent). `top-down`
// is avoided on purpose, because pointing straight down hides the face.
const knownTechniques = ['handheld', 'lateral-track', 'static', 'pull-back-reveal', 'crane-up'];

// EACH BEAT: one specific action (start and end) plus the line spoken at that moment. `line` is Indonesian.
// `hold` lets a beat run longer; beats share the scene's seconds in proportion.
const beatLibrary = {
  hook: (c, product, h, _cta, _style, _env, locked) => locked
    ? ({ weight: 3, shot: 'hook', sayFirst: true, line: h.line,
        visual: `Hook di background aktif ASIKO: model/produk utuh terlihat, aksi sudah berjalan di frame pertama, VO menyebut nama produk.`,
        text: `SCENE 1 HOOK in the exact active ASIKO background location, full-body/medium framing with the presenter and ${product} fully visible head-to-toe (or the whole product clearly held), action already in full swing on the very first frame as ${c.subjectCap} ${h.action}; the product name is spoken immediately.` })
    : ({ weight: 3, shot: 'hook-close-up', text: `SHOT 1 HOOK CLOSE-UP: the camera starts tight on ${product} filling about 60% of the frame, its real shape and details readable, then pulls back just enough to reveal the presenter as ${c.subjectCap} ${h.action}, the action already in full swing on the very first frame.`, line: h.line, sayFirst: true }),
  relate: (c, product, _h, _cta, style) => ({ weight: 3, shot: 'relate', line: style.relate, visual: `Relate (${style.label}): masalah/target penonton jelas sambil produk dipakai/ditunjukkan bergerak, bukan model diam ngomong. Kamera: ${style.camera}.`, text: `SHOT RELATE: ${c.subjectCap} is already in motion in ${style.location}, the relatable problem or target viewer is clear from the action itself while ${product} is worn/used naturally; camera: ${style.camera}; ${c.subject} speaks while moving, eyes on the product, never a standing catalogue pose.` }),
  proofBeat: (c, product, _h, _cta, style, env) => ({ weight: 4, shot: 'proof-close-up', line: style.proof,
    visual: env ? env.closeUpId : style.proofId,
    text: `SCENE CLOSE-UP BUKTI RELEVAN, visibly different footage: ${env ? env.closeUpEn : style.proofEn}. ${style.proofEn} Tight framing on the product and hands; the proof action and its result happen in this shot, never a logo, still fabric, packaging or face alone.` }),
  payoff: (c, product) => ({ weight: 3, text: `${c.subjectCap} holds ${product} up to the lens and breaks into a short, genuine laugh.`, line: `Enak banget. Serius.` }),
  // The payoff of a physical product also SHOWS it: a close-up of the product itself (its material, texture,
  // stitching, label), then back to the face, all while the line is said.
  payoffCloseUp: (c, product, worn) => ({ weight: 3, shot: 'model-talking', line: `Enak banget. Serius.`, closeUp: true, visual: worn
    ? `Merapikan ${product} yang dipakai; kamera mendekat ke close-up kain, jahitan, dan detailnya sekitar 1 detik, lalu kembali ke wajah.`
    : `Mendekatkan ${product} ke kamera; close-up bahan, tekstur, dan detailnya sekitar 1 detik, lalu kembali ke wajah.`, text: worn
    ? `SHOT 2 MODEL TALKING: medium close-up, face and the worn ${product} both clear; ${c.subjectCap} speaks straight to the lens while smoothing the garment once, never standing still.`
    : `SHOT 2 MODEL TALKING: medium close-up, face clear and ${product} held naturally beside the face at true relative size; ${c.subjectCap} speaks straight to the lens with one purposeful gesture.` }),
  reveal: (c, product) => ({ weight: 3, text: `${c.subjectCap} turns ${product} over slowly so the whole of it is seen, then stops it dead facing the lens.`, line: `${product}, lihat ini.` }),
  actOut: (c, product) => ({ weight: 4, text: `${c.subjectCap} opens ${product}, takes it apart or squeezes it, and shows the inside or the result straight to the lens.`, line: `Bahannya begini, rapi semua.` }),
  tryIt: (c, product, _h, _cta, _style, env) => ({ weight: 4, shot: 'try-on',
    visual: env ? env.tryOnId : `Memakai atau mencoba ${product} bergerak, lalu bereaksi jujur.`,
    text: `SCENE TRY-ON / USE, visibly different footage and angle: ${env ? env.tryOnEn : `${c.subjectCap} actually uses/wears ${product} in the normal way`}; ${c.subjectCap} actually uses/wears ${product} in the normal way, correct body/product proportions, natural grip, whole product visible in motion, then an honest reaction.`,
    line: `Aku coba ya. Hmm, bagus!` }),
  spec: (c, product) => ({ weight: 4, text: `${c.subjectCap} points at one specific part of ${product} with ${c.possessive} fingertip, then at the next, naming each.`, line: `Ukurannya pas, tutupnya rapat.` }),
  tryDetail: (c, product) => ({ weight: 4, shot: 'try-on+detail', visualOnly: true, line: '', visual: `Mencoba/memakai ${product}, lalu cut ke close-up detailnya.`, text: `SHOT TRY-ON / USE then PRODUCT DETAIL: hard cut to ${c.subjectCap} actually uses/wears ${product} normally with correct proportions and natural grip; halfway through, hard cut to an extreme close-up insert of one real seam, texture, fastening or label, steady enough to verify shape, colour and logo placement.` }),
  detail: (c, product) => ({ weight: 4, shot: 'product-detail',
    visual: `Balik ke background aktif ASIKO, angle beda: detail ${product} dekat kamera, bahan/jahitan/kancing/finishing persis foto referensi.`,
    text: `SCENE PRODUCT DETAIL back in the exact active ASIKO background location at a different angle from the hook: extreme close-up insert of ${product}; ${c.subject} runs ${c.possessive} thumb along the surface, turns it slowly and one fingertip traces one real seam, texture, fastening or label without covering it, camera steady enough to verify shape, colour and logo placement exactly matching its reference photo.`,
    line: `Halus, nggak kasar.` }),
  proof: (c, product) => ({ weight: 3, text: `${c.subjectCap} weighs ${product} in ${c.possessive} palm and gives a small, satisfied nod.`, line: `Beratnya pas, solid.` }),
  showcase: (c, product) => ({ weight: 4, text: `${c.subjectCap} presents ${product} with both hands, turning it once, proud of it, face clearly in frame.`, line: `Ini dia, ${product}.` }),
  cta: (c, product, _h, cta) => ({ weight: 3, shot: 'cta', isCta: true,
    visual: `CTA di background aktif ASIKO: menatap kamera, produk jelas, menunjuk ke bawah layar, ditutup senyum hangat.`,
    text: `FINAL CTA SCENE back in the exact active ASIKO background location: clean medium close-up with ${product} clearly visible at true size; ${c.subjectCap} looks straight into the lens, points down at the bottom of the frame, and ends on a warm smile.`, line: cta }),
};


const wordCount = line => String(line ?? '').trim().split(/\s+/).filter(Boolean).length;
// Short lines (at most four words) for an 8 s video, used when the usual line is longer: varied per video too.
function shortLine(beat, product, cta, seed, spare) {
  if (beat.sayFirst) return pick([`Lagi cari ${shortName(product).split(' ')[0]}?`, `Kenapa beda?`, `Ternyata bisa gini!`, `Manfaatnya apa?`, `Stop scroll!`], seed, 'short-hook');
  if (beat.isCta) return shortCtaLine(cta, seed);
  return spare ?? pick(['Suka banget, serius!', 'Worth it, sumpah!', 'Cakep banget, kan?'], seed, 'short');
}
// A line fits a beat when it takes no longer to say than the beat's own line, or is at most four words: every
// plan has room for four words in each beat.
const fitsBeat = (line, beat) => speechSeconds(line) <= speechSeconds(beat.line) || wordCount(line) <= TIGHT_WORDS;
const englishInLine = line => /\b(the|and|with|this|that|please|click|check|below|here|your|says|speak)\b/i.test(line);
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const unquote = value => value.replace(/["“”]/g, '');
export const ctaLine = cta => (cta === 'WhatsApp' ? 'Chat WhatsApp di bawah.'
  : cta === 'Website' ? 'Info lengkap di website ya.'
  : cta === 'Lokasi outlet' ? 'Lokasi di bawah, mampir!'
  : cta === 'Reservasi' ? 'Reservasi lewat link bawah.'
  : 'Cek keranjang kuning ya.');

// Realism: concrete photographic language rather than adjectives like "realistic".
const realism = 'Shot on a full-frame cinema camera with a 35mm prime lens, f/2.0, true-to-life skin with visible pores and small imperfections, realistic hands with five fingers, natural imperfect lighting with soft shadows, subtle film grain, true-to-life colour, an everyday real location, documentary believability, not glossy, not a commercial render.';
const settingsByPersona = {
  AFFILIATOR: 'a plain home desk or kitchen table, daylight from a window, an ordinary middle-class Indonesian room',
  SELLER: 'a small real Indonesian shop or home kitchen, warm practical lights, everyday clutter that belongs there',
  SERVICE: 'a real Indonesian office or service counter in the late afternoon, people busy in the background',
  UMKM_OFFLINE: 'a genuine Indonesian neighbourhood storefront or warung, afternoon light, passing neighbours, lived-in details',
};
const moods = [
  [/tenang|lembut|pelan/i, 'calm and unhurried'],
  [/semangat|energik|seru|ceria/i, 'upbeat and lively'],
  [/mewah|eksklusif|elegan/i, 'elegant and low-key'],
  [/hangat|ramah|akrab/i, 'warm and friendly'],
];
// Speaking pace follows the kind of product: quick, plain talk for cheap everyday goods; slower, more assured
// talk for big or premium purchases; steady and clear for a service.
function paceFor(brief, product) {
  const text = `${product} ${brief.goal ?? ''} ${brief.category ?? ''}`.toLowerCase();
  if (/jasa|layanan|service|konsult|servis|perbaik|bantu/.test(text)) return 'steady and clear, like a trusted professional explaining something once';
  if (/mewah|premium|lua[r]?s|emas|berlian|mobil|rumah|iphone|laptop|kamera|high[- ]?end|eksklusif/.test(text)) return 'unhurried and assured, giving each point its weight';
  if (/tenang|lembut|pelan/i.test(brief.tone ?? '')) return 'calm and easy, never rushed';
  return 'quick and to the point, energetic but never shouting';
}

// A line is given as long as it needs at a comfortable 2.2 words a second (at least 1.5 s). It is never squeezed
// into a shorter space, which used to cut the end of a sentence off.
export function speechSeconds(line) {
  return line ? Math.max(1.2, line.trim().split(/\s+/).length / 2.2) : 0;
}

// How long a beat needs in total: its line, plus room for the action around it (half a second before the words
// start and half a second after they end) and at least 1.5 s so the action is readable. Rounded up to 0.5 s.
// A tightly timed video (8 s) gives exactly what the timeline uses instead: the line starts at 0.0 s in the first
// beat and 0.3 s into the others, a fifth of a second follows it, and the last beat keeps its silent half second.
function beatSeconds(beat, tight = false, index = 0, count = 1) {
  if (beat.visualOnly) return tight ? 1 : 1.5;
  const line = speechSeconds(beat.line);
  if (!tight) return Math.ceil(Math.max(1.5, line + 1) * 2) / 2;
  const before = index === 0 ? 0 : 0.15;
  const after = index === count - 1 ? 0.3 : 0.1;
  return Math.ceil(Math.max(1.5, before + line + after) * 2) / 2;
}

const beatNeeds = (beat, seconds) => ({ beat, seconds });

// Plans a whole video for exactly `seconds`: the time each beat gets, and the clips it is cut into.
// Every beat gets at least the time its line needs; the leftover goes to the beats by weight, so the hook stays
// short and the product beats get the room. Each clip is a whole number of seconds, as Flow requires.
// Returns null when the script cannot be said in that time, or when no cut into valid whole-second clips exists.
export function planVideo(beats, seconds, maxClips = maxClipsPerVideo) {
  // A tight video is one clip (at most 10 s), so the first and last beat of the video are those of the clip.
  const tight = seconds <= TIGHT_SECONDS;
  const needs = beats.map((beat, index) => beatSeconds(beat, tight, index, beats.length));
  const minimum = needs.reduce((a, b) => a + b, 0);
  if (minimum > seconds) return null;
  // Work in half seconds: needs are multiples of 0.5 and `seconds` is whole, so nothing is rounded away.
  const halves = spread(needs.map(need => need * 2), seconds * 2, beats.map(beat => beat.weight ?? 1));
  for (let count = 1; count <= (tight ? 1 : maxClips); count++) {
    for (const groups of cuttings(needs.length, count)) {
      const clips = wholeSecondClips(halves, groups, needs);
      if (clips) {
        return groups.map((group, index) => ({
          seconds: clips[index].reduce((a, b) => a + b, 0),
          beats: group.map(i => beatNeeds(beats[i], needs[i])),
          durations: clips[index],
        }));
      }
    }
  }
  return null;
}

// Gives every item its minimum, then hands out the spare half seconds one at a time, most weight first.
function spread(minimums, total, weights) {
  const halves = minimums.slice();
  const order = weights.map((weight, index) => [weight, index]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, index]) => index);
  for (let spare = total - halves.reduce((a, b) => a + b, 0), i = 0; spare > 0; spare--, i++) halves[order[i % order.length]]++;
  return halves;
}

// Every way to cut n items into `count` non-empty runs, in order.
function* cuttings(n, count) {
  if (count > n) return;
  const cuts = Array.from({ length: count - 1 }, (_, index) => index + 1);
  while (true) {
    const edges = [0, ...cuts, n];
    yield edges.slice(0, -1).map((from, index) => Array.from({ length: edges[index + 1] - from }, (_, i) => from + i));
    let i = cuts.length - 1;
    while (i >= 0 && cuts[i] === n - count + i + 1) i--;
    if (i < 0) return;
    cuts[i]++;
    for (let j = i + 1; j < cuts.length; j++) cuts[j] = cuts[j - 1] + 1;
  }
}

// Flow only takes whole seconds, so each clip's lengths are made whole. Where a clip's beats add up to a half
// second, its last beat takes the other half (it is the beat that runs to the end of the clip) and the half second
// comes from the first beat of the clip after it, which keeps at least the time its line needs.
// Returns the beat lengths per clip in seconds, or null when this cut cannot be made whole.
function wholeSecondClips(halves, groups, needs) {
  const parts = halves.slice();
  for (const [g, group] of groups.entries()) {
    if (group.reduce((a, index) => a + parts[index], 0) % 2 === 0) continue;
    if (g === groups.length - 1) return null;
    const last = group[group.length - 1];
    const taker = groups[g + 1][0];
    if (parts[taker] - 1 < needs[taker] * 2) return null;
    parts[last]++;
    parts[taker]--;
  }
  const lengths = groups.map(group => group.reduce((a, index) => a + parts[index], 0));
  if (lengths.some(length => length < minClipSeconds * 2 || length > maxClipSeconds * 2 || length % 2)) return null;
  return groups.map(group => group.map(index => parts[index] / 2));
}

// Turns a scene's beats into a SECOND-BY-SECOND timeline, with each line spoken at its own moment.
// The hook's line is pinned at 0.0 s and must come before any other movement. The last beat always runs to the
// very end of the clip, so no part of the clip is ever left without direction.
// Each line starts 0.3 s into its beat and finishes before the beat ends, so two lines never overlap and no
// sentence runs past the end of the clip.
// NO DEAD AIR. Where a beat has time left after its line, the prompt says what the presenter does with it, up to
// the next second mark: a model given silence with nothing to do lets the presenter freeze and stare, and the
// picture stops changing (seen in a real render). Each beat gets a different move, so the picture keeps changing.
const bridgeMoves = [
  'leans a little closer to the lens with a lively, changing expression',
  'turns slightly to the other side of the frame, gesturing with the free hand',
  'gives a small nod and an easy smile while the hands keep moving',
  'shifts the weight and tilts the head, still animated and engaged',
];
// When each line of a clip is said, as the timeline writes it: the server times the subtitles with it.
export function speechWindows(durations, beats) {
  let start = 0;
  return beats.flatMap((beat, index) => {
    const speechStart = Math.round((start + (index === 0 ? 0 : 0.15)) * 10) / 10;
    const speechEnd = Math.round((speechStart + speechSeconds(beat.line)) * 10) / 10;
    start += durations[index];
    return beat.line ? [{ start: speechStart, end: speechEnd, text: beat.line }] : [];
  });
}
function timeline(durations, beats, c) {
  let start = 0;
  return beats.map((beat, index) => {
    const end = start + durations[index];
    const speechStart = Math.round((start + (index === 0 ? 0 : 0.15)) * 10) / 10;
    const speechEnd = Math.round((speechStart + speechSeconds(beat.line)) * 10) / 10;
    const spoken = beat.line ? ` ${speechStart.toFixed(1)}-${speechEnd.toFixed(1)} s: ${c.subject} says in Indonesian, "${beat.line}"` : '';
    const first = beat.sayFirst ? ' This is the very first thing that happens, before any other movement.' : '';
    const last = index === beats.length - 1;
    const after = Math.round((end - speechEnd) * 10) / 10;
    const pointing = /points down at the bottom of the frame/.test(beat.text);
    const bridge = last && beat.line
      ? ` Right after the line, with no pause, ${c.subject} keeps moving up to the very last frame at ${end.toFixed(1)} s: ${pointing ? 'a small nod, the smile widening, the hand still pointing' : bridgeMoves[index % bridgeMoves.length]}, never frozen.`
      : beat.line && after >= 0.8 ? ` Right after the line, with no pause, ${c.subject} ${bridgeMoves[index % bridgeMoves.length]} until ${end.toFixed(1)} s, never frozen.` : !beat.line && !last ? ` with no pause, the action carries straight into the next shot, never frozen.` : '';
    const entry = `${start.toFixed(1)}-${end.toFixed(1)} s: ${beat.text}${first}${spoken}${bridge}`;
    start = end;
    return entry;
  }).join(' ');
}

// COLOURS ARE ABSOLUTE. A video model drifts a named colour toward its neighbour (purple becomes blue, a dark grey
// floor turns blue-violet), so every colour in the character's written look is pinned with what it must NOT become.
const COLOURS = [
  [/\b(ungu|purple|violet)\b/i, "purple (never blue, magenta or pink)"],
  [/\b(oranye|orange|jingga)\b/i, "orange (never red or yellow)"],
  [/\b(kuning|yellow)\b/i, "yellow (never orange or gold-brown)"],
  [/\b(merah|red)\b/i, "red (never orange or pink)"],
  [/\b(biru|blue)\b/i, "blue (never purple or teal)"],
  [/\b(hijau|green)\b/i, "green (never teal or olive-brown)"],
  [/\b(hitam|black)\b/i, "black (never dark grey or navy)"],
  [/\b(putih|white)\b/i, "white (never cream or grey)"],
  [/\b(abu-abu|abu|grey|gray)\b/i, "grey (never blue-grey)"],
  [/\b(coklat|cokelat|brown)\b/i, "brown (never orange or black)"],
  [/\b(pink|merah muda)\b/i, "pink (never red or purple)"],
  [/\b(krem|cream|beige)\b/i, "cream (never white or yellow)"],
  [/\b(navy|dongker)\b/i, "navy (never black or purple)"],
];
export function colourLocks(look) {
  const found = COLOURS.filter(([pattern]) => pattern.test(String(look ?? ""))).map(([, text]) => text);
  return found.length ? `colours are exact and never drift: ${found.join("; ")};` : "";
}
// The rules a model must not bend, written as one strong block of their own: a soft rule inside a sentence is the
// first thing a video model drops (e.g. "the boyfriend never appears" still let his shoulder fill the frame).
// `wears`: the part of the outfit a worn fashion product replaces (then only that part may differ from the reference).
// `characterImage` false: no reference image shows the presenter (they are described in words only), so the rules
// speak of the description and never point Flow at a reference image of a product or a place for the face.
// `characterImage` "FIRST"/"SECOND"/…: the presenter's own photo is that reference image (among the product and place).
export function criticalRules(look, extra = "", wears = "", characterImage = true) {
  if (typeof characterImage === "string") return ["CRITICAL, NON-NEGOTIABLE for the whole clip:",
    `the presenter's FACE is identical to the person in the ${characterImage} reference image (highest priority);`,
    wears ? `the presenter wears the product being sold as ${wears.replace("as described", `as in the ${characterImage} image`)}, and keeps every other part of that person's outfit, nothing else added or removed;`
      : "the presenter has the same hair or hijab, clothes and accessories as that person, nothing added or removed;",
    "no invented readable text: no captions, no words on signs or packaging (a logo or print that is part of the clothes stays as it is);",
    "no cartoon, CGI or plastic skin look; hands have five fingers.",
    "PRODUCT LOCK / ANTI-GLITCH: the product never morphs, melts, duplicates, floats, spins on its own, appears/disappears, switches hands without cause, clips through hands/body/surfaces, changes size between shots, or gains/loses parts; it is always clearly held or resting on a surface, grips and contact shadows obey real physics; hands, feet and head stay intact, no extra/missing fingers or limbs, no warped faces, no garbled text, and no text ever covers the face or chest-to-head of the subject.",
    extra].filter(Boolean).join(" ");
  return ["CRITICAL, NON-NEGOTIABLE for the whole clip:",
    characterImage ? "the presenter's FACE is identical to the reference (highest priority);" : "the presenter is the same person with the same face in every clip (highest priority);",
    wears ? `the presenter wears the product being sold as ${wears}, and keeps every other part of ${characterImage ? "the reference" : "the described"} outfit, nothing else added or removed;`
      : `the presenter has the same hair or hijab, clothes and accessories as ${characterImage ? "the reference and description" : "described"}, nothing added or removed;`,
    colourLocks(look),
    "no invented readable text: no captions, no words on signs or packaging that are not described (a logo or print that is part of the described clothes stays as it is);",
    "no cartoon, CGI or plastic skin look; hands have five fingers.",
    "PRODUCT LOCK / ANTI-GLITCH: the product never morphs, melts, duplicates, floats, spins on its own, appears/disappears, switches hands without cause, clips through hands/body/surfaces, changes size between shots, or gains/loses parts; it is always clearly held or resting on a surface, grips and contact shadows obey real physics; hands, feet and head stay intact, no extra/missing fingers or limbs, no warped faces, no garbled text, and no text ever covers the face or chest-to-head of the subject.",
    extra].filter(Boolean).join(" ");
}

// WHO is filmed. The FACE comes from the reference with the highest accuracy; the clothes are the reference's, the
// same in every clip, except a worn fashion product, which the presenter wears instead of that part of the outfit.
// `characterImage` false: the presenter is described in words only (no reference image shows them).
// `characterImage` "FIRST"/…: the presenter's photo is that reference image: nothing about them is written out.
function who(member, look, worn, product, productLook, characterImage = true) {
  if (typeof characterImage === 'string') return whoFromPhoto(member, worn, product, characterImage);
  if (!characterImage) return whoInWords(member, look, worn, product, productLook);
  const face = `The face must match the reference exactly: the same face shape, eyes, eyebrows, nose, lips, skin tone and age; this matters more than anything else in the shot.`;
  if (!look && !worn) return `Who: the same ${member.person} as the reference image, the only person on screen. ${face} ${indonesianRule}`;
  if (!worn) return `Who: one Indonesian ${member.woman}, exactly as described: ${look} ${face} The clothes are exactly those of the reference and the description, identical in every clip. The only person on screen. ${indonesianRule}`;
  return [`Who: one Indonesian ${member.woman}, the same person as the reference${look ? ' (' + look.replace(/[.\s]*$/, '') + ')' : ''}.`, face,
    `WARDROBE: in this video ${member.subject} WEARS ${product}, the product being sold, as ${worn.replaces}${productLook ? '; it looks like this: ' + productLook.replace(/[.\s]*$/, '') : ''}.`,
    productLook ? `The reference image only gives the face${worn.slot === 'full' ? '' : ' and the rest of the outfit'}: the ${worn.slot === 'full' ? 'clothes' : 'part replaced by the product'} in the reference are NOT worn; the product's colours, pattern and cut follow the description above, never the reference.` : '',
    `Everything else (${worn.slot === 'hijab' ? 'the rest of the outfit' : 'the hijab or hair, and the rest of the outfit'}) stays as in the reference.`,
    `The worn product is identical in every clip. The only person on screen. ${indonesianRule}`].filter(Boolean).join(' ');
}

// WHO is filmed when the presenter's own photo is attached: the person in that image, nothing described in words
// (a written look could disagree with the photo and pull the face away from it).
function whoFromPhoto(member, worn, product, nth) {
  const person = `Who: the presenter is exactly the person in the ${nth} reference image: the same face, face shape, eyes, nose, lips, skin tone, age and hair or hijab; this matters more than anything else in the shot.`;
  if (!worn) return `${person} The same clothes and accessories as in that image, identical in every clip. The only person on screen. ${indonesianRule}`;
  return [person, `WARDROBE: in this video ${member.subject} WEARS ${product}, the product being sold, as ${worn.replaces.replace('as described', `as in the ${nth} image`)}, instead of ${worn.slot === 'full' ? 'the clothes' : 'that part of the outfit'} in the ${nth} image.`,
    worn.slot === 'full' ? '' : `Everything else of the outfit stays as in the ${nth} image.`,
    `The worn product is identical in every clip. The only person on screen. ${indonesianRule}`].filter(Boolean).join(' ');
}

// WHO is filmed when no reference image shows the presenter: the written look only, the same face and clothes in
// every clip. Reference images (the product, the place) never give the presenter.
function whoInWords(member, look, worn, product, productLook) {
  const same = 'The same face, hair or hijab and clothes in every clip, the only person on screen.';
  if (!worn) return `Who: one Indonesian ${member.woman}${look ? ', exactly as described: ' + look : '.'} ${same} ${indonesianRule}`;
  return [`Who: one Indonesian ${member.woman}${look ? ', exactly as described: ' + look : '.'}`,
    `WARDROBE: in this video ${member.subject} WEARS ${product}, the product being sold, as ${worn.replaces}${productLook ? '; it looks like this: ' + productLook.replace(/[.\s]*$/, '') : ''}.`,
    `${worn.slot === 'full' ? 'Any other clothes in the description are NOT worn' : 'Everything else of the described outfit stays as described'}.`,
    `${same} The worn product is identical in every clip. ${indonesianRule}`].join(' ');
}

// The reference images given to Flow, in order, and what each one is for. Flow is told which image is which, so
// the product is copied from the product photo, the place from the background photo, and never the other way.
const ordinals = ['FIRST', 'SECOND', 'THIRD', 'FOURTH'];
// `characterPhoto`: the presenter's own photo (Karakter), first; it takes the place of a Flow character asset.
export function referenceImages({ character, characterPhoto, productPhoto, backgroundPhoto, firstFramePhoto }) {
  // Approved storyboard hook still first: Flow animates that exact frame
  // (image-to-video), then character/product/background keep consistency.
  return [firstFramePhoto, characterPhoto || (character ? `asset:${character}` : ''), productPhoto, backgroundPhoto].filter(Boolean);
}
function referenceLines(references, { characterPhoto, productPhoto, backgroundPhoto, firstFramePhoto, product, worn, characterImage }) {
  const nth = file => ordinals[references.indexOf(file)] ?? 'LAST';
  return [
    firstFramePhoto ? `FIRST FRAME: the ${nth(firstFramePhoto)} reference image is the approved storyboard hook still. The video starts from exactly that frame (image-to-video): same product, presenter, pose, background and light, then the action continues naturally from it. Never a black or blank first frame.` : '',
    characterPhoto ? `CHARACTER REFERENCE: the ${nth(characterPhoto)} reference image is the presenter. Only the person is taken from it (not the background in it).` : '',
    productPhoto ? `PRODUCT REFERENCE: the ${nth(productPhoto)} reference image is the real photo of ${product}. ${worn ? 'What the presenter wears' : 'The product shown'} must be exactly that product: identical shape, silhouette, dimensions and proportions relative to the hand/body, colours, pattern, print, logo/text placement, cut, fastenings and details as in that photo, in every clip; never another product, never enlarged, shrunk, stretched, duplicated or redesigned. Only the product is taken from it (not the person, pose or background in it).` : '',
    backgroundPhoto ? `LOCATION REFERENCE: the ${nth(backgroundPhoto)} reference image is the ACTIVE ASIKO BACKGROUND: hook, detail, CTA (and indoor try-on) are filmed in exactly that room/backdrop, furniture, colours and light, consistent across scenes with only the camera angle changing. Only the place is taken from it (never a person or product in it).` : '',
    !characterImage && references.length ? 'No reference image shows the presenter: the presenter is never a person, model or mannequin seen in a reference image.' : '',
  ].filter(Boolean).join(' ');
}

// The rule that keeps speech whole, added to every clip.
const speechRule = (c) => `${c.subjectCap} finishes every sentence before the clip ends, says one sentence at a time, never talks over another line, and is silent for the last half second of the clip (still moving, never frozen). No sentence is ever cut by a transition or clip join, and there is never a silent gap longer than 1 second while there is voice-over/dialogue.`;
// The rule that keeps the picture alive, added to every clip: no pause, no frozen presenter, no picture that stops
// changing. A real render showed the presenter standing still and silent with the same frame for seconds.
const motionRule = (c, product) => `CONTINUOUS MOTION, NO DEAD AIR: from the first frame to the last, ${c.subject} is always visibly doing something (speaking, handling ${product}, gesturing, leaning in, turning); never a pause, a frozen pose, a blank stare, a slow-motion moment or a still frame; between lines there is never a long silence and the action carries straight on; the camera keeps a gentle, steady movement for the whole clip, so the picture changes every second. Real motion only, never a still photo that only zooms; the very first frame is bright and readable, never black or blank, and the final frame is still moving, never a freeze.`;

// Affiliate adaptation of short-story video craft (Cak, 2026-12-17): only the
// parts that fit product selling. NOT adopted: 30-50 s story duration, story
// structure, story lip-sync/subtitle specifics. One video, one product, one
// message; hook at second 0 as a question, surprising fact or clear benefit;
// the visual changes every 3-5 s by ADDING short shots, never by stretching
// one shot; CTA is the final beat, at most about 2 s, from the comment/cart
// rotation; shot variety mixes close-up, medium, wide, detail, process/use,
// reaction and cutaway inserts so the model talking is never the only visual.
export const AFFILIATE_VIDEO_RULES = 'AFFILIATE VIDEO RULES: one video sells one product with one message, one problem, one main proof and one CTA only. Structure by function, never the same shot order every time: hook at second 0 (conflict, question or proof already happening, never a greeting or flat title), relate (the viewer problem/target is clear), relevant proof (every spoken claim is proven by the visual in the same beat; close-ups show an action and its result, never a logo/still fabric/face alone), then one CTA (checkout or comment). The visual visibly changes every 2-3 seconds in a 10-second video by adding short shots, never by stretching one shot or zooming a still, with no silent gap longer than 0.3 seconds. Facial expression matches the spoken line. The final CTA beat lasts at most about 2 seconds.';

export function buildScenes(brief, options = {}) {
  const duration = Number(options.duration ?? brief.duration);
  const plan = plans[duration];
  if (!plan) return { scenes: [], error: 'invalid_duration', duration };
  // Default render terkunci 360p (Cak, 2026-12-19): hemat kredit, bisa
  // jadi banyak konten. 720p hanya bila dipilih eksplisit.
  const resolution = options.resolution === '720p' ? '720p' : '360p';
  // WHO speaks is decided by the voice (the character chosen on the account's profile). `character` may only name
  // the Flow character to reference; it can never change the gender, so a male voice always reads as a man.
  const gender = options.voice === 'male' || brief.voice === 'male' ? 'male' : 'female';
  const base = cast[gender];
  const wantedName = typeof options.character === 'string' ? options.character.trim() : '';
  const member = wantedName && wantedName !== 'female' && wantedName !== 'male' ? { ...base, name: wantedName } : base;
  // Written look of a character made in Asiko (from a photo or by Gemini): it describes WHO to film.
  const lookText = typeof options.look === 'string' ? clean(options.look).slice(0, 500) : '';
  const look = lookText ? lookText.replace(/[.\s]*$/, '.') : '';
  // Written look of the profile's active background (Background konten): WHERE to film.
  const settingText = typeof options.setting === 'string' ? clean(options.setting).slice(0, 500) : '';
  const setting = settingText ? settingText.replace(/[.\s]*$/, '.') : '';
  const c = { ...member, subjectCap: member.subject[0].toUpperCase() + member.subject.slice(1) };
  const persona = Object.hasOwn(settingsByPersona, brief.persona) ? brief.persona : 'SELLER';
  const product = unquote(clean(brief.title)).slice(0, 80) || 'produknya';
  const goal = unquote(clean(brief.goal)).slice(0, 200);
  const audience = unquote(clean(brief.audience)).slice(0, 160);
  const restrictions = unquote(clean(brief.restrictions)).slice(0, 300);
  const repairNote = unquote(clean(options.repairNote ?? brief.repairNote)).slice(0, 600);
  const mood = moods.find(([pattern]) => pattern.test(brief.tone ?? ''))?.[1] ?? 'natural and grounded';
  const pace = paceFor(brief, product);
  // WHAT IS SOLD decides the words: a drink is "seger" and drunk, food is "enak" and eaten, a service is "rapi"
  // (connector/product-lexicon.mjs). The server sends the kind; an older server's brief is read here.
  const kind = typeof brief.kind === 'string' && brief.kind ? brief.kind : productKind({ persona: brief.persona,
    category: brief.category ?? brief.product?.category, name: brief.product?.name ?? brief.title, knowledge: brief.product?.knowledge });
  const seed = String(brief.seed ?? product);
  // FASHION THAT IS WORN: the presenter wears the product being sold, in place of that part of the reference outfit.
  const worn = wornSlot(kind, brief.product?.name ?? product, brief.product?.knowledge);
  const style = scriptStyle({ kind, name: brief.product?.name ?? product, knowledge: brief.product?.knowledge, seed });
  const environment = productEnvironment({ kind, name: brief.product?.name ?? product, knowledge: brief.product?.knowledge });
  const physical = !['jasa', 'pendidikan', 'hospitality', 'hiburan'].includes(kind) && persona !== 'SERVICE';
  // Brief terkunci berlaku format pendek produk fisik (8/10 detik).
  const locked = duration <= 10 && physical;
  const h = hook(persona, product, member, kind, seed, worn);
  if (!locked && duration <= 10 && persona !== 'SERVICE') { h.line = style.hook; h.visual = `Hook ${style.label}: ${style.opening}; aksi sudah berjalan di frame pertama. ${style.proofId}`; }
  const cta = brief.commentAsk === false && (!brief.cta || brief.cta === 'Keranjang kuning') ? ctaLine(brief.cta) : ctaLineFor(kind, brief.cta, seed) ?? ctaLine(brief.cta);
  // WHAT THE PRODUCT IS WORTH, from its own name and description (the material, a feature): said in the payoff
  // (or the first product beat) and one more beat at most, starting at a different fact for each video, so the
  // angle's own lines still get their turn. Only facts the seller wrote.
  const facts = valueLines(brief.product?.name ?? product, brief.product?.knowledge).filter(line => !misfit(line, kind));
  const start = facts.length ? Number.parseInt(pick(facts.map((_, i) => String(i)), seed, 'fact'), 10) : 0;
  const factQueue = facts.slice(start).concat(facts.slice(0, start)).slice(0, 2);
  const lockedLines = locked ? lockedSceneLines({ style, productName: brief.product?.name ?? product,
    ctaLine: brief.commentAsk === false ? ctaLine(brief.cta) : shortCtaLine(brief.cta, seed),
    maxWords: duration <= 8 ? 3 : 4 }) : null;
  if (locked) { h.line = lockedLines.hook; h.visual = `Hook di background aktif ASIKO, model/produk utuh, VO menyebut nama produk: "${lockedLines.hook}"`; }
  const activePlan = locked || !plan.legacy ? plan : plan.legacy;
  const beats = activePlan.beats.map(name => {
    const made = name === 'payoff' && physical ? beatLibrary.payoffCloseUp(c, product, worn) : beatLibrary[name](c, product, h, cta, style, environment, locked);
    // Worn clothing is revealed on the body: the presenter turns, the garment is not turned over in the hands.
    const wornReveal = (name === 'reveal' || name === 'tryIt') && worn;
    const visual = name === 'hook' ? h.visual : wornReveal ? `Berputar pelan di tempat sampai ${product} yang dipakai terlihat utuh, lalu close-up detailnya.`
      : made.visual ?? `${(beatVisuals[name] ?? '').replaceAll('{p}', product)}${name === 'reveal' && physical ? ' Lalu close-up detailnya.' : ''}`;
    const beat = { ...made, label: name === 'hook' && !locked ? 'Hook close-up produk' : beatLabels[name] ?? name, visual };
    if (locked) {
      const line = name === 'hook' ? lockedLines.hook : name === 'tryIt' ? lockedLines.tryOn
        : name === 'proofBeat' ? lockedLines.proof : name === 'detail' ? lockedLines.detail : lockedLines.cta;
      const backgroundMode = (name === 'tryIt' || name === 'proofBeat') && environment.outdoor ? 'outdoor' : 'active-background';
      return { ...beat, name, line, backgroundMode, visual: name === 'hook' ? h.visual : made.visual ?? visual };
    }
    if (beat.visualOnly || (duration <= 10 && (name === 'tryIt' || name === 'detail')) || (duration === 15 && (name === 'reveal' || name === 'detail'))) return { ...beat, line: '', visualOnly: true, ...(wornReveal ? { text: `SHOT TRY-ON / USE: ${c.subjectCap} turns slowly on the spot so the whole ${product} ${c.subject} is wearing is seen from the front and the side, then stops facing the lens. Then SHOT PRODUCT DETAIL: the camera pushes in to an extreme close-up insert of its fabric and details for a moment.` } : {}) };
    if (name === 'hook' || name === 'cta') return beat;
    const fact = ['payoff', 'spec', 'detail', 'proof', 'actOut', 'tryIt', 'relate'].includes(name) ? factQueue.shift() : undefined;
    // Relate mengucapkan fakta produk bila ada (visualnya tetap membuktikan),
    // bukti visual tidak pernah diganti fakta generik.
    const line = name === 'proofBeat' ? beat.line : name === 'relate' ? fact ?? beat.line : fact ?? beatLine(kind, name, product, seed);
    // The reveal ends on a close-up of the product's details, so every length shows the product up close.
    const text = name === 'payoff' || name === 'detail' || name === 'relate' || name === 'proofBeat' ? undefined
      : wornReveal ? `SHOT TRY-ON / USE: ${c.subjectCap} turns slowly on the spot so the whole ${product} ${c.subject} is wearing is seen from the front and the side, then stops facing the lens. Then SHOT PRODUCT DETAIL: the camera pushes in to an extreme close-up insert of its fabric and details for a moment.`
      : name === 'reveal' && physical ? `${beat.text} The camera then pushes in to a close-up of its details (material, texture, finish) for a moment.` : beatAction(kind, name, c, product);
    // A line for this kind never takes longer to say than the beat has room for, so every plan still fits.
    return { ...beat, ...(text ? { text } : {}), ...(line && fitsBeat(line, beat) ? { line } : {}), ...(fact ? { fact: true } : {}) };
  });
  // Creative direction from the AI copywriter (optional): the Indonesian lines it wrote replace the generic
  // ones, beat by beat, so the film talks about THIS product. The timeline, cuts and speech windows stay ours.
  const direction = brief.direction && typeof brief.direction === 'object' ? brief.direction : null;
  const aiLines = direction && Array.isArray(direction.lines) ? direction.lines.map(line => clean(String(line ?? '')).slice(0, 160)).filter(Boolean) : [];
  const aiProduct = direction && typeof direction.product_notes === 'string' ? unquote(clean(direction.product_notes)).slice(0, 300) : '';
  // What the product looks like, read from its first photo in Menu Produk (the photo itself never reaches Flow).
  const productLook = clean(brief.product?.look).slice(0, 400);
  const productPhoto = typeof brief.productReference === 'string' && brief.productReference.trim() ? brief.productReference.trim() : '';
  // The photo of the profile's active background (Background konten), saved on the connector machine.
  const backgroundPhoto = typeof brief.backgroundReference === 'string' && brief.backgroundReference.trim() ? brief.backgroundReference.trim() : '';
  // The Flow character asset is referenced unless the renderer turns it off (production: the asset picker is not
  // reliable in every project, so the presenter is described in words and only the photos are references).
  // The presenter's own photo (the active character in Karakter, saved on the connector machine) is the first
  // reference when there is one: then the face, the product and the place all come from photos, and the prompt only
  // says what happens in the video, never what the photos already show.
  const characterPhoto = typeof brief.characterReference === 'string' && brief.characterReference.trim() ? brief.characterReference.trim() : '';
  const firstFramePhoto = typeof brief.firstFrameReference === 'string' && brief.firstFrameReference.trim() ? brief.firstFrameReference.trim() : '';
  const characterDirection = clean(brief.characterDirection).slice(0, 400);
  const references = referenceImages({ character: options.characterAsset !== false ? member.name : '', characterPhoto, productPhoto, backgroundPhoto, firstFramePhoto });
  const characterImage = characterPhoto ? ordinals[references.indexOf(characterPhoto)] : options.characterAsset !== false;
  // What a photo shows is not written out as well: words that disagree with the photo pull the video away from it.
  const shownLook = characterPhoto ? '' : look;
  const shownProduct = productPhoto ? '' : productLook;
  // From 15 s the call to action asks for a comment itself (below), so a writer's line that asks too is not used.
  const ask = brief.commentAsk !== false && duration >= 15 && !/\bkomen(tar)?\b/i.test(cta) ? commentAsk(brief.product?.name ?? product, brief.product?.knowledge, seed) : undefined;
  const usedLines = new Set(ask ? aiLines.filter(line => /\bkomen/i.test(line)) : []);
  const aiLine = () => {
    const next = aiLines.find(line => !usedLines.has(line));
    if (next === undefined) return null;
    usedLines.add(next);
    return next;
  };
  const directed = locked ? beats : beats.map(beat => {
    // The hook line is tuned to the product name and the call to action to the link: both stay as written. A beat
    // that says one of the product's own facts keeps it: that is the value the video must get across.
    if (beat.sayFirst || beat.isCta || beat.fact || beat.visualOnly) return beat;
    const line = aiLine();
    // Only a line that fits in the beat's own speech window is used, so the tested timeline never breaks; a line
    // with a word that does not fit the product (a drink called "bagus") is not used either.
    return line && !englishInLine(line) && !misfit(line, kind) && fitsBeat(line, beat) ? { ...beat, line } : beat;
  });
  const tight = duration <= TIGHT_SECONDS;
  // THE CALL TO ACTION names the viewer as the market does ("Bun", "Kak", "Guys"; Produksi akun can choose or turn it
  // off) and, from 15 s, asks for a comment. Each is dropped again when the plan has no room for it.
  const greeting = greetingFor({ greeting: brief.greeting, kind, name: brief.product?.name ?? product, knowledge: brief.product?.knowledge, audience: brief.audience }, seed);
  const ctaOptions = tight
    ? [brief.commentAsk === false ? ctaLine(brief.cta) : shortCtaLine(brief.cta, seed), { WhatsApp: 'Chat WhatsApp ya!', Website: 'Cek website ya!', 'Lokasi outlet': 'Mampir outlet ya!', Reservasi: 'Reservasi link bawah!' }[brief.cta] ?? 'Cek link bawah!', cta]
    : [greeting && ask ? `${withGreeting(cta, greeting)} ${ask}` : undefined, greeting && ask ? `${shortCtaWithGreeting(brief.cta, greeting, seed)} ${ask}` : undefined,
      ask ? `${cta} ${ask}` : undefined, greeting ? withGreeting(cta, greeting) : undefined, cta,
      // A long rotated CTA must never make the whole plan invalid: the
      // same variant in short form, then the classic cart line.
      shortCtaLine(brief.cta, seed), ctaLine(brief.cta)];
  // An 8 s video says each line in at most four words, so all three are said in full: a longer line is swapped
  // for a short one that says the same thing.
  const fitWords = duration <= 8 ? 5 : 6;
  const fit = list => tight ? list.map(beat => beat.visualOnly || wordCount(beat.line) <= fitWords ? beat
    : { ...beat, line: shortLine(beat, product, brief.cta, seed, facts.find(line => wordCount(line) <= 3)) }) : list;
  // Where the clips are cut follows from the script: every beat gets the time its line needs.
  let clips = null;
  if (locked) {
    // Tiap scene klip Flow sendiri: generate 4 detik (minimum Flow),
    // final dipotong saat edit. Kredit mengikuti durasi generate.
    const finals = duration === 10 ? [2, 2, 2, 2, 2] : [2, 1.5, 1.5, 1.5, 1.5];
    clips = directed.map((beat, index) => ({ seconds: lockedSceneGenerateSeconds, finalSeconds: finals[index],
      beats: [{ beat, seconds: finals[index] }], durations: [finals[index]] }));
  } else {
    for (const option of ctaOptions.filter(Boolean)) {
      clips = planVideo(fit(directed.map(beat => beat.isCta ? { ...beat, line: option } : beat)), duration);
      if (clips) break;
    }
  }
  if (!clips) return { scenes: [], error: 'invalid_duration', duration };

  const scenes = clips.map((clip, clipIndex) => {
    // planVideo was run on `directed`, so each entry already holds the beat (with its AI line) to play.
    const clipBeats = clip.beats.map(entry => entry.beat);
    const sceneBeat = locked ? clipBeats[0] : null;
    const outdoorScene = sceneBeat?.backgroundMode === 'outdoor';
    // Referensi per scene (brief terkunci): first-frame storyboard hanya
    // scene hook; background aktif hanya scene indoor — scene outdoor
    // tidak menerima referensi ruangan indoor agar tidak dibangun ulang.
    const sceneReferences = locked ? referenceImages({
      character: options.characterAsset !== false ? member.name : '', characterPhoto, productPhoto,
      backgroundPhoto: outdoorScene ? '' : backgroundPhoto,
      firstFramePhoto: clipIndex === 0 ? firstFramePhoto : '',
    }) : references;
    const sceneCharacterImage = characterPhoto ? ordinals[sceneReferences.indexOf(characterPhoto)] : options.characterAsset !== false;
    const finalSeconds = clip.finalSeconds ?? clip.seconds;
    return {
      type: 'video', model: 'Omni 1.2 Flash', aspect_ratio: '9:16', resolution, duration: clip.seconds, variants: 1,
      ...(locked ? { finalDuration: finalSeconds, trimSeconds: finalSeconds,
        part: sceneBeat.name, backgroundMode: sceneBeat.backgroundMode } : {}),
      ...(sceneReferences.length ? { reference_images: sceneReferences } : {}),
      technique: techniquesByClip[clipIndex % techniquesByClip.length],
      on_screen_text: false,
      prompt: [
        `Scene ${clipIndex + 1} of ${clips.length}. Fast-cut vertical product film, never one long static talking shot; every timeline beat is a visibly different framing/angle with a clean cut or decisive camera move, while action and speech stay continuous.`,
        'SECOND-BY-SECOND TIMELINE, in exactly this order:', timeline(clip.durations, clipBeats, c),
        who(member, shownLook, worn, product, productPhoto ? '' : productLook || aiProduct || clean(brief.product?.knowledge).slice(0, 240), sceneCharacterImage),
        referenceLines(sceneReferences, { characterPhoto, productPhoto,
          backgroundPhoto: outdoorScene ? '' : backgroundPhoto,
          firstFramePhoto: locked && clipIndex > 0 ? '' : firstFramePhoto, product, worn, characterImage: sceneCharacterImage }),
        outdoorScene ? 'OUTDOOR SCENE: this scene is filmed outdoors exactly as the timeline describes; there is deliberately no indoor location reference for it, so never rebuild any indoor room, closet or backdrop here.' : '',
        characterDirection,
        // A product that is held or shown (not worn) looks like its photo in Menu Produk, in every clip.
        !worn && shownProduct ? `THE PRODUCT: ${product} looks exactly like this, the same in every clip: ${productLook.replace(/[.\s]*$/, '')}. Its colours, shape and pattern never change and are never swapped for another product.` : '',
        criticalRules(worn ? '' : shownLook, productPhoto ? "the product being sold looks exactly like its photo, never like other clothes or products;"
          : productLook ? `the product being sold has exactly the colours and pattern described for it, never the colours of ${characterImage ? "the reference image's clothes" : 'other clothes'};` : '', worn ? worn.replaces : '', sceneCharacterImage),
        `Voice: ${member.subject === 'she' ? 'a woman' : 'a man'} speaking Indonesian, ${pace}.`,
        `Location: ${outdoorScene ? 'outdoors as described in the timeline (adaptive try-on/proof location for this product).'
          : backgroundPhoto ? 'exactly the active ASIKO background in the location reference image, consistent with the other indoor scenes; only the camera angle changes.'
          : setting ? setting + ' This is the active ASIKO background: keep it consistent across hook, detail and CTA; only the camera angle changes.'
          : duration <= 10 ? 'the active ASIKO background location, consistent across hook, detail and CTA; only the camera angle changes.'
          : settingsByPersona[persona] + '.'} Mood: ${mood}.`, realism,
        `Sound: ${member.possessive} real voice and the real sound of the action (the slap, the click, the pour), no music, no narrator.`,
        AFFILIATE_VIDEO_RULES, NATURAL_HUMAN_RULES, locked ? LOCKED_BRIEF_RULES : '',
        locked ? `TRIM RULE: this scene is generated ${clip.seconds} seconds but only the first ${finalSeconds} seconds are used in the edit; the spoken line and the main action must be complete inside the first ${finalSeconds} seconds, then the same action continues naturally to the end of the clip.` : '',
        `SCRIPT STYLE (${style.sector}/${style.id} ${style.label}): opening = ${style.opening}; camera = ${style.camera}; ${locked ? 'location follows the locked background rule above, not a style location' : 'location = ' + style.location}; natural cues: ${style.natural}. This style is specific to this content; do not fall back to a generic talking-head catalogue shot.`,
        speechRule(c),
        motionRule(c, product),
        clipIndex === 0 && goal ? `What this must get across: ${goal}.` : '',
        clipIndex === 0 && aiProduct ? `Product facts to show, never to invent beyond: ${aiProduct}.` : '',
        audience ? `Made for ${audience}.` : '',
        restrictions ? `Hard limits: ${restrictions}.` : '',
        repairNote ? `REPAIR REGENERATION: the previous render was held by QC for this reason: ${repairNote} Fix exactly that in this render: the product must match its reference photo in shape, dimensions/proportions, colour, pattern, logo/text placement and details in every shot, with a clear hook close-up, try-on/use shot, extreme product-detail close-up and CTA; no morphing, floating, spinning on its own, appearing/disappearing, switching hands, clipping, extra/missing fingers or limbs, warped face or garbled text; first frame bright, never black, final frame moving, never frozen.` : '',
      ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
    };
  });

  // The spoken lines of every clip with their planned moment (for the optional subtitles).
  const speech = clips.map(clip => speechWindows(clip.durations, clip.beats.map(entry => entry.beat)));
  // The storyboard of exactly this script: part, clip, seconds, what is seen (Indonesian), what is said.
  const storyboard = [];
  let offset = 0;
  for (const [clipIndex, clip] of clips.entries()) {
    let at = offset;
    for (const [index, entry] of clip.beats.entries()) {
      storyboard.push({ part: entry.beat.label, clip: clipIndex + 1, start: at, end: at + clip.durations[index], visual: entry.beat.visual, line: entry.beat.line });
      at += clip.durations[index];
    }
    offset += clip.finalSeconds ?? clip.seconds;
  }
  return { scenes, speech, storyboard, duration, plan: activePlan.name, lockedBrief: locked,
    environment: { mode: environment.mode, outdoor: environment.outdoor },
    thumbnailSeconds, style: { id: style.id, label: style.label, sector: style.sector, opening: style.opening, camera: style.camera, location: style.location }, character: member.name, voice: member.label, hookLine: storyboard[0]?.line || h.line, clips: scenes.length,
    estimatedCredits: scenes.reduce((sum, scene) => sum + flowCredits(scene.duration, resolution), 0) };
}

