// SCRIPT RESTRUCTURE 10 DETIK (Cak, 2026-12-18): yang dikunci FUNGSINYA,
// bukan urutan shot yang selalu sama — hook (berhenti scroll) -> relate
// (masalah/target jelas) -> bukti (klaim dibuktikan aksi) -> satu CTA
// (checkout ATAU komen). Setiap kalimat wajib punya bukti visual; close-up
// hanya untuk aksi+hasil yang relevan (air meluncur, barang masuk, gigitan),
// bukan logo/kain diam/wajah. Style dirotasi per slot terjadwal (langkah jam
// yang sama dengan rotasi CTA) + sektor produk, jadi konten berurutan tidak
// pernah memakai style yang sama dan tiap sektor dibuktikan dengan cara yang
// menjawab keraguan pembelinya. Natural manusia asli: mulai saat bergerak,
// reaksi sebelum penjelasan, mata ke produk saat demo, handheld mikro, suara
// asli produk, lingkungan sesuai sektor. Tanpa sapaan nama pemilik akun,
// tanpa harga/nominal, satu CTA saja.

import { ctaVariantIndex } from './product-lexicon.mjs';

export const SECTORS = ['fashion', 'rumah', 'kecantikan', 'makanan', 'gadget', 'umum'];

export function sectorOf(kind, name = '', knowledge = '') {
  const text = `${name} ${knowledge}`.toLowerCase();
  if (kind === 'fashion' || /\b(jas hujan|gamis|mukena|hijab|blazer|outer|dress|tas|sepatu|sandal)\b/.test(text)) return 'fashion';
  if (kind === 'rumah_tangga' || kind === 'kerajinan' || /\b(box|rak|toples|dapur|penyimpanan|organizer)\b/.test(text)) return 'rumah';
  if (kind === 'kecantikan' || kind === 'kesehatan') return 'kecantikan';
  if (kind === 'makanan' || kind === 'minuman') return 'makanan';
  if (kind === 'elektronik' || kind === 'otomotif' || /\b(vacuum|charger|speaker|earphone|gadget|lampu)\b/.test(text)) return 'gadget';
  return 'umum';
}

// Tiap style: pembuka, kamera, lokasi, bukti relevan (EN untuk Flow, ID untuk
// storyboard), dan tiga line lisan pendek (hook <=5 kata, relate <=6, bukti
// <=5) supaya 10 detik padat tanpa jeda. {p} = nama pendek produk.
const S = (id, label, opening, camera, location, proofEn, proofId, hook, relate, proof, natural) =>
  ({ id, label, opening, camera, location, proofEn, proofId, hook, relate, proof, natural });

