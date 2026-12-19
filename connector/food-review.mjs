// "Review kuliner": one fixed video format for a food creator reviewing a culinary product of a local outlet (UMKM).
// Pure functions, used by the connector (to write the Flow scenes) and by the server (to estimate credits and to
// edit the final video), so both always agree on the same nine shots.
//
// The format, from the brief it was built on:
//  - always 1 hook + 8 shots in 3 scenes: hook (eating, the line said at once) | 1 opening at the outlet (3 shots)
//    | 2 the product and its price (3 shots) | 3 first bite, honest verdict, how to order (2 shots);
//  - every shot is its own Flow clip, as long as its sentence needs (a sentence is never cut, no dead air);
//  - the price IS said (unlike the yellow-cart personas): it is the outlet's real price, typed by the owner;
//  - the creator speaks in the dialect of their profile (e.g. medhok Jawa Timuran), honest, never over the top;
//  - the server adds the hook text, subtitles, the CTA banner, transitions and a soft backsound afterwards.
import { productKind } from "./product-lexicon.mjs";
import { criticalRules, flowCredits, speechSeconds } from "./flow-prompt.mjs";

export const FOOD_PLAN = "Review kuliner";

// Dialects a profile can speak in. `accent` goes into every Flow scene; `lines` are the template lines used when
// no AI wrote the script (dialects without their own lines use relaxed Indonesian, said in that accent).
const netral = {
  hook: v => `Udah pernah coba ${v.short}?`,
  s1a: v => `Halo! Aku lagi di ${v.location}.`,
  s1b: v => v.highlight ? `Ini ${v.outlet}, ${v.highlight}.` : `Ini dia ${v.outlet}.`,
  s1c: v => `Menu andalannya: ${v.name}!`,
  s2a: v => `Lihat nih, ini ${v.name}.`,
  s2b: v => v.drink ? "Seger, manisnya pas banget." : "Bumbunya meresap, wanginya enak.",
  s2c: v => `Harganya cuma ${v.priceWords}, sudah satu ${v.drink ? "gelas" : "porsi"}.`,
  s3a: v => v.drink ? "Aku seruput ya... Seger, nggak lebay." : "Aku coba ya... Enak, nggak lebay.",
  s3b: v => v.order || `Langsung mampir ke ${v.outlet} ya!`,
};
const jatim = {
  hook: v => `Rek, wes tau ${v.drink ? "ngombe" : "mangan"} ${v.short}?`,
  s1a: v => `Halo rek! Aku lagi nang ${v.location}.`,
  s1b: v => v.highlight ? `Iki ${v.outlet}, ${v.highlight}.` : `Iki lho ${v.outlet}, rek.`,
  s1c: v => `Menu andalane: ${v.name}!`,
  s2a: v => `Deloken rek, iki ${v.name}.`,
  s2b: v => v.drink ? "Seger tenan, legine pas." : "Bumbune medok tenan, ambune uenak.",
  s2c: v => `Regane mung ${v.priceWords}, wes oleh sak ${v.drink ? "gelas" : "porsi"}.`,
  s3a: v => v.drink ? "Tak sruput yo... Seger, ora lebay." : "Tak cobane yo... Uenak, ora lebay.",
  s3b: v => v.order || `Langsung mampir nang ${v.outlet}, rek!`,
};
export const dialects = {
  netral: { label: "Indonesia santai", accent: "relaxed, natural everyday Indonesian", lines: netral },
  jatim: { label: "Jawa Timuran (medhok)", accent: "a strong East Javanese (Jawa Timuran) accent, mixing in Javanese words such as rek, lho, iki, nang, ono, mung, wes", lines: jatim },
  jateng: { label: "Jawa Tengahan", accent: "a gentle Central Javanese accent, mixing in Javanese words such as mas, mbak, monggo, tenan", lines: netral },
  sunda: { label: "Sunda", accent: "a Sundanese accent, mixing in Sundanese words such as euy, mah, teh, pisan", lines: netral },
  betawi: { label: "Betawi", accent: "a Betawi (old Jakarta) accent, mixing in words such as aye, kagak, bener dah", lines: netral },
  medan: { label: "Medan", accent: "a firm Medan accent, mixing in words such as kau, kali, bah", lines: netral },
  makassar: { label: "Makassar", accent: "a Makassar accent, with particles such as mi, ji, ki", lines: netral },
};
export const dialectIds = Object.keys(dialects);
const dialectOf = id => dialects[id] ?? dialects.netral;

