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

export const indonesianRule = 'Everyone speaks INDONESIAN (Bahasa Indonesia), with a natural Indonesian accent.';

// Credits per second for Omni 1.2 Flash at 720p, as the pilot's playbook quotes it: 3/s up to 10 s, then 6/s.
// This is only an ESTIMATE used to refuse a job the account cannot pay for. The real charge is what Flow quotes
// on the page (read by the pilot before anything is generated) and what it reports per scene afterwards.
export function flowCredits(seconds, resolution) {
  if (resolution === '360p') return Math.round(flowCredits(seconds, '720p') / 3);
  return seconds <= 10 ? seconds * 3 : 30 + (seconds - 10) * 6;
}

// Total lengths on offer, in seconds. Each is split into clips by what the script needs (see groupBeats).
export const videoDurations = [10, 15, 20, 25, 30];
// Clips that Flow can film: at least 3 s, at most 10 s.
export const minClipSeconds = 3;
export const maxClipSeconds = 10;
// The most clips one video is made of: 3 joins at most.
export const maxClipsPerVideo = 4;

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
  const parts = product.split(/\s+/);
  return parts.length > 2 ? parts.slice(0, 1).concat(parts.slice(-1)).join(' ') : product;
};
const hookLines = {
  AFFILIATOR: name => `Tunggu! ${shortName(name)} beda.`,
  SELLER: name => `Ini ${shortName(name)}. Dengerin!`,
  SERVICE: () => 'Bantu kamu, sekarang.',
  UMKM_OFFLINE: name => `${shortName(name)}? Baru buka!`,
};
function hook(persona, title, member) {
  const product = title || 'produknya';
  const action = (hookActions[persona] ?? hookActions.SELLER)(member, product);
  const line = (hookLines[persona] ?? hookLines.SELLER)(product);
  return { action, line };
}

// WHAT EACH LENGTH MUST SAY, in order. A beat is one action with a start and an end plus the line spoken
// at that moment. The clips are then cut from this list where the sentences end (see groupBeats), so the video
// always follows the durations written in the prompt and no line is cut off or talked over.
//   8-10 s: a fast, to-the-point hook, the payoff, the call to action. Nothing else.
//  15-20 s: a dynamic hook, then the product taken apart / tried out (mandatory for a physical product), then CTA.
//  25-30 s: full storytelling: hook, specification detail, a showcase, a strong call to action.
const plans = {
  8: { name: 'Cepat & langsung', beats: ['hook', 'payoff', 'cta'] },
  10: { name: 'Cepat & langsung', beats: ['hook', 'payoff', 'cta'] },
  15: { name: 'Hook dinamis + bedah produk', beats: ['hook', 'reveal', 'tryIt', 'cta'] },
  20: { name: 'Hook dinamis + bedah produk', beats: ['hook', 'reveal', 'actOut', 'tryIt', 'cta'] },
  25: { name: 'Storytelling lengkap', beats: ['hook', 'reveal', 'spec', 'detail', 'showcase', 'cta'] },
  30: { name: 'Storytelling lengkap', beats: ['hook', 'reveal', 'spec', 'detail', 'proof', 'showcase', 'actOut', 'cta'] },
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
  hook: (c, product, h) => ({ weight: 3, text: `${c.subjectCap} ${h.action}, the action already in full swing on the very first frame.`, line: h.line, sayFirst: true }),
  payoff: (c, product) => ({ weight: 3, text: `${c.subjectCap} holds ${product} up to the lens and breaks into a short, genuine laugh.`, line: `Enak banget. Serius.` }),
  reveal: (c, product) => ({ weight: 3, text: `${c.subjectCap} turns ${product} over slowly so the whole of it is seen, then stops it dead facing the lens.`, line: `${product}, lihat ini.` }),
  actOut: (c, product) => ({ weight: 4, text: `${c.subjectCap} opens ${product}, takes it apart or squeezes it, and shows the inside or the result straight to the lens.`, line: `Bahannya begini, rapi semua.` }),
  tryIt: (c, product) => ({ weight: 4, text: `${c.subjectCap} actually uses ${product} on ${c.possessive} self or on the table, and reacts honestly to the result.`, line: `Aku coba ya. Hmm, bagus!` }),
  spec: (c, product) => ({ weight: 4, text: `${c.subjectCap} points at one specific part of ${product} with ${c.possessive} fingertip, then at the next, naming each.`, line: `Ukurannya pas, tutupnya rapat.` }),
  detail: (c, product) => ({ weight: 4, text: `${c.subjectCap} runs ${c.possessive} thumb along the surface of ${product} so the texture and finish are seen up close.`, line: `Halus, nggak kasar.` }),
  proof: (c, product) => ({ weight: 3, text: `${c.subjectCap} weighs ${product} in ${c.possessive} palm and gives a small, satisfied nod.`, line: `Beratnya pas, solid.` }),
  showcase: (c, product) => ({ weight: 4, text: `${c.subjectCap} presents ${product} with both hands, turning it once, proud of it, face clearly in frame.`, line: `Ini dia, ${product}.` }),
  cta: (c, product, _h, cta) => ({ weight: 3, text: `${c.subjectCap} looks straight into the lens, points down at the bottom of the frame, and ends on a warm smile.`, line: cta }),
};