export const SCRIPT_STYLES = {
  fashion: [
    S('fashion-bukti-bergerak', 'Bukti bergerak', 'hasil akhir duluan sambil berjalan', 'handheld medium lalu mundur full body',
      'teras/area terang rumah, cahaya jendela natural',
      'the presenter already wearing the product walks two natural steps toward camera so its length, fall and coverage are proven in motion, then one relevant action close-up (hood over hijab, zipper pulled shut, pocket used, or water poured so it visibly runs off) for at most 2 seconds',
      'Sudah memakai produk sambil berjalan dua langkah; panjang, jatuhnya bahan dan coverage terlihat, lalu close-up aksi relevan (tudung di atas hijab / resleting / saku / air meluncur) maks 2 detik.',
      'Dipakai jalan, jatuhnya begini?', 'Panjangnya nutup, gerak tetap bebas.', 'Lihat, tetap rapi bergerak.',
      'suara kain dan langkah asli, tangan merapikan hijab/pakaian sekali, lipatan bergerak natural'),
    S('fashion-mirror-diary', 'Mirror diary', 'di depan cermin sambil merapikan', 'mirror shot lalu tilt turun full body',
      'kamar dengan cermin, cahaya pagi dari jendela',
      'the presenter checks the worn product in a mirror, camera tilts down the whole body so the fall of the fabric is seen, then she turns once and walks two steps; no standing catalogue pose',
      'Di depan cermin merapikan pakaian, kamera turun memperlihatkan jatuhnya bahan full body, berputar sekali lalu berjalan dua langkah.',
      'Di cermin kok begini jatuhnya?', 'Bahannya jatuh, nggak kaku.', 'Muter sekali, tetap rapi.',
      'pantulan cermin, tangan merapikan sekali, ekspresi lega sebelum bicara'),
    S('fashion-detail-test', 'Detail test', 'uji detail yang menjawab keraguan', 'close-up aksi lalu medium',
      'dekat jendela terang di rumah',
      'one honest detail test only: fabric held to window light to show thickness, zipper/button/pocket actually used, or sitting then standing to prove comfort; the result is visible, never a logo or still fabric macro',
      'Satu uji detail jujur: bahan ke cahaya jendela, resleting/kancing/saku benar-benar dipakai, atau duduk-berdiri membuktikan nyaman; hasil terlihat, bukan macro logo/kain diam.',
      'Detailnya berani diuji begini?', 'Yang sering ditanyakan, ini jawabannya.', 'Lihat hasilnya, beneran berfungsi.',
      'suara resleting/kancing asli, jari menunjuk tanpa menutup detail'),
    S('fashion-pov-pakai', 'POV pakai harian', 'POV tangan memakai lalu hasil', 'POV tangan lalu selfie medium',
      'kamar/ruang keluarga sehari-hari',
      'POV hands put on or adjust the product in real time, then the camera flips to a medium selfie showing the worn result while moving; eyes look at the product during the demo, at the lens only for hook and CTA',
      'POV tangan memakai/menyesuaikan produk, lalu kamera berbalik selfie medium memperlihatkan hasil dipakai sambil bergerak.',
      'Baru kupakai, langsung begini?', 'Buat harian, geraknya bebas.', 'Nih hasilnya dipakai beneran.',
      'gerakan handheld mikro, reframing kecil, bahasa lisan secukupnya'),
  ],
  rumah: [
    S('rumah-before-after', 'Before-after sudut', 'sudut berantakan jadi rapi', 'wide tripod lalu POV tangan',
      'sudut rumah yang benar-benar dipakai',
      'a visibly messy corner becomes tidy: POV hands put the real items in one by one with jump cuts, the lid clicks shut, final wide shot of the tidy result',
      'Sudut berantakan jadi rapi: POV tangan memasukkan barang asli satu per satu, tutup klik, wide shot hasil rapi.',
      'Sudut ini selalu berantakan.', 'Semua masuk, tutupnya klik.', 'Lihat, langsung rapi begini.',
      'barang rumah asli, suara klik tutup, sedikit clutter sebelum dibersihkan'),
    S('rumah-kapasitas', 'Tantangan kapasitas', 'semua barang di lantai masuk?', 'top-down ringan lalu medium',
      'lantai ruang keluarga',
      'all the items are shown on the floor first, then put in one by one and the product is closed without forcing and lifted/moved to prove it is practical',
      'Semua barang ditunjukkan di lantai, dimasukkan satu per satu, ditutup tanpa dipaksa lalu diangkat.',
      'Sebanyak ini muat nggak?', 'Masuk satu-satu, nggak dipaksa.', 'Tutup rapat, tetap gampang diangkat.',
      'jump cut mengikuti aksi, suara barang asli'),
    S('rumah-masalah-harian', 'Masalah kecil harian', 'masalah kecil yang relate', 'POV tangan close lalu wide hasil',
      'dapur/meja/wastafel sesuai produk',
      'one small daily mess (tangled cables, scattered spices, dirty sink) is fixed by actually using the product, close-up on the clean/tidy result only',
      'Satu kekacauan kecil harian dibereskan dengan memakai produknya; close-up hanya hasil bersih/rapinya.',
      'Yang begini bikin sebel, kan?', 'Sekali pakai, langsung beres.', 'Lihat hasilnya, bersih begini.',
      'tangan masuk frame, suara aksi asli, lingkungan dapur/meja nyata'),
    S('rumah-rutinitas', 'Rutinitas pagi', 'dipakai dalam rutinitas', 'handheld mengikuti gerak',
      'dapur/ruang keluarga pagi hari',
      'the product is used inside a real morning routine in one continuous flow, ending on the finished result in the room',
      'Produk dipakai dalam rutinitas pagi nyata satu alur, berakhir pada hasil jadi di ruangan.',
      'Rutinitasku jadi segampang ini?', 'Tinggal pakai, nggak ribet.', 'Hasilnya langsung kelihatan.',
      'cahaya pagi, gerakan natural, tidak ada pose katalog'),
  ],
  kecantikan: [
    S('cantik-swatch-wajah', 'Swatch ke wajah', 'warna di tangan vs di wajah', 'close-up tangan lalu medium wajah',
      'dekat jendela, cahaya natural konsisten',
      'the colour/texture is swatched on the hand, applied, blended, then shown on the face in the same natural light; before-after never changes lighting',
      'Warna/tekstur di tangan, diaplikasikan, dibaur, lalu hasil di wajah dengan cahaya natural yang sama.',
      'Di tangan belum tentu masuk.', 'Sekali oles, dibaur rata.', 'Hasilnya natural begini.',
      'tekstur kulit terlihat, suara aplikator, ekspresi saat melihat cermin'),
    S('cantik-rutinitas-cermin', 'Rutinitas cermin', 'wajah polos ke hasil', 'mirror shot medium',
      'meja rias/cermin kamar',
      'starting from a bare face in the mirror, one product step is shown and the finish is seen from normal distance, not only macro',
      'Mulai wajah polos di cermin, satu langkah produk ditunjukkan, hasil akhir dari jarak normal.',
      'Satu langkah aja, lihat bedanya.', 'Dipakai tipis, gampang diratakan.', 'Finish-nya begini di cahaya asli.',
      'cahaya jendela konsisten, gerakan membaur nyata'),
    S('cantik-uji-pemakaian', 'Uji pemakaian', 'uji tekstur/hasil', 'close-up aksi lalu medium',
      'meja dekat jendela',
      'an honest use test: pressed, blended or tissue-tested only when relevant, texture and result after the action are visible; no medical or permanent-change claim',
      'Uji pemakaian jujur: ditekan/dibaur/ditempel tisu bila relevan, tekstur dan hasil sesudah aksi terlihat.',
      'Berani diuji begini hasilnya?', 'Teksturnya ringan, cepat merata.', 'Lihat, tetap rapi sesudahnya.',
      'suara kemasan/aplikator asli, kulit tidak terlalu sempurna'),
    S('cantik-cahaya-natural', 'Cahaya natural', 'hasil di cahaya asli', 'selfie handheld dekat jendela',
      'depan jendela rumah',
      'the presenter turns slowly in window light so the finish and colour are proven in real light, ending looking at the lens',
      'Berputar pelan di cahaya jendela, finish dan warna terbukti di cahaya asli.',
      'Di cahaya asli begini warnanya?', 'Nggak perlu filter, lihat sendiri.', 'Warnanya menyatu, natural.',
      'handheld mikro, cahaya berubah natural saat berputar'),
  ],
  makanan: [
    S('makan-suara-dulu', 'Suara dulu', 'gigitan/kriuk detik pertama', 'close-up gigitan lalu medium reaksi',
      'meja makan/dapur rumah',
      'the first bite or crunch is heard at second 0, then the filling/texture is shown being pulled, dipped or spooned; reaction before explanation',
      'Gigitan/kriuk terdengar di detik 0, lalu isian/tekstur ditarik/dicelup/disendok; reaksi sebelum penjelasan.',
      'Dengar kriuknya dulu.', 'Sekali gigit, isiannya keluar.', 'Bumbunya nempel di semua sisi.',
      'suara kunyahan dan remah asli, ekspresi spontan'),
    S('makan-transformasi', 'Transformasi masak', 'mentah/frozen jadi matang', 'POV wajan lalu close-up hasil',
      'dapur yang benar-benar dipakai',
      'the raw/frozen product hits the pan, steam and colour change are visible, the result is lifted with spoon/chopsticks and bitten',
      'Produk mentah/frozen masuk wajan, uap dan perubahan warna terlihat, hasil diangkat lalu digigit.',
      'Dari wajan langsung begini?', 'Uapnya naik, warnanya berubah.', 'Gigitan pertama, teksturnya begini.',
      'uap asli, suara wajan/sendok beradu piring'),
    S('makan-reaksi-jujur', 'Reaksi jujur', 'aroma lalu gigitan pertama', 'medium reaksi lalu close-up tekstur',
      'meja makan rumah',
      'the presenter smells it, takes a first bite without talking over it, then shows the texture close; honest reaction, no exaggerated claim',
      'Mencium aroma, gigitan pertama tanpa ditimpa bicara, lalu tekstur dari dekat; reaksi jujur.',
      'Aromanya duluan yang nyampe.', 'Gigitan pertama, langsung kerasa.', 'Teksturnya begini, lihat sendiri.',
      'ekspresi spontan, jeda mikro reaksi 0,2 detik saja'),
    S('makan-pov-sajian', 'POV sajian', 'POV tangan menyajikan', 'POV tangan lalu medium',
      'dapur/meja makan',
      'POV hands plate/serve the food, sauce or filling is poured/pulled in close-up, then the presenter tastes it',
      'POV tangan menyajikan, saus/isian dituang/ditarik dari dekat, lalu dicicip.',
      'Disajikan begini, ngiler nggak?', 'Sausnya dituang, langsung nempel.', 'Dicicip, rasanya begini.',
      'suara sendok dan tuangan asli, dapur nyata'),
  ],
  gadget: [
    S('gadget-tantangan-tugas', 'Tantangan tugas', 'masalah terlihat lalu hilang', 'close-up masalah lalu POV tangan',
      'meja kerja/mobil sesuai produk',
      'the problem is clearly visible first, hands operate the gadget once, and the finished result is shown; never a long shot of the shape alone',
      'Masalah terlihat jelas, tangan mengoperasikan sekali, hasil tugas diperlihatkan; bukan lama memamerkan bentuk.',
      'Masalahnya jangan dibiarkan begini.', 'Sekali lewat, langsung beres.', 'Lihat hasilnya, bersih begini.',
      'suara klik/mesin asli, meja kerja nyata, skala dibanding tangan'),
    S('gadget-cara-lama-baru', 'Cara lama vs baru', 'cara lama ribet vs cara baru', 'medium dua aksi berurutan',
      'meja/ruang harian',
      'the old fiddly way is shown for one second, then the gadget does the same job in one motion, result compared in the same frame',
      'Cara lama ribet satu detik, lalu gadget menyelesaikan tugas yang sama satu gerakan, hasil dibandingkan satu frame.',
      'Cara lama ribet banget, kan?', 'Pakai ini, satu gerakan aja.', 'Bedanya langsung kelihatan.',
      'jump cut tegas, reaksi lega sebelum penjelasan'),
    S('gadget-pov-setup', 'POV setup', 'keluar tas langsung dipakai', 'POV tangan',
      'meja/tas harian',
      'the product comes out of a bag/drawer, is switched on or fitted, and immediately used for a real task; button/port close-up only while it is explained',
      'Produk keluar tas/laci, dinyalakan/dipasang, langsung dipakai tugas nyata; close-up tombol hanya saat dijelaskan.',
      'Keluar tas langsung bisa dipakai?', 'Nyalakan, langsung jalan.', 'Tugasnya selesai begini.',
      'lampu indikator dan suara klik asli, tangan mengoperasikan'),
    S('gadget-uji-cepat', 'Uji cepat', 'uji satu fitur utama', 'close-up aksi lalu medium hasil',
      'ruang harian terang',
      'one main feature is stress-tested honestly and the measurable/visible result is shown to the lens',
      'Satu fitur utama diuji jujur, hasil yang terlihat ditunjukkan ke kamera.',
      'Fitur ini beneran bekerja?', 'Diuji langsung, lihat sendiri.', 'Hasilnya begini, bukan janji.',
      'suara asli produk, tidak ada klaim di luar yang terlihat'),
  ],
  umum: [
    S('umum-bukti-langsung', 'Bukti langsung', 'bukti di detik pertama', 'close-up aksi lalu medium',
      'ruang harian terang',
      'the main proof action is already happening on the first frame and its result is visible before any explanation',
      'Aksi bukti utama sudah berjalan di frame pertama, hasilnya terlihat sebelum penjelasan.',
      'Lihat dulu buktinya.', 'Dipakai beneran, bukan pajangan.', 'Hasilnya langsung kelihatan.',
      'reaksi sebelum penjelasan, suara aksi asli'),
    S('umum-masalah-solusi', 'Masalah ke solusi', 'masalah relate lalu solusi', 'medium lalu POV tangan',
      'lingkungan pemakaian nyata',
      'a relatable daily problem is shown, the product solves it in the presenter hands, final result in frame',
      'Masalah harian yang relate ditunjukkan, produk menyelesaikannya di tangan, hasil akhir di frame.',
      'Yang begini sering kejadian, kan?', 'Pakai ini, langsung beres.', 'Lihat bedanya sekarang.',
      'lingkungan nyata, handheld mikro'),
    S('umum-pov-pakai', 'POV pakai', 'POV tangan memakai', 'POV tangan lalu selfie medium',
      'meja/ruang harian',
      'POV hands use the product for its real job, then a medium shot shows the result and the presenter reaction',
      'POV tangan memakai produk untuk tugas aslinya, lalu medium shot hasil dan reaksi.',
      'Kupakai langsung ya.', 'Caranya segampang ini.', 'Hasilnya begini, praktis.',
      'tangan masuk frame, mata ke produk saat demo'),
    S('umum-hasil-akhir', 'Hasil akhir duluan', 'hasil akhir lalu cara', 'medium hasil lalu close-up aksi',
      'ruang harian terang',
      'the finished result opens the video, then one short action shows how it was achieved, ending back on the result',
      'Hasil akhir membuka video, lalu satu aksi singkat menunjukkan caranya, kembali ke hasil.',
      'Hasilnya begini, caranya gampang.', 'Satu aksi aja, lihat.', 'Balik ke hasil, rapi begini.',
      'ekspresi puas natural, tidak ada pose diam'),
  ],
};