// Indonesian number words, for the price as it is SPOKEN ("lima belas ribu"): a voice reads digits badly.
const small = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"];
export function terbilang(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return "";
  const join = (head, rest) => rest ? `${head} ${terbilang(rest)}` : head;
  if (n < 12) return small[n];
  if (n < 20) return `${small[n - 10]} belas`;
  if (n < 100) return join(`${small[Math.floor(n / 10)]} puluh`, n % 10);
  if (n < 200) return join("seratus", n - 100);
  if (n < 1000) return join(`${small[Math.floor(n / 100)]} ratus`, n % 100);
  if (n < 2000) return join("seribu", n - 1000);
  if (n < 1e6) return join(`${terbilang(Math.floor(n / 1000))} ribu`, n % 1000);
  if (n < 1e9) return join(`${terbilang(Math.floor(n / 1e6))} juta`, n % 1e6);
  return String(n);
}
// "Rp15.000", as written on screen.
export const rupiah = value => "Rp" + String(Math.floor(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

const clean = value => String(value ?? "").replace(/["“”]/g, "").replace(/\s+/g, " ").trim();
const firstLower = text => text && /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
// The two most telling words of a long name, so the hook can be said in about two seconds.
// Indonesian puts the head first: "Es Dawet Ayu" -> "Es Dawet", "Nasi Goreng Kampung" -> "Nasi Goreng".
const shortName = name => { const parts = name.split(/\s+/); return parts.length > 2 ? parts.slice(0, 2).join(" ") : name; };

// The product's outlet details as the server stores them (product.food). A review needs a price, an outlet and a
// location; anything else falls back to the generic planner.
export function foodOf(brief) {
  const food = brief?.food;
  if (!food || typeof food !== "object") return null;
  const price = Math.floor(Number(food.price));
  const outlet = clean(food.outlet).slice(0, 60), location = clean(food.location).slice(0, 60);
  if (!(price > 0 && price < 1e9) || !outlet || !location) return null;
  return { price, outlet, location, highlight: clean(food.highlight).replace(/[.!]+$/, "").slice(0, 80), order: clean(food.order).slice(0, 100) };
}
export const isFoodReview = brief => brief?.persona === "UMKM_OFFLINE" && !!foodOf(brief);

// THE NINE SHOTS. `scene` groups them for the edit (hard cuts inside a scene, a dissolve between scenes); `insert`
// marks a shot whose picture the server may replace with the owner's real photo (outlet banner, product close-up),
// slowly zoomed, keeping the clip's voice.
const SHOTS = [
  { id: "hook", scene: 0, technique: "handheld", action: (c, p, v) => v.drink ? `holds the glass of ${p} right up to the lens with a thirsty, delighted face, ice rattling, says the line, then takes a long sip through the straw` : `holds a piece of ${p} right up to the lens with a hungry, delighted face, says the line, then takes a big bite and chews happily` },
  { id: "s1a", scene: 1, technique: "handheld", action: (c, p, v) => `stands in front of the food stall ${v.outlet}, under its banner, waves at the lens with a big friendly smile and greets the viewers` },
  { id: "s1b", scene: 1, technique: "lateral-track", insert: "outlet", action: c => `turns and points proudly at the stall behind ${c.object} while the camera glides slowly past the storefront, the cooking and the customers` },
  { id: "s1c", scene: 1, technique: "pull-back-reveal", action: (c, p) => `sits down at a table where ${p} has just been served and points at the dish with an open hand` },
  { id: "s2a", scene: 2, technique: "handheld", action: (c, p, v) => `lifts the ${v.drink ? "glass or cup" : "plate or container"} of ${p} up toward the lens with both hands so it fills the frame` },
  { id: "s2b", scene: 2, technique: "static", insert: "product", action: (c, p, v) => v.drink ? `holds ${p} very close to the lens: its colour, ice and condensation are seen in detail while ${c.possessive} fingertip points at the best part` : `holds ${p} very close to the lens: its texture, sauce and steam are seen in detail while ${c.possessive} fingertip points at the best part` },
  { id: "s2c", scene: 2, technique: "handheld", action: (c, p) => `holds ${p} beside ${c.possessive} face and raises ${c.possessive} eyebrows in amused disbelief at how cheap it is` },
  { id: "s3a", scene: 3, technique: "handheld", action: (c, p, v) => v.drink ? `takes a real first sip of ${p} on camera, eyes widen, then nods slowly with an honest, refreshed face` : `takes a real first bite of ${p} on camera, chews, eyes widen, then nods slowly with an honest, satisfied face` },
  { id: "s3b", scene: 3, technique: "static", action: (c, p, v) => `gives a thumbs up to the lens with the ${v.drink ? "drink" : "food"} still in the other hand, smiles warmly and points down at the bottom of the frame` },
];
// AI lines fill these shots, in this order. The hook (tuned to the name) and the price line (the real price, said
// exactly) are always written here.
export const FOOD_AI_SHOTS = ["s1a", "s1b", "s1c", "s2a", "s2b", "s3a", "s3b"];
const MAX_WORDS = 18; // about 8 s of speech: the longest a 10-second clip can hold with room around it
const englishInLine = line => /\b(the|and|with|this|that|please|click|check|below|here|your)\b/i.test(line);
const fitLine = line => clean(line).split(" ").slice(0, MAX_WORDS).join(" ");
const usableAiLine = line => typeof line === "string" && /\p{L}{2}/u.test(line) && clean(line).split(" ").length >= 2 && clean(line).split(" ").length <= MAX_WORDS && !englishInLine(line) && !/\d/.test(line);

// Seconds for one shot: its sentence, plus room for the action (the hook and the first bite also need time to eat).
// Flow takes whole seconds of at least 3; the editor later trims the silence after each sentence.
function shotSeconds(shot, line) {
  const speech = speechSeconds(line);
  const need = shot.id === "hook" || shot.id === "s3a" ? speech + 1.8 : speech + 1;
  return Math.min(10, Math.max(3, Math.ceil(need)));
}

// The script and its timing. Used by the planner below and, on the server, by the editor (subtitles per sentence).
export function foodScript(brief, options = {}) {
  const food = foodOf(brief);
  if (!food) return null;
  const name = clean(brief.product?.name ?? brief.title).slice(0, 80) || "menu ini";
  // A drink (es dawet, kopi) is sipped and "seger"; food is bitten and "enak" (connector/product-lexicon.mjs).
  const drink = productKind({ persona: "UMKM_OFFLINE", category: "Kuliner", name, knowledge: brief.product?.knowledge }) === "minuman";
  const values = { ...food, name, short: shortName(name), highlight: firstLower(food.highlight), priceWords: terbilang(food.price), drink };
  const dialect = dialectOf(options.dialect ?? brief.dialect);
  const direction = brief.direction && typeof brief.direction === "object" ? brief.direction : null;
  const aiLines = Array.isArray(direction?.lines) && direction.lines.length >= FOOD_AI_SHOTS.length ? direction.lines.slice(0, FOOD_AI_SHOTS.length) : [];
  const shots = SHOTS.map(shot => {
    const ai = aiLines[FOOD_AI_SHOTS.indexOf(shot.id)];
    const line = fitLine(usableAiLine(ai) ? ai : dialect.lines[shot.id](values));
    const seconds = shotSeconds(shot, line);
    const speechStart = shot.id === "hook" ? 0 : 0.3;
    return { ...shot, line, seconds, speechStart, speechEnd: Math.min(seconds - 0.4, Math.round((speechStart + speechSeconds(line)) * 10) / 10) };
  });
  const banner = (food.order ? food.order.split(/[,.!?]/)[0] : `Mampir ke ${food.outlet}`).trim().toUpperCase().slice(0, 42);
  return {
    name, food, dialect, shots, drink,
    hookText: [`${name.toUpperCase().slice(0, 40)} - CUMA ${rupiah(food.price)}?!`, ...(food.highlight ? [food.highlight.toUpperCase().slice(0, 60)] : [])],
    banner,
  };
}

const realism = "Handheld smartphone vlog look, natural daylight, true-to-life colours and skin, realistic hands with five fingers, a real busy Indonesian food stall, documentary believability, not a commercial render.";

// Plans the whole review as nine Flow scenes (one per shot). Same shape as buildScenes in flow-prompt.mjs, plus
// `edit` for the server.
export function buildFoodReview(brief, options = {}) {
  const script = foodScript(brief, options);
  if (!script) return { scenes: [], error: "food_details_missing" };
  const resolution = options.resolution === "720p" ? "720p" : "360p";
  const male = options.voice === "male" || brief.voice === "male";
  const member = { name: typeof options.character === "string" && options.character.trim() && !["female", "male"].includes(options.character.trim()) ? options.character.trim() : (male ? "AsKO Bima" : "AsKO Rani"),
    subject: male ? "he" : "she", possessive: male ? "his" : "her", object: male ? "him" : "her", person: male ? "Indonesian man" : "Indonesian woman" };
  const c = { ...member, subjectCap: member.subject[0].toUpperCase() + member.subject.slice(1) };
  const look = clean(options.look).slice(0, 500).replace(/[.\s]*$/, "");
  const setting = clean(options.setting).slice(0, 500).replace(/[.\s]*$/, "");
  const product = script.name;
  const values = { ...script.food, drink: script.drink };
  // Without the Flow character asset (production), the creator is described in words only.
  const characterImage = options.characterAsset !== false;
  // The creator's own photo (Karakter), saved on the connector machine: the only reference, and the face is not
  // described in words as well. The place stays the outlet (a review is filmed at the stall, not the background).
  const photo = typeof brief.characterReference === "string" && brief.characterReference.trim() ? brief.characterReference.trim() : "";
  const references = photo ? [photo] : characterImage ? [`asset:${member.name}`] : [];
  const scenes = script.shots.map((shot, index) => ({
    type: "video", model: "Omni 1.2 Flash", aspect_ratio: "9:16", resolution, duration: shot.seconds, variants: 1,
    ...(references.length ? { reference_images: references } : {}), technique: shot.technique, on_screen_text: false,
    prompt: [
      `Food review vlog, vertical 9:16, shot ${index + 1} of ${script.shots.length}. One continuous shot.`,
      "SECOND-BY-SECOND TIMELINE, in exactly this order:",
      `0.0-${shot.seconds.toFixed(1)} s: ${c.subjectCap} ${shot.action(c, product, values)}.${shot.id === "hook" ? " The words come first, on the very first frame." : ""}`,
      `${shot.speechStart.toFixed(1)}-${shot.speechEnd.toFixed(1)} s: ${c.subject} says in Indonesian, "${shot.line}"`,
      photo ? `Who: exactly the person in the reference image: the same face, face shape, eyes, nose, lips, skin tone, age, hair or hijab, clothes and accessories in every shot, the highest priority; only the person is taken from it (not the background in it). The only presenter on screen.`
        : look ? `Who: one ${member.person}, exactly as described: ${look}.${characterImage ? " The face must match the reference exactly (face shape, eyes, nose, lips, skin tone, age), the highest priority." : ""} The same person, face, clothes and accessories in every shot, the only presenter on screen.`
        : characterImage ? `Who: the same ${member.person} as the reference image, the only presenter on screen.` : `Who: one ${member.person}, the same person in every shot, the only presenter on screen.`,
      `Voice: ${member.subject === "she" ? "a woman" : "a man"} speaking Indonesian with ${script.dialect.accent}; warm, honest, never over the top.`,
      `Location: ${setting ? setting + "." : `the food stall ${values.outlet} in ${values.location}, afternoon light, customers and cooking in the background.`} Any signboard lettering stays soft and out of focus, never readable invented text.`,
      realism,
      `Sound: ${member.possessive} own voice and the real sounds of the stall, no music, no narrator.`,
      `${c.subjectCap} finishes the sentence before the clip ends, and is silent for the last half second.`,
      criticalRules(photo ? "" : look, `No overacting; the reaction to the ${script.drink ? "drink" : "food"} is honest and natural.`, "", photo ? "FIRST" : characterImage),
    ].join(" ").replace(/\s+/g, " ").trim(),
  }));
  const duration = scenes.reduce((sum, scene) => sum + scene.duration, 0);
  return {
    scenes, duration, plan: FOOD_PLAN, character: member.name, voice: male ? "Laki-laki" : "Perempuan", hookLine: script.shots[0].line, clips: scenes.length,
    estimatedCredits: scenes.reduce((sum, scene) => sum + flowCredits(scene.duration, resolution), 0),
    edit: { shots: script.shots.map(({ id, scene, seconds, line, speechStart, speechEnd, insert }) => ({ id, scene, seconds, line, speechStart, speechEnd, ...(insert ? { insert } : {}) })),
      hookText: script.hookText, banner: script.banner },
  };
}
