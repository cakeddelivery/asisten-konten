import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScenes, cast, flowCredits, maxClipsPerVideo, maxClipSeconds, minClipSeconds, planVideo, videoDurations } from '../connector/flow-prompt.mjs';

// Ids the pilot accepts with no requirement of their own (from flow_techniques on the running pilot).
const knownTechniques = ['handheld', 'lateral-track', 'static', 'pull-back-reveal', 'crane-up'];
const brief = { title: 'Kopi Susu Aren', goal: 'Memperkenalkan rasa kopi susu aren yang lembut', audience: 'Pekerja kantoran',
  tone: 'Tenang', persona: 'SELLER', restrictions: 'Jangan tampilkan logo pesaing', cta: 'Keranjang kuning', duration: '10' };

const drinkBrief = brief;
// Reads the "a-b s:" spans of a prompt's timeline, in order.
const spans = (prompt: string) => [...prompt.matchAll(/(\d+\.\d)-(\d+\.\d) s:/g)].map(m => [Number(m[1]), Number(m[2])]);
// Speech windows only: the spans that carry a quoted Indonesian line.
const speechSpansOf = (prompt: string) => [...prompt.matchAll(/(\d+\.\d)-(\d+\.\d) s: \w+ says in Indonesian, "([^"]+)"/g)]
  .map(m => [Number(m[1]), Number(m[2]), m[3]] as [number, number, string]);
// The action spans only: a speech window is written inside its beat's entry, so the text after a span tells them apart.
const beats = (prompt: string) => [...prompt.matchAll(/(\d+\.\d)-(\d+\.\d) s: (?!\w+ says in Indonesian)/g)].map(m => [Number(m[1]), Number(m[2])]);
const englishInLine = /\b(the|and|with|this|that|please|click|check|below|here|your|says|speak)\b/i;
const quoted = (prompt: string) => [...prompt.matchAll(/says in Indonesian, "([^"]+)"/g)].map(m => m[1]);
const words = (line: string) => line.trim().split(/\s+/).filter(Boolean).length;
test('the lengths on offer are 8, 10, 15, 20, 25 and 30 s', () => {
  assert.deepEqual(videoDurations, [8, 10, 15, 20, 25, 30]);
  for (const other of [3, 4, 5, 6, 7, 9, 40, 60, 8.5, NaN, 0, -10]) {
    assert.equal(buildScenes(brief, { duration: other }).error, 'invalid_duration', 'duration ' + other);
  }
  for (const duration of videoDurations) {
    const { scenes, clips } = buildScenes(brief, { duration });
    assert.equal(scenes.reduce((sum, scene) => sum + scene.duration, 0), duration, duration + ' s adds up exactly');
    assert.equal(clips, scenes.length, 'the clip count is reported');
    assert.ok(scenes.length <= maxClipsPerVideo, 'at most 3 joins');
    assert.ok(scenes.every(scene => scene.duration <= maxClipSeconds && scene.duration >= minClipSeconds), 'every clip is 3-10 s');
    assert.ok(scenes.every(scene => Number.isInteger(scene.duration)), 'Flow only takes whole seconds');
  }
});

test('a clip is cut only where a sentence has ended: no line is cut off, none is talked over, none runs past the end', () => {
  for (const duration of videoDurations) {
    for (const persona of ['AFFILIATOR', 'SELLER', 'SERVICE', 'UMKM_OFFLINE']) {
      for (const cta of ['Keranjang kuning', 'WhatsApp', 'Lokasi outlet']) {
        for (const voice of ['female', 'male'] as const) {
          for (const scene of buildScenes({ ...brief, persona, cta }, { duration, voice }).scenes) {
            const speech = speechSpansOf(scene.prompt);
            assert.ok(speech.length > 0, 'every clip says something');
            for (const [start, end, line] of speech) {
              assert.ok(start >= 0, 'a line never starts before the clip does');
              assert.ok(end <= scene.duration, `"${line}" ends at ${end} s, past the end of a ${scene.duration} s clip`);
              // The line needs what it needs: it is never squeezed into less time than it takes to say it.
              assert.ok(end - start >= Math.max(1.5, words(line) / 2.2) - 0.05, `"${line}" is given ${end - start} s`);
            }
            for (let i = 1; i < speech.length; i++) {
              assert.ok(speech[i][0] >= speech[i - 1][1], `"${speech[i][2]}" starts before "${speech[i - 1][2]}" has ended`);
            }
            // The last half second is silent, so nothing is clipped by the join.
            const last = speech[speech.length - 1];
            assert.ok(last[1] <= scene.duration - 0.5, `the last line ends at ${last[1]} s in a ${scene.duration} s clip`);
            assert.match(scene.prompt, /finishes every sentence before the clip ends/);
          }
        }
      }
    }
  }
});