// Produk spesifik yang keraguan pembelinya sudah jelas dari namanya: buktinya
// disesuaikan, bukan close-up generik (jas hujan = air meluncur + tudung
// nutup hijab; tas = muat; sepatu = dipakai jalan).
const PRODUCT_PROOF = [
  [/jas hujan|raincoat|ponco/i, {
    hook: 'Hujan deras, gamisku tetap kering?', relate: 'Panjang, tudungnya nutup hijab.', proof: 'Airnya langsung meluncur, lihat.',
    tryLine: 'Tudungnya nutup hijab.', detailLine: 'Kancing, strip, talinya rapi.',
    proofEn: 'the presenter already wearing the raincoat under visible drizzle/sprayed water walks two steps so its length covers the gamis and the hood covers the hijab, then water is poured on the sleeve and visibly runs off, inside shown dry; never a logo close-up',
    proofId: 'Sudah memakai jas hujan di gerimis/semprotan air, berjalan dua langkah: panjang menutup gamis, tudung menutup hijab, lalu air dituang ke lengan dan meluncur, bagian dalam kering.',
  }],
  [/\btas\b|tote|ransel|backpack/i, {
    tryLine: 'Barang masuk satu-satu.', detailLine: 'Jahitannya rapi, talinya kuat.',
    proofEn: 'real daily items are put into the bag one by one until it is visibly full, it closes without forcing and is carried on the shoulder at true size',
    proofId: 'Barang harian asli dimasukkan satu per satu sampai terlihat penuh, ditutup tanpa dipaksa, lalu disandang dengan ukuran sebenarnya.',
  }],
  [/sepatu|sandal|sneakers/i, {
    tryLine: 'Dipakai jalan, tetap nyaman.', detailLine: 'Solnya lentur, jahitannya rapi.',
    proofEn: 'the presenter walks naturally in the shoes, bends the sole with one hand to show flexibility, then walks again; feet and shoes fully in frame',
    proofId: 'Berjalan natural memakai sepatunya, sol ditekuk satu tangan membuktikan lentur, lalu berjalan lagi; kaki utuh di frame.',
  }],
  [/mukena/i, {
    tryLine: 'Coverage-nya nutup, jatuhnya adem.', detailLine: 'Bahannya adem, jahitannya rapi.',
    proofEn: 'the presenter wears the mukena and moves through a gentle prayer-like bow so its length, coverage and fabric fall are proven in motion',
    proofId: 'Memakai mukena dan bergerak rukuk pelan: panjang, coverage dan jatuhnya bahan terbukti bergerak.',
  }],
  [/gamis|abaya|dress|tunik/i, {
    tryLine: 'Dipakai jalan, jatuhnya adem.', detailLine: 'Bahannya adem, jahitannya rapi.',
    proofEn: 'the presenter walks two steps and turns once wearing the garment so its length, coverage and fabric fall are proven in motion, full body in frame',
    proofId: 'Berjalan dua langkah dan berputar sekali memakai gamisnya: panjang, coverage dan jatuhnya bahan terbukti, full body.',
  }],
];