const englishInLine = line => /\b(the|and|with|this|that|please|click|check|below|here|your|says|speak)\b/i.test(line);
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const unquote = value => value.replace(/["“”]/g, '');
const ctaLine = cta => (cta === 'WhatsApp' ? 'Chat WhatsApp di bawah.'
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

// A line is given as long as it needs at a comfortable 2.2 words a second (at least 1.8 s). It is never squeezed
// into a shorter space, which used to cut the end of a sentence off.
export function speechSeconds(line) {
  return line ? Math.max(1.8, line.trim().split(/\s+/).length / 2.2) : 0;
}

// How long a beat needs in total: its line, plus room for the action around it (half a second before the words
// start and half a second after they end) and at least 1.5 s so the action is readable. Rounded up to 0.5 s.
function beatSeconds(beat) {
  const line = speechSeconds(beat.line);
  return Math.ceil(Math.max(1.5, line + 1) * 2) / 2;
}

const beatNeeds = beat => ({ beat, seconds: beatSeconds(beat) });

// Plans a whole video for exactly `seconds`: the time each beat gets, and the clips it is cut into.
// Every beat gets at least the time its line needs; the leftover goes to the beats by weight, so the hook stays
// short and the product beats get the room. Each clip is a whole number of seconds, as Flow requires.
// Returns null when the script cannot be said in that time, or when no cut into valid whole-second clips exists.
export function planVideo(beats, seconds, maxClips = maxClipsPerVideo) {
  const needs = beats.map(beatSeconds);
  const minimum = needs.reduce((a, b) => a + b, 0);
  if (minimum > seconds) return null;
  // Work in half seconds: needs are multiples of 0.5 and `seconds` is whole, so nothing is rounded away.
  const halves = spread(needs.map(need => need * 2), seconds * 2, beats.map(beat => beat.weight ?? 1));
  for (let count = 1; count <= maxClips; count++) {
    for (const groups of cuttings(needs.length, count)) {
      const clips = wholeSecondClips(halves, groups, needs);
      if (clips) {
        return groups.map((group, index) => ({
          seconds: clips[index].reduce((a, b) => a + b, 0),
          beats: group.map(i => beatNeeds(beats[i])),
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
function timeline(durations, beats, c) {
  let start = 0;
  return beats.map((beat, index) => {
    const end = start + durations[index];
    const speechStart = Math.round((start + (index === 0 ? 0 : 0.3)) * 10) / 10;
    const speechEnd = Math.round((speechStart + speechSeconds(beat.line)) * 10) / 10;
    const spoken = beat.line ? ` ${speechStart.toFixed(1)}-${speechEnd.toFixed(1)} s: ${c.subject} says in Indonesian, "${beat.line}"` : '';
    const first = beat.sayFirst ? ' This is the very first thing that happens, before any other movement.' : '';
    const entry = `${start.toFixed(1)}-${end.toFixed(1)} s: ${beat.text}${first}${spoken}`;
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
export function criticalRules(look, extra = "") {
  return ["CRITICAL, NON-NEGOTIABLE for the whole clip:",
    "the presenter is the same person as the reference, with the same face, hair or hijab, clothes and accessories as described, nothing added or removed;",
    colourLocks(look),
    "no invented readable text: no captions, no words on signs or packaging that are not described (a logo or print that is part of the described clothes stays as it is);",
    "no cartoon, CGI or plastic skin look; hands have five fingers.",
    extra].filter(Boolean).join(" ");
}

// The rule that keeps speech whole, added to every clip.
const speechRule = (c) => `${c.subjectCap} finishes every sentence before the clip ends, says one sentence at a time, never talks over another line, and is silent for the last half second of the clip.`;

export function buildScenes(brief, options = {}) {
  const duration = Number(options.duration ?? brief.duration);
  const plan = plans[duration];
  if (!plan) return { scenes: [], error: 'invalid_duration', duration };
  const resolution = options.resolution === '360p' ? '360p' : '720p';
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
  const mood = moods.find(([pattern]) => pattern.test(brief.tone ?? ''))?.[1] ?? 'natural and grounded';
  const pace = paceFor(brief, product);
  const h = hook(persona, product, member);
  const cta = ctaLine(brief.cta);
  const beats = plan.beats.map(name => beatLibrary[name](c, product, h, cta));
  // Creative direction from the AI copywriter (optional): the Indonesian lines it wrote replace the generic
  // ones, beat by beat, so the film talks about THIS product. The timeline, cuts and speech windows stay ours.
  const direction = brief.direction && typeof brief.direction === 'object' ? brief.direction : null;
  const aiLines = direction && Array.isArray(direction.lines) ? direction.lines.map(line => clean(String(line ?? '')).slice(0, 160)).filter(Boolean) : [];
  const aiProduct = direction && typeof direction.product_notes === 'string' ? unquote(clean(direction.product_notes)).slice(0, 300) : '';
  const usedLines = new Set();
  const aiLine = () => {
    const next = aiLines.find(line => !usedLines.has(line));
    if (next === undefined) return null;
    usedLines.add(next);
    return next;
  };
  const directed = beats.map(beat => {
    if (beat.sayFirst) return beat; // the hook line is tuned to the product name and stays as written
    const line = aiLine();
    // Only a line that fits in the beat's own speech window is used, so the tested timeline never breaks.
    return line && !englishInLine(line) && speechSeconds(line) <= speechSeconds(beat.line) ? { ...beat, line } : beat;
  });
  // Where the clips are cut follows from the script: every beat gets the time its line needs.
  const clips = planVideo(directed, duration);
  if (!clips) return { scenes: [], error: 'invalid_duration', duration };

  const scenes = clips.map((clip, clipIndex) => {
    // planVideo was run on `directed`, so each entry already holds the beat (with its AI line) to play.
    const clipBeats = clip.beats.map(entry => entry.beat);
    return {
      type: 'video', model: 'Omni 1.2 Flash', aspect_ratio: '9:16', resolution, duration: clip.seconds, variants: 1,
      reference_images: [`asset:${member.name}`],
      technique: techniquesByClip[clipIndex % techniquesByClip.length],
      on_screen_text: false,
      prompt: [
        `Scene ${clipIndex + 1} of ${clips.length}. One continuous shot.`,
        'SECOND-BY-SECOND TIMELINE, in exactly this order:', timeline(clip.durations, clipBeats, c),
        look ? `Who: one Indonesian ${member.woman}, exactly as described: ${look} The same person, face and clothes in every clip, the only person on screen. ${indonesianRule}`
          : `Who: the same ${member.person} as the reference image, the only person on screen. ${indonesianRule}`,
        criticalRules(look),
        `Voice: ${member.subject === 'she' ? 'a woman' : 'a man'} speaking Indonesian, ${pace}.`,
        `Location: ${setting || settingsByPersona[persona] + '.'} Mood: ${mood}.`, realism,
        `Sound: ${member.possessive} real voice and the real sound of the action (the slap, the click, the pour), no music, no narrator.`,
        speechRule(c),
        clipIndex === 0 && goal ? `What this must get across: ${goal}.` : '',
        clipIndex === 0 && aiProduct ? `Product facts to show, never to invent beyond: ${aiProduct}.` : '',
        audience ? `Made for ${audience}.` : '',
        restrictions ? `Hard limits: ${restrictions}.` : '',
      ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
    };
  });

  return { scenes, duration, plan: plan.name, character: member.name, voice: member.label, hookLine: h.line, clips: scenes.length,
    estimatedCredits: scenes.reduce((sum, scene) => sum + flowCredits(scene.duration, resolution), 0) };
}