test('the hook lands in the very first second, in the picture AND in the sound', () => {
  for (const duration of videoDurations) {
    for (const persona of ['AFFILIATOR', 'SELLER', 'SERVICE', 'UMKM_OFFLINE']) {
      const { scenes, hookLine } = buildScenes({ ...brief, persona }, { duration, voice: 'female' });
      const opening = scenes[0].prompt;
      const [firstStart, firstEnd] = beats(opening)[0];
      assert.equal(firstStart, 0, 'the first action starts at 0.0 s');
      assert.ok(firstEnd <= 5, 'the hook is short: it does not drag on (' + firstEnd + ' s)');
      // The hook line is the first thing said, at 0.0 s, before any other movement.
      const speech = speechSpansOf(opening);
      assert.equal(speech[0][0], 0, 'the hook line is spoken at 0.0 s');
      assert.equal(speech[0][2], hookLine, 'and it is the hook line');
      assert.match(opening, /already in full swing on the very first frame/, 'the action is underway on frame one');
      assert.match(opening, /very first thing that happens, before any other movement/);
      // Never opens on someone standing still or looking around (the playbook's rule for a scrolling viewer).
      const firstBeat = opening.slice(opening.indexOf('0.0-'), opening.indexOf('says in Indonesian'));
      assert.ok(!/stands? still|looks? around|wakes? up|wander/i.test(firstBeat), 'no idle opening: "' + firstBeat.slice(0, 80) + '"');
      assert.ok(!/camera (moves|pans|tracks)|slow pan/i.test(firstBeat), 'camera movement alone is not a hook');
    }
  }
});

test('each length has its own structure: 10 s fast, 15-20 s with a product try-out, 25-30 s full storytelling', () => {
  // A generic object (the drink in `brief` gets drink actions: see the product-kind tests).
  const brief = { ...drinkBrief, title: 'Tumbler Stainless', goal: 'Memperkenalkan tumbler yang awet' };
  const ten = buildScenes(brief, { duration: 10 });
  const tenBeats = beats(ten.scenes[0].prompt).length;
  assert.equal(tenBeats, 5, '10 s uses the five-shot grammar');

  for (const duration of [15, 20]) {
    const plan = buildScenes(brief, { duration });
    const text = plan.scenes.map(scene => scene.prompt).join(' ');
    assert.match(text, /actually uses/i, duration + ' s tries the product out');
    assert.match(plan.scenes[plan.scenes.length - 1].prompt, /points down at the bottom of the frame/, duration + ' s closes on the call to action');
    assert.match(plan.plan, /5 shot/);
  }
  assert.match(buildScenes(brief, { duration: 20 }).scenes.map(scene => scene.prompt).join(' '), /takes it apart|squeezes it/i, '20 s takes the physical product apart (mandatory)');

  const thirty = buildScenes(brief, { duration: 30 });
  const text = thirty.scenes.map(scene => scene.prompt).join(' ');
  assert.match(text, /points at one specific part/i, '30 s has a specification detail');
  assert.match(text, /runs (her|his) thumb along the surface/i, 'and a finish detail');
  assert.match(text, /presents .+ with both hands/i, 'a showcase');
  assert.match(text, /takes it apart|squeezes it/i, 'the product is tried out');
  assert.match(thirty.scenes[thirty.scenes.length - 1].prompt, /points down at the bottom of the frame/, 'and a strong call to action');
  assert.notEqual(thirty.scenes[0].technique, thirty.scenes[1].technique, 'clips are shot differently from each other');
  assert.match(ten.plan, /Cepat/); assert.match(thirty.plan, /Storytelling/);
});