export function scriptStyle({ kind = 'barang', name = '', knowledge = '', seed = '' } = {}) {
  const sector = sectorOf(kind, name, knowledge);
  const styles = SCRIPT_STYLES[sector];
  // Langkah rotasi yang sama dengan CTA: slot berurutan satu profil selalu
  // pindah style berikutnya, draft yang sama selalu style yang sama.
  const index = ctaVariantIndex(seed, styles.length);
  const base = styles[index];
  const override = PRODUCT_PROOF.find(([pattern]) => pattern.test(`${name} ${knowledge}`))?.[1];
  const style = override ? { ...base, ...override } : base;
  return { ...style, sector, index, styleCount: styles.length };
}

export const NATURAL_HUMAN_RULES = 'NATURAL HUMAN STYLE: this must feel like a real Indonesian creator video, not a catalogue render. '
  + 'The presenter is already moving on the first frame, reaction (surprise, relief, curiosity) lands before the explanation, '
  + 'eyes look at the product while demonstrating and at the lens only for the hook and the CTA, spoken Indonesian is colloquial '
  + '("nih", "tuh", "begini" sparingly), the camera is handheld with micro-movement and small reframing, the real sound of the '
  + 'action is heard (zipper, click, water, spoon, crunch), skin/fabric/hijab are imperfect and lived-in, and there is never '
  + 'a silent gap longer than 0.3 seconds. Every spoken claim is proven by the visual in the same beat; a close-up shows an '
  + 'action and its result for at most 2 seconds, never a logo, still fabric, packaging or face alone. One problem, one main '
  + 'proof, one CTA only (checkout or comment, never both, never follow/share as well). No greeting naming the account owner, '
  + 'no price or discount spoken.';