test('the timeline is tight: it starts at 0.0, ends exactly at the clip length, and has no gap or overlap', () => {
  for (const duration of videoDurations) {
    for (const voice of ['female', 'male'] as const) {
      for (const scene of buildScenes(brief, { duration, voice }).scenes) {
        const b = beats(scene.prompt);
        assert.equal(b[0][0], 0, 'starts at 0.0');
        assert.equal(b[b.length - 1][1], scene.duration, 'the last beat runs to the very end of the ' + scene.duration + ' s clip');
        for (let i = 1; i < b.length; i++) {
          assert.equal(b[i][0], b[i - 1][1], 'beat ' + i + ' starts exactly when the previous one ends');
          assert.ok(b[i][1] > b[i][0], 'beat ' + i + ' has a positive length');
        }
      }
    }
  }
});
test('the voice follows the character: a female character is a woman who speaks as she, a male one a man who speaks as he', () => {
  for (const duration of videoDurations) {
    const female = buildScenes(brief, { duration, voice: 'female' });
    const male = buildScenes(brief, { duration, voice: 'male' });
    assert.equal(female.voice, 'Perempuan'); assert.equal(male.voice, 'Laki-laki');
    assert.equal(female.character, cast.female.name); assert.equal(male.character, cast.male.name);
    for (const scene of female.scenes) {
      assert.match(scene.prompt, /Voice: a woman speaking Indonesian/);
      assert.ok(scene.prompt.includes('Indonesian woman'), 'and the person on screen is a woman');
      assert.ok(!/\b(he|his|him)\b/.test(scene.prompt), 'no male pronoun slips into a female video: ' + scene.prompt.match(/\b(he|his|him)\b/)?.[0]);
    }
    for (const scene of male.scenes) {
      assert.match(scene.prompt, /Voice: a man speaking Indonesian/);
      assert.ok(scene.prompt.includes('Indonesian man'), 'and the person on screen is a man');
      assert.ok(!/\b(she|her)\b/.test(scene.prompt), 'no female pronoun slips into a male video');
    }
  }
  // An unknown value falls back to a real cast member, never to a prompt with no voice.
  assert.equal(buildScenes(brief, { duration: 10, voice: 'alien' as 'female' }).voice, 'Perempuan', 'an unknown voice falls back to a woman');
  // The voice follows the PROFILE. Naming a Flow character may never change the gender.
  const namedMan = buildScenes(brief, { duration: 10, voice: 'male', character: 'AsKO Pilot Rani' });
  assert.equal(namedMan.character, 'AsKO Pilot Rani', 'the named Flow character is used');
  assert.equal(namedMan.voice, 'Laki-laki', 'but the voice is still the one chosen on the profile');
  assert.match(namedMan.scenes[0].prompt, /Voice: a man speaking Indonesian/);
  assert.equal(namedMan.scenes[0].reference_images?.[0], 'asset:AsKO Pilot Rani');
});

test('the speaking pace follows the kind of product', () => {
  // A neutral tone, so only the product decides the pace (a calm tone deliberately slows it as well).
  const quick = { ...brief, tone: 'Ramah' };
  const pace = (title: string) => buildScenes({ ...quick, title }, { duration: 10 }).scenes[0].prompt.match(/Voice: a woman speaking Indonesian, ([^.]+)\./)?.[1];
  assert.match(pace('Jasa Perbaikan AC') ?? '', /steady and clear/, 'a service is explained steadily');
  assert.match(pace('iPhone 17 Pro') ?? '', /unhurried and assured/, 'a premium purchase is given weight');
  assert.match(pace('Kopi Susu Aren') ?? '', /quick and to the point/, 'an everyday product is quick');
  const calm = buildScenes(brief, { duration: 10 }).scenes[0].prompt;
  assert.match(calm, /calm and easy, never rushed/, 'a calm tone slows the delivery, even for an everyday product');
});

test('every spoken line is Indonesian, quoted at its moment, and short enough for the time it is given', () => {
  for (const duration of videoDurations) {
    for (const persona of ['AFFILIATOR', 'SELLER', 'SERVICE', 'UMKM_OFFLINE']) {
      for (const cta of ['Keranjang kuning', 'WhatsApp', 'Website', 'Lokasi outlet', 'Reservasi']) {
        const scenes = buildScenes({ ...brief, persona, cta }, { duration, voice: 'female' }).scenes;
        for (const scene of scenes) {
          const lines = quoted(scene.prompt);
          assert.ok(lines.length >= 1, 'something is said in every clip');
          for (const line of lines) assert.ok(words(line) > 0 && !englishInLine.test(line), 'the line is Indonesian, not English: "' + line + '"');
          // Read the speech window the prompt actually gives each line, and check the line fits it at a natural pace.
          const speechSpans = [...scene.prompt.matchAll(/(\d+\.\d)-(\d+\.\d) s: \w+ says in Indonesian, "([^"]+)"/g)];
          assert.equal(speechSpans.length, lines.length, 'every line has its own timed window');
          for (const [, from, to, line] of speechSpans) {
            const seconds = Math.round((Number(to) - Number(from)) * 10) / 10; // avoid 1.7999999 from float subtraction
            assert.ok(seconds >= 1.5, 'a line is given at least 1.5 s, got ' + seconds.toFixed(1) + ' s ("' + line + '")');
            assert.ok(words(line) / seconds <= 2.3, 'the line fits its window: ' + words(line) + ' words in ' + seconds.toFixed(1) + ' s ("' + line + '")');
          }
          // The LAST clip of a video must end on the call to action; middle clips carry their own content.
          if (scene === scenes[scenes.length - 1]) {
            const last = lines[lines.length - 1];
            assert.ok(/keranjang kuning|komen|komentar|checkout|simpan|whatsapp|website|lokasi|mampir|reservasi/i.test(last), 'the final clip ends on the call to action: "' + last + '"');
          }
        }
      }
    }
  }
  assert.match(buildScenes(brief, { duration: 10 }).scenes[0].prompt, /INDONESIAN \(Bahasa Indonesia\)/);
});

test('scenes are written for realism, with one valid camera technique and the character in every clip', () => {
  for (const duration of videoDurations) {
    const scenes = buildScenes(brief, { duration, voice: 'female' }).scenes;
    for (const scene of scenes) {
      assert.match(scene.prompt, /full-frame cinema camera with a 35mm prime lens/);
      assert.match(scene.prompt, /visible pores/);
      assert.match(scene.prompt, /subtle film grain/);
      assert.ok(knownTechniques.includes(scene.technique), 'technique "' + scene.technique + '" is one the pilot knows');
      assert.deepEqual(scene.reference_images, ['asset:' + cast.female.name], 'the character is referenced in every clip');
      assert.equal(scene.on_screen_text, false, 'speech is heard, never written');
      assert.equal(scene.variants, 1, 'never pay for extra takes by default');
      assert.equal(scene.aspect_ratio, '9:16');
      assert.ok(!/Rekaman|Suasana|Subjek utama/.test(scene.prompt), 'directions are English');
      assert.ok(scene.prompt.includes('Jangan tampilkan logo pesaing'), 'restrictions reach every clip');
      assert.ok(scenes[0].prompt.includes('Memperkenalkan rasa kopi susu aren'), 'the goal is stated in the opening clip');
    }
  }
});

test('the credit estimate matches the pilot quote and the real charge always wins over it', () => {
  assert.equal(flowCredits(10, '720p'), 30);
  assert.equal(flowCredits(15, '720p'), 60, '6 credits a second after 10 s');
  assert.equal(flowCredits(10, '360p'), 10);
  assert.equal(buildScenes(brief, { duration: 10 }).estimatedCredits, 30);
  assert.equal(buildScenes(brief, { duration: 20 }).estimatedCredits, 60);
  assert.equal(buildScenes(brief, { duration: 30 }).estimatedCredits, 90);
  assert.equal(buildScenes(brief, { duration: 30, resolution: '360p' }).estimatedCredits, 30);
});

test('AI creative direction replaces the generic lines while keeping every speech window valid', () => {
  const direction = { lines: ['Kopi Aren ini beda, lihat deh.', 'Rasanya manis, tidak bikin eneg.',
    'Bahan aslinya jelas, tidak ada pengawet.', 'Harganya murah banget untuk ukuran segede ini.',
    'Cek keranjang kuning ya, sebelum kehabisan.'], product_notes: 'Kopi susu aren dengan gula aren asli.' };
  for (const duration of videoDurations) {
    const planned = buildScenes({ ...brief, direction }, { duration, voice: 'female' });
    const text = planned.scenes.map(scene => scene.prompt).join(' ');
    // The AI's product facts reach the opening clip, and its lines are spoken at their own timed moments.
    assert.ok(planned.scenes[0].prompt.includes(direction.product_notes), 'product facts are stated in the opening clip');
    const spoken = quoted(text);
    assert.ok(spoken.some(line => /keranjang kuning|komen|komentar|checkout|simpan/i.test(line)), 'the video still closes on a rotated call to action');
    for (const scene of planned.scenes) {
      for (const [, from, to, line] of [...scene.prompt.matchAll(/(\d+\.\d)-(\d+\.\d) s: \w+ says in Indonesian, "([^"]+)"/g)]) {
        const seconds = Math.round((Number(to) - Number(from)) * 10) / 10;
        assert.ok(seconds >= 1.5 && words(line) / seconds <= 2.3, `the line fits its window: "${line}"`);
      }
    }
    // A line too long for its beat is never used: a very long AI line is dropped rather than squeezing it in.
    const longLine = { lines: ['Kalimat ini sengaja dibuat sangat panjang sekali sehingga tidak akan muat dalam jendela waktu ucapan beat yang pendek'], product_notes: 'x' };
    const withLong = buildScenes({ ...brief, direction: longLine }, { duration, voice: 'female' });
    assert.ok(!quoted(withLong.scenes.map(scene => scene.prompt).join(' ')).some(line => line.includes('sengaja dibuat')),
      'an AI line that would not fit is not spoken');
  }
});
//__TESTS2__