// BRIEF TERKUNCI (Cak, 2026-12-19 sore, sesudah video tes storyboard Flow
// dinilai keren): background konsisten mengikuti background AKTIF ASIKO
// untuk hook/detail/CTA; hanya try-on + close-up bukti yang boleh pindah
// outdoor, dan itu pun hanya bila produknya memang dipakai/dibuktikan di
// luar. Produk indoor (mukena, gamis, skincare, dapur) semua scene di
// background aktif yang sama. Klasifikasi dari nama+pengetahuan produk
// saat briefing, bukan ditebak per scene.
const OUTDOOR_TRY_ON = [
  [/jas hujan|raincoat|ponco|payung/i, {
    mode: 'hybrid',
    tryOnEn: 'outdoors in visible heavy rain, side angle, the presenter walks slowly while rain drips from the hood/product edge and the inside stays dry',
    tryOnId: 'Di luar saat hujan deras, angle samping, berjalan pelan, air menetes dari tudung/produk dan bagian dalam tetap kering.',
    closeUpEn: 'outdoors in the rain, extreme close-up of water beading, streaming and dripping off the product surface while a hand shakes the water off',
    closeUpId: 'Di luar saat hujan, close-up air berbutir meluncur dan menetes dari permukaan produk, tangan mengibaskan airnya.',
  }],
  [/sepatu|sandal|sneakers|running|lari|hiking|gunung|trekking/i, {
    mode: 'outdoor',
    tryOnEn: 'outdoors on a clean walking path or running track, full feet in frame, the presenter walks or jogs naturally so fit and sole movement are proven',
    tryOnId: 'Di luar di jalan/track bersih, kaki utuh di frame, berjalan atau jogging natural membuktikan pas dan gerak solnya.',
    closeUpEn: 'outdoors on the same path/track, close-up of the sole bending and gripping the ground while walking, then the foot lifts cleanly',
    closeUpId: 'Di luar di jalan/track yang sama, close-up sol menekuk dan mencengkeram tanah saat berjalan, lalu kaki terangkat bersih.',
  }],
  [/fashion outdoor|jaket gunung|outdoor|renang|swim|sepeda|helm|kacamata hitam|sunscreen|tabir surya|camping|tenda/i, {
    mode: 'outdoor',
    tryOnEn: 'outdoors in the place this product is really used (park, street, poolside or trail as fits the product), natural daylight, the product used in motion',
    tryOnId: 'Di luar di tempat produk ini benar-benar dipakai (taman, jalan, tepi kolam, atau jalur sesuai produk), cahaya natural, produk dipakai bergerak.',
    closeUpEn: 'outdoors in that same place, relevant action close-up proving the product works there, result visible',
    closeUpId: 'Di luar di tempat yang sama, close-up aksi relevan membuktikan produk bekerja di sana, hasil terlihat.',
  }],
];