test('8 s is one clip of 24 credits whose three short lines are all said in full, the last half second silent', () => {
  const titles = ['Kopi Susu Aren', 'AG - Jisoo Blazer [Tanpa Inner] Wanita', 'Jasa Laundry Kiloan Express', 'Es Dawet Ayu Banjarnegara Asli'];
  for (const title of titles) for (const persona of ['AFFILIATOR', 'SELLER', 'SERVICE', 'UMKM_OFFLINE']) {
    for (const cta of ['Keranjang kuning', 'WhatsApp', 'Website', 'Lokasi outlet', 'Reservasi']) {
      // Even long AI lines never make the 8 s script run over: they are left out and the short lines stay.
      const direction = { lines: ['Rasanya manis, tidak bikin eneg sama sekali.', 'Cek keranjang kuning ya, sebelum kehabisan.'], product_notes: '' };
      for (const extra of [{}, { direction }]) {
        const planned = buildScenes({ ...brief, ...extra, title, persona, cta }, { duration: 8 });
        assert.equal(planned.error, undefined, `${title} / ${persona} / ${cta}`);
        assert.deepEqual(planned.scenes.map(scene => scene.duration), [8], 'one 8 s clip');
        assert.equal(planned.estimatedCredits, 24, '8 s costs 24 credits at 720p: two videos from a 50-credit account');
        const prompt = planned.scenes[0].prompt;
        const speech = speechSpansOf(prompt);
        assert.equal(speech.length, 3, 'hook, payoff and call to action');
        for (const [start, end, line] of speech) {
          assert.ok(words(line) <= 4, `"${line}" is short enough for 8 s`);
          assert.ok(end - start >= Math.max(1.5, words(line) / 2.2) - 0.05, `"${line}" gets the time it needs`);
        }
        for (let i = 1; i < speech.length; i++) assert.ok(speech[i][0] >= speech[i - 1][1], 'no line talks over another');
        assert.ok(speech[2][1] <= 7.5, 'the last line ends before the silent last half second');
        assert.ok(/keranjang kuning|komen|komentar|checkout|simpan|whatsapp|website|lokasi|mampir|reservasi|link/i.test(speech[2][2]), 'and it is the call to action: ' + speech[2][2]);
        // No long silence: every gap between lines (and after the last) is short or has its own move written for it.
        for (let i = 1; i < speech.length; i++) assert.ok(speech[i][0] - speech[i - 1][1] <= 2.2, 'gap of ' + (speech[i][0] - speech[i - 1][1]) + ' s');
      }
    }
  }
  assert.equal(flowCredits(8, '720p'), 24);
  assert.equal(flowCredits(8, '360p'), 8);
});

test('no dead air: every clip forbids pauses and frozen frames, and every silent stretch has a move written for it', () => {
  for (const duration of videoDurations) {
    for (const persona of ['AFFILIATOR', 'SELLER', 'SERVICE', 'UMKM_OFFLINE']) {
      for (const scene of buildScenes({ ...brief, persona, title: 'Tumbler Stainless' }, { duration, voice: 'female' }).scenes) {
        assert.match(scene.prompt, /CONTINUOUS MOTION, NO DEAD AIR/);
        assert.match(scene.prompt, /never a pause, a frozen pose, a blank stare/);
        assert.match(scene.prompt, /the camera keeps a gentle, steady movement for the whole clip/);
        // Each beat whose line ends 0.8 s or more before the beat does says what happens in that time.
        const entries = scene.prompt.split(/(?=\d+\.\d-\d+\.\d s: (?!\w+ says in Indonesian))/).filter(entry => /^\d/.test(entry));
        for (const [index, entry] of entries.entries()) {
          const [, , end] = entry.match(/^(\d+\.\d)-(\d+\.\d) s:/)!.map(Number);
          const spoken = entry.match(/(\d+\.\d)-(\d+\.\d) s: \w+ says in Indonesian/);
          const silent = spoken ? end - Number(spoken[2]) : end;
          if (silent >= 0.8 || index === entries.length - 1) assert.match(entry, /with no pause, .+never frozen/, `${duration} s: "${entry.slice(0, 120)}"`);
        }
      }
    }
  }
});

test('videos differ: the hook changes per video, the product\'s own facts are said, and the product is shown up close', async () => {
  const { valueLines } = await import('../connector/product-lexicon.mjs');
  const product = { name: 'Gamis Malaysia Layer Elegan', knowledge: 'Bahan ceruti, busui friendly, tidak nerawang. Belum BPOM.' };
  // Only facts the seller wrote, and never one written in the negative.
  const facts = valueLines(product.name, product.knowledge) as string[];
  assert.ok(facts.includes('Busui friendly, praktis!') && facts.includes('Nggak nerawang, aman!'));
  assert.ok(!facts.some(line => /BPOM/.test(line)), 'belum BPOM is not a selling point');
  assert.deepEqual(valueLines('Kaos Polos', ''), []);
  const runs = Array.from({ length: 12 }, (_, i) => buildScenes({ persona: 'AFFILIATOR', title: product.name, product, seed: `draft-${i}`, cta: 'Keranjang kuning' }, { duration: 8, voice: 'female' }));
  const hooks = new Set(runs.map(run => run.hookLine));
  assert.ok(hooks.size >= 4, `different openings: ${[...hooks].join(' | ')}`);
  assert.ok(runs.filter(run => /^Tunggu/.test(run.hookLine)).length <= 3, 'not every video starts with "Tunggu"');
  for (const run of runs) {
    const lines = (run.speech ?? []).flat().map(line => line?.text ?? '');
    assert.ok(lines.every((line: string) => line.split(/\s+/).length <= 4), lines.join(' / '));
    assert.ok(facts.includes(lines[1]!), `the middle line says a fact of the product: ${lines[1]}`);
    assert.match(run.scenes[0].prompt, /extreme close-up insert/);
    // Worn clothing is shown on the body, never tossed into a palm.
    assert.doesNotMatch(run.scenes[0].prompt, /lands in her open palm/);
  }
  // A longer video shows the product up close as well.
  const long = buildScenes({ persona: 'SELLER', title: 'Tumbler Stainless', product: { name: 'Tumbler Stainless', knowledge: 'anti bocor' }, seed: 'x' }, { duration: 15, voice: 'male' });
  assert.match(JSON.stringify(long.scenes), /extreme close-up insert/);
  assert.match(JSON.stringify(long.speech), /Anti bocor, aman!|Bahannya stainless, awet\./);
});

test('the call to action names the viewer as the market does, asks for a comment from 15 s, and the storyboard is the script', async () => {
  const greetingFor = (await import('../connector/product-lexicon.mjs')).greetingFor as (input: Record<string, string>, seed?: string) => string | undefined;
  const abaya = { name: 'Abaya Cheyra Vol-2', knowledge: 'Bahan sabrina anti UV, renda cantik, busui friendly, 5 warna, size L sampai XL' };
  assert.equal(greetingFor({ kind: 'fashion', ...abaya }), 'Bun', 'busui: mothers');
  assert.equal(greetingFor({ kind: 'barang', name: 'Hoodie', audience: 'mahasiswa dan anak muda' }), 'Guys');
  assert.equal(greetingFor({ kind: 'barang', name: 'Dompet Kulit Pria' }), 'Bang');
  assert.equal(greetingFor({ kind: 'barang', name: 'Tumbler' }), 'Kak');
  assert.equal(greetingFor({ greeting: 'Bestie', kind: 'barang', name: 'Tumbler' }), 'Bestie', 'Produksi akun decides when set');
  assert.equal(greetingFor({ greeting: 'none', kind: 'fashion', ...abaya }), undefined);
  for (const duration of videoDurations) {
    const plan = buildScenes({ persona: 'AFFILIATOR', title: abaya.name, product: abaya, seed: `s${duration}`, cta: 'Keranjang kuning' }, { duration, voice: 'female' });
    assert.equal(plan.error, undefined, `${duration} s`);
    const rows = plan.storyboard ?? [];
    const last = rows[rows.length - 1];
    assert.match(last.line, /keranjang kuning|komen|komentar|checkout|simpan/i, `${duration} s rotated CTA: ${last.line}`);
    if (duration >= 15) assert.match(last.line, /komen|komentar|tulis/i, 'a comment invitation from 15 s (rotated CTA or comment ask)');
    // The storyboard is exactly the spoken script, in order, with its seconds covering the whole video.
    assert.deepEqual(rows.map(row => row.line).filter(Boolean), (plan.speech ?? []).flat().map(line => line.text));
    assert.equal(rows[0].start, 0);
    assert.equal(last.end, duration);
    for (const row of rows) assert.ok(row.part && row.visual && !/\b(the|and|with)\b/.test(row.visual), `Indonesian visual: ${row.visual}`);
    assert.ok(rows.some(row => /close-up/i.test(row.visual)), 'the product is shown up close');
  }
  // Turned off in Produksi akun: no greeting, no comment question.
  const plain = buildScenes({ persona: 'AFFILIATOR', title: abaya.name, product: abaya, seed: 'x', cta: 'Keranjang kuning', greeting: 'none', commentAsk: false }, { duration: 20 });
  assert.doesNotMatch(JSON.stringify(plain.storyboard), /Bun!|komen/i);
});