export function productEnvironment({ kind = 'barang', name = '', knowledge = '' } = {}) {
  const text = `${name} ${knowledge}`;
  const found = OUTDOOR_TRY_ON.find(([pattern]) => pattern.test(text))?.[1];
  if (found) return { ...found, outdoor: true };
  return {
    mode: 'indoor', outdoor: false,
    tryOnEn: 'in the exact active background location, the presenter tries on / uses the product in motion without leaving that room',
    tryOnId: 'Di background aktif yang sama, mencoba/memakai produk bergerak tanpa pindah ruangan.',
    closeUpEn: 'in the exact active background location, relevant action close-up with the result visible',
    closeUpId: 'Di background aktif yang sama, close-up aksi relevan dengan hasil terlihat.',
  };
}

const NAME_FILLER = new Set(['wanita','pria','premium','casual','elegan','terbaru','original','berkualitas','menggunakan','dengan','untuk','yang','dan','di','ini','itu','baru','best','seller','terlaris','murah','promo','gratis','ongkir','bahan','tebal','kuat','elastis']);
const NAME_DISTINCTIVE = /syar|waterproof|anti|busui|wudhu|jumbo|portable|lipat|instan|electric|elektrik|running|rayon/i;
const titleCaseWord = word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
/** Nama produk pendek yang disebut VO hook + teks thumbnail: maks 3 kata,
 * kata pembeda (Syar'i, Rayon, Running) dipertahankan. Responsif terhadap
 * jumlah kata nama produk: nama panjang dipadatkan, bukan dibaca utuh. */