test('clothing the presenter wears is revealed on the body, never turned over in the hands', () => {
  const plan = buildScenes({ persona: 'SELLER', title: 'Gamis Katun Diana', product: { name: 'Gamis Katun Diana', knowledge: 'Gamis katun' }, seed: 'r' }, { duration: 15, voice: 'female' });
  const reveal = plan.storyboard?.find(row => row.part === 'Try on / coba produk');
  assert.match(reveal?.visual ?? '', /Berputar pelan di tempat/);
  assert.match(plan.scenes.map(scene => scene.prompt).join(' '), /turns slowly on the spot so the whole Gamis Katun Diana she is wearing is seen/);
  assert.doesNotMatch(plan.scenes.map(scene => scene.prompt).join(' '), /turns Gamis Katun Diana over slowly/);
});

test('reference images: with the character asset the photos come after it; without it, the product photo is first and the face is never taken from a photo', () => {
  const brief = { title: 'Gamis Jasmine', persona: 'SELLER', cta: 'Keranjang kuning', product: { name: 'Gamis Jasmine Dress Casual Rayon Premium', knowledge: 'Bahan rayon premium', photo: true },
    productReference: '/refs/gamis.jpg', backgroundReference: '/refs/gamis-background.jpg' };
  const withAsset = buildScenes(brief, { duration: 15, character: 'AsKO Pilot Rani' });
  for (const scene of withAsset.scenes) {
    assert.deepEqual(scene.reference_images, ['asset:AsKO Pilot Rani', '/refs/gamis.jpg', '/refs/gamis-background.jpg']);
    assert.match(scene.prompt, /PRODUCT REFERENCE: the SECOND reference image/);
    assert.match(scene.prompt, /LOCATION REFERENCE: the THIRD reference image is the real place/);
    assert.match(scene.prompt, /Location: exactly the place in the location reference image\./, 'no written look of the place: the photo decides it');
  }
  const words = buildScenes({ ...brief, persona: 'SELLER' }, { duration: 15, characterAsset: false, look: 'Rambut hitam sebahu, kulit sawo matang, kemeja putih.', setting: 'Ruang tamu minimalis dengan dinding krem dan tanaman hijau' });
  for (const scene of words.scenes) {
    assert.deepEqual(scene.reference_images, ['/refs/gamis.jpg', '/refs/gamis-background.jpg']);
    assert.match(scene.prompt, /PRODUCT REFERENCE: the FIRST reference image/);
    assert.match(scene.prompt, /LOCATION REFERENCE: the SECOND reference image/);
    assert.match(scene.prompt, /Location: exactly the place in the location reference image\./, 'the place photo decides it: its written look is not repeated');
    assert.doesNotMatch(scene.prompt, /Ruang tamu minimalis/);
    assert.match(scene.prompt, /No reference image shows the presenter/);
    assert.doesNotMatch(scene.prompt, /the reference(?! image is)| reference outfit|as the reference/, 'no rule points at "the reference" for the presenter');
  }
  // No photo and no asset: no reference image at all, and no reference line.
  const plain = buildScenes({ title: 'Kopi', persona: 'SELLER', cta: 'Keranjang kuning' }, { duration: 10, characterAsset: false });
  assert.ok(plain.scenes.every(scene => scene.reference_images === undefined && !/REFERENCE/.test(scene.prompt)));
});

test('the presenter\'s photo is the FIRST reference; then only the concept is written, never what the photos show', () => {
  const brief = { title: 'Gamis Jasmine', persona: 'SELLER', cta: 'Keranjang kuning',
    product: { name: 'Gamis Jasmine Dress Casual Rayon Premium', knowledge: 'Bahan rayon premium', look: 'orange-peach rayon dress with white flower print', photo: true },
    characterReference: '/refs/rani.jpg', productReference: '/refs/gamis.jpg', backgroundReference: '/refs/bg.jpg' };
  const plan = buildScenes(brief, { duration: 15, characterAsset: false, character: 'Rani', look: 'Hijab hitam, kulit sawo matang, blazer maroon.', setting: 'Ruang tamu minimalis dengan dinding krem' });
  for (const scene of plan.scenes) {
    assert.deepEqual(scene.reference_images, ['/refs/rani.jpg', '/refs/gamis.jpg', '/refs/bg.jpg']);
    assert.match(scene.prompt, /CHARACTER REFERENCE: the FIRST reference image is the presenter/);
    assert.match(scene.prompt, /PRODUCT REFERENCE: the SECOND reference image/);
    assert.match(scene.prompt, /LOCATION REFERENCE: the THIRD reference image/);
    assert.match(scene.prompt, /Who: the presenter is exactly the person in the FIRST reference image/);
    assert.match(scene.prompt, /FACE is identical to the person in the FIRST reference image/);
    assert.match(scene.prompt, /WEARS Gamis Jasmine, the product being sold, as the whole outfit \(the hijab or hair stays as in the FIRST image\), instead of the clothes in the FIRST image/);
    // What a photo shows is never written out as well.
    assert.doesNotMatch(scene.prompt, /Hijab hitam|blazer maroon|orange-peach|Ruang tamu|No reference image shows the presenter|asset:/);
    assert.doesNotMatch(scene.prompt, /as described/);
  }
  // Without the character photo the written look comes back (the photo was dropped, so it is described again).
  const words = buildScenes({ ...brief, characterReference: undefined }, { duration: 15, characterAsset: false, look: 'Hijab hitam, kulit sawo matang, blazer maroon.' });
  assert.match(words.scenes[0].prompt, /Hijab hitam/);
  assert.deepEqual(words.scenes[0].reference_images, ['/refs/gamis.jpg', '/refs/bg.jpg']);
});


test('affiliate video rules: hook question/fact/benefit, fast visual change, no black/freeze, CTA cap', () => {
  for (const duration of [8, 10, 15, 20, 25, 30]) {
    const { scenes, hookLine, storyboard } = buildScenes({ ...brief, persona: 'AFFILIATOR' }, { duration, voice: 'female' });
    assert.match(hookLine, /\?|Ternyata|Manfaat|beda|Stop scroll/, 'hook is a question, surprising fact or benefit: ' + hookLine);
    for (const scene of scenes) {
      assert.match(scene.prompt, /one video sells one product with one message/);
      assert.match(scene.prompt, /hook lands at second 0 as a question, a surprising fact or a clear benefit/);
      assert.match(scene.prompt, /visual visibly changes every 3-5 seconds by adding short shots, never by stretching/);
      assert.match(scene.prompt, /close-up, medium, wide, product detail, process\/use, honest reaction and cutaway/);
      assert.match(scene.prompt, /first frame is bright and readable, never black or blank/);
      assert.match(scene.prompt, /final frame is still moving, never a freeze/);
      assert.match(scene.prompt, /final CTA beat lasts at most about 2 seconds/);
      assert.match(scene.prompt, /No sentence is ever cut by a transition/);
      assert.match(scene.prompt, /never a silent gap longer than 1 second/);
      assert.match(scene.prompt, /spins on its own, appears\/disappears, switches hands without cause/);
      assert.doesNotMatch(scene.prompt, /30-50|lip-sync|subtitle/i, 'story-only rules are not adopted');
    }
    const cta = storyboard![storyboard!.length - 1];
    assert.ok(cta.end - cta.start <= 5, 'CTA beat stays short');
  }
});