export function shortProductName(name = '') {
  const words = String(name).replace(/[^\p{L}\p{N}\s'’-]/gu, ' ').split(/\s+/).filter(Boolean)
    .filter(word => !NAME_FILLER.has(word.toLowerCase()));
  if (!words.length) return 'Produk ini';
  const distinctive = words.slice(3).find(word => NAME_DISTINCTIVE.test(word));
  const chosen = distinctive ? [...words.slice(0, 2), distinctive] : words.slice(0, 3);
  return chosen.map(titleCaseWord).join(' ');
}

const wordsOf = line => String(line ?? '').trim().split(/\s+/).filter(Boolean);
const atMostWords = (line, max = 4) => {
  const words = wordsOf(line);
  if (words.length <= max) return String(line).trim();
  return words.slice(0, max).join(' ').replace(/[,;:]$/, '') + '.';
};
const TRY_LINES = {
  fashion: 'Dipakai bergerak, lihat jatuhnya.',
  rumah: 'Dipakai langsung, lihat hasilnya.',
  kecantikan: 'Dipakai langsung, lihat hasilnya.',
  makanan: 'Dicicip langsung, lihat teksturnya.',
  gadget: 'Dipakai langsung, lihat hasilnya.',
  umum: 'Dipakai langsung, lihat hasilnya.',
};

/** Lima line VO brief terkunci, masing-masing maks 4 kata supaya utuh
 * dalam scene final 2 detik (generate Flow 4 detik dipotong 0-2 detik):
 * hook menyebut nama produk, try-on, close-up bukti, detail, satu CTA. */
const shortCta = (line, maxWords) => {
  if (wordsOf(line).length <= maxWords) return line;
  if (/MAU/.test(line)) return 'Ketik MAU ya!';
  if (/keranjang/i.test(line)) return 'Cek keranjang kuning!';
  if (/komen/i.test(line)) return 'Tulis di komentar!';
  if (/checkout/i.test(line)) return 'Klik produk, checkout!';
  if (/simpan/i.test(line)) return 'Simpan videonya ya!';
  return atMostWords(line, maxWords);
};
export function lockedSceneLines({ style, productName = '', ctaLine = 'Cek keranjang kuning!', maxWords = 4 } = {}) {
  const short = shortProductName(productName);
  return {
    hook: `${short} ini!`,
    tryOn: atMostWords(style?.tryLine ?? TRY_LINES[style?.sector] ?? TRY_LINES.umum, maxWords),
    proof: atMostWords(style?.proof ?? 'Lihat hasilnya, beneran berfungsi.', maxWords),
    detail: atMostWords(style?.detailLine ?? 'Detailnya rapi, lihat dekat.', maxWords),
    cta: shortCta(ctaLine, maxWords),
  };
}

export const LOCKED_BRIEF_RULES = 'LOCKED BRIEF (owner-approved 2026-12-19): five separate scenes with visibly different footage '
  + '(hook, try-on/use, relevant close-up proof, product detail, CTA), never one long talking shot. '
  + 'Hook, detail and CTA stay in the exact active ASIKO background location (same room, layout, colours and light; only the camera angle changes). '
  + 'Try-on and the proof close-up move outdoors ONLY when the product is really used/proven outdoors (raincoat in rain, running shoes on a path/track, outdoor fashion outside); '
  + 'indoor products never leave the active background. The hook voice-over names the product. No price spoken.';
