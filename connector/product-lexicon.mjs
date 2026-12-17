// WHAT KIND OF THING IS BEING SOLD, AND THE WORDS THAT FIT IT.
// A drink is drunk ("minum", "seruput") and is "seger", never "bagus"; food is eaten ("makan", "cicip") and is
// "enak", "gurih", never "dipakai"; a service is booked and is "rapi", "beres". Every spoken line, call to action
// and caption Asiko writes, by template or by AI, goes through this: the kind is read from the business profile's
// category, the product's name and description, and the persona. Lines a writer produces with a word that does not
// fit the kind are refused (see misfit), so a drink can never be called "bagus" again.
// Shared by the server (captions, AI prompts) and the connector (spoken lines in the video prompt): plain JS.

const W = String.raw;
// Words of eating and tasting: wrong for anything that is not eaten or drunk.
const FOOD_WORDS = W`enak|lezat|gurih|nikmat|renyah|kriuk|garing|lumer|kenyang|juicy|pedes|pedas|manis|asin|nendang|mantul|makan|dimakan|cicip|dicicip|cicipin|santap|disantap|minum|diminum|seruput|teguk|seger|segar|nyegerin|haus|lapar`;
// Words of using, wearing and handling an object: wrong for something eaten or drunk.
const USE_WORDS = W`pakai|dipakai|kepakai|pake|dipake|kepake|pemakaian|bagus|awet|nyaman|adem|rapi|kokoh|solid|jahitan|bahannya|kualitas bahan|tahan lama|berat|ringan dibawa|dioles|oles`;

// Each kind: how its buyer enjoys it (verbs), how it is praised, words that must never describe it, the spoken
// lines for each beat of the video (short: each fits the beat's speaking time), what the presenter does on camera
// (English, for the video model), and the call to action per channel (video line, caption sentence).
// `{p}` in a line is the product's short name.
export const KINDS = {
  makanan: {
    label: 'Makanan', how: 'dimakan', verbs: ['makan', 'cicip', 'santap', 'nyobain'],
    praise: ['enak', 'gurih', 'nendang', 'juara', 'lezat', 'empuk', 'bumbunya meresap', 'porsinya mantap'],
    avoid: W`pakai|dipakai|kepakai|pake|dipake|kepake|bagus|awet|nyaman|adem|kokoh|solid|jahitan|bahannya|diminum|seruput|teguk|tahan lama|dioles`,
    lines: {
      payoff: ['Enak banget. Serius.', 'Gurihnya nendang!', 'Juara, sumpah!', 'Bumbunya meresap banget.'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat porsinya!'],
      actOut: ['Lihat isinya, penuh banget.', 'Uapnya masih ngebul, lihat.', 'Lihat teksturnya, empuk.'],
      tryIt: ['Aku cicip ya. Hmm, enak!', 'Suapan pertama… gurih banget!', 'Aku makan dulu. Mantap!'],
      spec: ['Porsinya pas, bikin kenyang.', 'Bumbunya meresap sampai dalam.', 'Isiannya banyak banget.'],
      detail: ['Empuk, nggak alot.', 'Renyah di luar.', 'Kuahnya kental, gurih.'],
      proof: ['Nambah lagi, ah.', 'Habis, bersih!', 'Bikin nagih.'],
      showcase: ['Ini dia, {p}.', 'Wajib cicip, {p}.'],
    },
    hooks: { UMKM_OFFLINE: ['{p}? Wajib cicip!', '{p}, juara banget!'], SELLER: ['Ini {p}. Cicipin!', '{p}, gurih parah!'], AFFILIATOR: ['{p} ini nagih!', 'Cobain {p} ini!', 'Spill {p} favoritku!', 'Tunggu! {p} beda.'] },
    act: {
      hook: 'sets {product} down on the table toward the lens with a satisfying clink, steam rising',
      tryIt: '{subject} takes a real bite of {product}, chews, and reacts honestly with a pleased nod.',
      actOut: '{subject} breaks {product} open or lifts a spoonful so the inside, the steam and the texture are seen up close.',
      detail: '{subject} holds {product} close to the lens so its texture, sauce and steam are seen.',
      proof: '{subject} takes a second bite, clearly enjoying it.',
    },
    cta: {
      'Keranjang kuning': ['Pesan di keranjang kuning!', 'Cek keranjang kuning ya.'],
      WhatsApp: ['Pesan lewat WhatsApp, ya.', 'Order via WhatsApp bawah.'],
      'Lokasi outlet': ['Mampir makan, lokasi bawah!', 'Lokasi di bawah, mampir!'],
      Reservasi: ['Reservasi meja lewat link.'],
      Website: ['Menu lengkap di website.'],
    },
    caption: {
      'Keranjang kuning': 'Pesan sekarang lewat keranjang kuning, ya.', WhatsApp: 'Pesan lewat WhatsApp, bisa diantar.',
      'Lokasi outlet': 'Simpan lokasinya dan mampir makan ke outlet kami.', Reservasi: 'Reservasi meja lewat link, biar nggak kehabisan tempat.',
      Website: 'Lihat menu lengkapnya di website kami.',
    },
  },
  minuman: {
    label: 'Minuman', how: 'diminum', verbs: ['minum', 'seruput', 'teguk', 'nyobain'],
    praise: ['seger', 'nyegerin', 'dinginnya pas', 'manisnya pas', 'creamy', 'wangi', 'mantap'],
    avoid: W`pakai|dipakai|kepakai|pake|dipake|kepake|bagus|awet|nyaman|kokoh|solid|jahitan|bahannya|makan|dimakan|santap|disantap|gurih|renyah|kriuk|garing|kenyang|tahan lama|dioles`,
    lines: {
      payoff: ['Seger banget. Serius.', 'Nyegerin parah!', 'Manisnya pas banget.'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat warnanya!'],
      actOut: ['Lihat esnya, dingin banget.', 'Aduk dulu, lihat warnanya.', 'Lihat lapisannya, cantik.'],
      tryIt: ['Aku seruput ya. Seger!', 'Tegukan pertama… nyegerin!', 'Aku minum dulu. Mantap!'],
      spec: ['Manisnya pas, nggak eneg.', 'Dinginnya pas di tenggorokan.', 'Aromanya wangi banget.'],
      detail: ['Creamy, nggak encer.', 'Esnya melimpah.', 'Wanginya kerasa.'],
      proof: ['Seruput lagi, ah.', 'Habis sekali teguk!', 'Bikin nagih.'],
      showcase: ['Ini dia, {p}.', 'Wajib coba, {p}.'],
    },
    hooks: { UMKM_OFFLINE: ['{p}? Seger parah!', 'Haus? Coba {p}!'], SELLER: ['Ini {p}. Seger!', 'Haus? Ada {p}!'], AFFILIATOR: ['{p} ini nagih!', 'Cobain {p} ini!', 'Haus? Cobain {p}!', 'Tunggu! {p} beda.'] },
    act: {
      hook: 'puts the cold cup of {product} down toward the lens, ice rattling and condensation on the glass',
      tryIt: '{subject} takes a slow sip of {product} from the cup or straw and reacts honestly, refreshed.',
      actOut: '{subject} stirs or shakes {product} so the ice, the colour and the layers are seen, then lifts it to the lens.',
      detail: '{subject} holds {product} up to the light so its colour, ice and condensation are seen up close.',
      proof: '{subject} takes another sip, eyes closed for a second, clearly refreshed.',
    },
    cta: {
      'Keranjang kuning': ['Pesan di keranjang kuning!', 'Cek keranjang kuning ya.'],
      WhatsApp: ['Pesan lewat WhatsApp, ya.', 'Order via WhatsApp bawah.'],
      'Lokasi outlet': ['Yuk mampir, lokasi bawah!', 'Lokasi di bawah, mampir!'],
      Reservasi: ['Reservasi tempat lewat link.'],
      Website: ['Menu lengkap di website.'],
    },
    caption: {
      'Keranjang kuning': 'Pesan sekarang lewat keranjang kuning, ya.', WhatsApp: 'Pesan lewat WhatsApp, bisa diantar dingin.',
      'Lokasi outlet': 'Simpan lokasinya dan mampir ngadem di outlet kami.', Reservasi: 'Reservasi tempat lewat link.',
      Website: 'Lihat menu lengkapnya di website kami.',
    },
  },
  kecantikan: {
    label: 'Kecantikan & perawatan', how: 'dipakai di kulit/wajah/rambut', verbs: ['pakai', 'oles', 'aplikasikan', 'ratakan'],
    praise: ['ringan', 'cepat meresap', 'nggak lengket', 'lembap', 'wanginya lembut', 'hasilnya natural', 'blend-nya gampang'],
    avoid: FOOD_WORDS.replace(/\|seger\|segar\|nyegerin/, '').replace(/\|manis/, ''),
    lines: {
      payoff: ['Ringan banget. Serius.', 'Langsung meresap!', 'Nggak lengket sama sekali.'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat teksturnya!'],
      actOut: ['Lihat teksturnya, ringan.', 'Sedikit aja cukup.', 'Lihat, gampang diratakan.'],
      tryIt: ['Aku oles ya. Lembut!', 'Aku pakai dulu. Meresap!', 'Ratakan… hasilnya natural!'],
      spec: ['Teksturnya ringan, cepat meresap.', 'Wanginya lembut, nggak menyengat.', 'Kemasannya praktis dibawa.'],
      detail: ['Lembut di kulit.', 'Nggak bikin lengket.', 'Hasilnya natural.'],
      proof: ['Lihat bedanya.', 'Kulitnya kelihatan segar.', 'Hasilnya rapi, natural.'],
      showcase: ['Ini dia, {p}.', 'Andalanku, {p}.'],
    },
    hooks: {
      AFFILIATOR: ['Spill {p} andalanku!', 'Cobain {p} ini!', 'Lagi cari {p}?', 'Rutinku pakai {p}!'],
      SELLER: ['Lagi cari {p}?', 'Lihat {p} ini!', 'Kenalan sama {p}!'],
    },
    act: {
      tryIt: '{subject} applies a little {product} to the back of {possessive} hand or cheek, blends it in, and shows the result to the lens.',
      actOut: '{subject} opens {product} and shows its texture on a fingertip, close to the lens.',
      detail: '{subject} tilts {possessive} hand in the light so the blended {product} is seen up close.',
    },
    cta: {}, caption: {},
  },
  fashion: {
    label: 'Fashion', how: 'dipakai/dikenakan', verbs: ['pakai', 'kenakan', 'padu-padan', 'coba'],
    praise: ['adem', 'jatuhnya bagus', 'pas di badan', 'bahannya lembut', 'jahitannya rapi', 'gampang dipadukan', 'kece'],
    avoid: FOOD_WORDS.replace(/\|seger\|segar\|nyegerin/, '').replace(/enak\|/, ''),
    lines: {
      payoff: ['Adem banget. Serius.', 'Jatuhnya cakep!', 'Pas di badan!'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat modelnya!'],
      actOut: ['Lihat bahannya, lembut.', 'Jahitannya rapi semua.', 'Lihat detail kancingnya.'],
      tryIt: ['Aku pakai ya. Adem!', 'Aku coba dulu. Pas!', 'Muter dulu… cakep, kan?'],
      spec: ['Lihat bahannya dari dekat.', 'Jahitannya rapi sampai dalam.', 'Ukurannya pas di badan.'],
      detail: ['Halus, nggak kasar.', 'Jatuhnya bagus.', 'Warnanya cakep.'],
      proof: ['Dipakai seharian, nyaman.', 'Gampang dipadukan.', 'Cocok buat harian.'],
      showcase: ['Ini dia, {p}.', 'Outfit andalan, {p}.'],
    },
    hooks: {
      AFFILIATOR: ['Spill {p} favoritku!', 'OOTD pakai {p}!', 'Lagi cari {p}?', 'Cobain {p} ini!', '{p}, cakep banget!', 'Nemu {p} kece!'],
      SELLER: ['{p}, baru datang!', 'Lagi cari {p}?', 'Lihat {p} ini!', '{p}, modelnya cakep!'],
    },
    act: {
      tryIt: '{subject} holds {product} against {possessive} body or wears it, turns once to show how it falls, and reacts honestly.',
      actOut: '{subject} shows the fabric, the stitching and the inside of {product} up close to the lens.',
      detail: '{subject} runs {possessive} fingers over the fabric of {product} so its texture and finish are seen up close.',
    },
    cta: {}, caption: {},
  },
  kesehatan: {
    label: 'Kesehatan & herbal', how: 'dikonsumsi sesuai aturan', verbs: ['minum', 'konsumsi', 'seduh'],
    praise: ['praktis', 'rasanya bersahabat', 'gampang diminum', 'bahannya alami', 'kemasannya praktis'],
    avoid: W`bagus|awet|kokoh|solid|jahitan|gurih|renyah|kriuk|garing|lezat|nendang|sembuh|menyembuhkan|obat segala|ampuh|dijamin|100%`,
    lines: {
      payoff: ['Praktis banget. Serius.', 'Gampang diminum!', 'Rasanya bersahabat.'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat kemasannya!'],
      actOut: ['Lihat, tinggal seduh.', 'Takarannya jelas di sini.', 'Kemasannya rapat, higienis.'],
      tryIt: ['Aku minum ya. Enak!', 'Aku seduh dulu. Gampang!', 'Rutin tiap pagi.'],
      spec: ['Takarannya jelas, praktis.', 'Bahannya tertulis lengkap.', 'Kemasan kecil, gampang dibawa.'],
      detail: ['Gampang larut.', 'Aromanya lembut.', 'Rasanya nggak pahit.'],
      proof: ['Rutin tiap pagi.', 'Udah jadi kebiasaan.', 'Praktis buat keluarga.'],
      showcase: ['Ini dia, {p}.', 'Andalan keluarga, {p}.'],
    },
    hooks: {},
    act: {
      tryIt: '{subject} prepares {product} as directed on the pack, takes a sip, and nods calmly.',
      actOut: '{subject} opens {product} and shows the contents and the label to the lens.',
    },
    cta: {}, caption: {},
  },
  elektronik: {
    label: 'Elektronik & gadget', how: 'dipakai/dinyalakan', verbs: ['pakai', 'nyalakan', 'colok', 'coba'],
    praise: ['kenceng', 'responsif', 'baterainya awet', 'suaranya jernih', 'gampang dipakai', 'ringkas'],
    avoid: FOOD_WORDS.replace(/enak\|/, ''),
    lines: {
      payoff: ['Kenceng banget. Serius.', 'Responsif parah!', 'Gampang banget dipakai.'],
      reveal: ['{p}, lihat ini.', 'Ini dia {p}.', 'Lihat bentuknya!'],
      actOut: ['Lihat isi kotaknya, lengkap.', 'Colok, langsung nyala.', 'Lihat tombolnya, simpel.'],
      tryIt: ['Aku nyalain ya. Kenceng!', 'Aku coba dulu. Responsif!', 'Langsung jalan, lihat!'],
      spec: ['Baterainya awet seharian.', 'Ukurannya ringkas, gampang dibawa.', 'Suaranya jernih banget.'],
      detail: ['Bodinya kokoh.', 'Tombolnya empuk.', 'Layarnya jernih.'],
      proof: ['Dipakai seharian, aman.', 'Nggak panas.', 'Kokoh, solid.'],
      showcase: ['Ini dia, {p}.', 'Andalanku, {p}.'],
    },
    hooks: {},
    act: {
      tryIt: '{subject} switches on {product} and uses its main feature, showing the screen or the result to the lens.',
      actOut: '{subject} unboxes {product} and shows what is inside to the lens.',
    },
    cta: {}, caption: {},
  },
  rumah_tangga: {
    label: 'Perlengkapan rumah', how: 'dipakai sehari-hari di rumah', verbs: ['pakai', 'coba', 'gunakan'],
    praise: ['praktis', 'awet', 'kokoh', 'gampang dibersihkan', 'hemat tempat', 'rapi'],
    avoid: FOOD_WORDS.replace(/enak\|/, ''),
    lines: {}, hooks: {}, act: {}, cta: {}, caption: {},
  },
  kerajinan: {
    label: 'Kerajinan & dekorasi', how: 'dipajang/dipakai sebagai hiasan atau hadiah', verbs: ['pajang', 'hias', 'hadiahkan'],
    praise: ['detailnya halus', 'unik', 'handmade', 'cantik dipajang', 'rapi', 'awet'],
    avoid: FOOD_WORDS.replace(/enak\|/, ''),
    lines: {
      payoff: ['Cantik banget. Serius.', 'Unik, cuma satu!', 'Detailnya halus banget.'],
      actOut: ['Lihat detail anyamannya.', 'Dikerjakan tangan, rapi.', 'Lihat motifnya, halus.'],
      tryIt: ['Aku pajang ya. Cantik!', 'Taruh sini… pas banget!', 'Ruangan langsung beda!'],
    },
    hooks: {},
    act: {
      tryIt: '{subject} places {product} on a shelf or table as decoration, steps back and admires it.',
      actOut: '{subject} turns {product} slowly in {possessive} hands so the handmade details are seen up close.',
    },
    cta: {}, caption: {},
  },
  otomotif: {
    label: 'Otomotif', how: 'dipasang/dipakai di kendaraan', verbs: ['pasang', 'ganti', 'pakai'],
    praise: ['presisi', 'kokoh', 'awet', 'pas dipasang', 'tarikan enteng', 'mesin halus'],
    avoid: FOOD_WORDS.replace(/enak\|/, ''),
    lines: {
      payoff: ['Presisi banget. Serius.', 'Pas, langsung terpasang!', 'Tarikannya enteng!'],
      tryIt: ['Aku pasang ya. Pas!', 'Pasang dulu… presisi!', 'Langsung beda rasanya!'],
    },
    hooks: {},
    act: { tryIt: '{subject} fits {product} onto the vehicle and shows it firmly in place.' },
    cta: {}, caption: {},
  },
  jasa: {
    label: 'Jasa/layanan', how: 'dipesan sebagai layanan', verbs: ['pesan', 'booking', 'konsultasi', 'pakai jasa'],
    praise: ['rapi', 'cepat', 'beres', 'profesional', 'tepat waktu', 'ramah', 'transparan'],
    avoid: FOOD_WORDS.replace(/enak\|/, '') + W`|barangnya`,
    lines: {
      payoff: ['Beres, rapi. Serius.', 'Cepat dan tuntas!', 'Hasilnya rapi banget.'],
      reveal: ['Ini layanan kami.', 'Lihat hasil kerjanya.', 'Ini cara kerjanya.'],
      actOut: ['Lihat, prosesnya rapi.', 'Dikerjakan teliti, satu-satu.', 'Semua dicek satu-satu.'],
      tryIt: ['Lihat hasilnya. Rapi!', 'Sebelum dan sesudahnya, beda!', 'Beres dalam sekejap!'],
      spec: ['Tepat waktu, harga jelas.', 'Dikerjakan tenaga berpengalaman.', 'Bisa konsultasi dulu.'],
      detail: ['Teliti sampai detail.', 'Rapi sampai ujung.', 'Bersih, tuntas.'],
      proof: ['Pelanggan balik lagi.', 'Banyak yang puas.', 'Aman, terpercaya.'],
      showcase: ['Ini dia hasilnya.', 'Siap bantu kamu.'],
    },
    hooks: { SERVICE: ['Bantu kamu, sekarang.', 'Ribet? Serahkan kami.', 'Butuh {p}? Sini!'], UMKM_OFFLINE: ['Butuh {p}? Sini!', '{p}? Serahkan kami.'] },
    act: {
      tryIt: '{subject} shows a real finished result of the service, comparing it briefly with the before state.',
      actOut: '{subject} demonstrates one step of the service carefully, hands busy at the work, close to the lens.',
      detail: '{subject} points out one finished detail of the work up close to the lens.',
    },
    cta: {
      WhatsApp: ['Konsultasi lewat WhatsApp, ya.', 'Chat WhatsApp di bawah.'],
      Website: ['Info lengkap di website ya.'],
      Reservasi: ['Booking jadwal lewat link.'],
      'Lokasi outlet': ['Lokasi di bawah, mampir!'],
    },
    caption: {
      WhatsApp: 'Konsultasi dulu lewat WhatsApp, gratis tanya-tanya.', Website: 'Lihat layanan dan jadwalnya di website kami.',
      Reservasi: 'Booking jadwalmu lewat link reservasi.', 'Lokasi outlet': 'Simpan lokasinya dan datang langsung ke tempat kami.',
    },
  },
  pendidikan: {
    label: 'Pendidikan/kursus', how: 'diikuti sebagai kelas/program', verbs: ['belajar', 'ikut kelas', 'daftar'],
    praise: ['gampang dipahami', 'pengajarnya sabar', 'materinya praktis', 'kelasnya seru', 'jadwalnya fleksibel'],
    avoid: FOOD_WORDS.replace(/enak\|/, '') + W`|barangnya|awet|kokoh|jahitan`,
    lines: {
      payoff: ['Gampang dipahami. Serius.', 'Belajarnya seru!', 'Langsung bisa praktik.'],
      reveal: ['Ini program kami.', 'Lihat kelasnya.', 'Begini cara belajarnya.'],
      tryIt: ['Lihat, langsung paham!', 'Coba satu soal… bisa!', 'Praktik langsung, seru!'],
      spec: ['Kelas kecil, lebih fokus.', 'Jadwalnya fleksibel.', 'Materinya langsung dipakai.'],
    },
    hooks: { SERVICE: ['Mau jago? Sini!', 'Belajar {p}? Gampang!'], UMKM_OFFLINE: ['Belajar {p}? Gampang!'] },
    act: {
      tryIt: '{subject} explains one simple point on a whiteboard or notebook, then smiles to the lens as it clicks.',
      actOut: '{subject} shows the learning material or the classroom to the lens.',
    },
    cta: { WhatsApp: ['Daftar lewat WhatsApp, ya.'], Website: ['Daftar lewat website ya.'], Reservasi: ['Daftar kelas lewat link.'], 'Lokasi outlet': ['Lokasi di bawah, mampir!'] },
    caption: { WhatsApp: 'Daftar atau tanya jadwal kelas lewat WhatsApp.', Website: 'Daftar dan lihat jadwal kelas di website kami.',
      Reservasi: 'Amankan kursimu lewat link pendaftaran.', 'Lokasi outlet': 'Simpan lokasinya dan datang langsung lihat kelasnya.' },
  },
  hospitality: {
    label: 'Penginapan & tempat', how: 'dikunjungi/diinapi', verbs: ['menginap', 'berkunjung', 'mampir', 'staycation'],
    praise: ['nyaman', 'bersih', 'adem', 'view-nya cakep', 'tenang', 'strategis', 'instagramable'],
    avoid: W`gurih|renyah|kriuk|garing|lumer|kenyang|dimakan|diminum|seruput|teguk|pakai|dipakai|kepakai|awet|kokoh|jahitan|bahannya`,
    lines: {
      payoff: ['Nyaman banget. Serius.', 'Tenang, adem!', 'Bersih banget!'],
      reveal: ['Ini dia tempatnya.', 'Lihat suasananya.', 'Lihat view-nya!'],
      actOut: ['Lihat kamarnya, bersih.', 'Buka tirai… view-nya!', 'Lihat sudut ini.'],
      tryIt: ['Rebahan dulu ya. Nyaman!', 'Duduk sini… tenang banget!', 'Betah, sumpah!'],
      spec: ['Lokasinya strategis banget.', 'Kamarnya luas, bersih.', 'Fasilitasnya lengkap.'],
      detail: ['Bersih sampai sudut.', 'Seprainya wangi.', 'Suasananya tenang.'],
      proof: ['Pengin balik lagi.', 'Betah lama-lama.', 'Cocok buat liburan.'],
      showcase: ['Ini dia, {p}.', 'Tempat favoritku, {p}.'],
    },
    hooks: { UMKM_OFFLINE: ['{p}? Nyaman parah!', 'Cari tempat tenang? Sini!'], SERVICE: ['Butuh tempat? Sini!'] },
    act: {
      hook: 'opens the door or the curtains of {product} toward the lens, light flooding in',
      tryIt: '{subject} sits or lies back in the room or space, relaxing, clearly comfortable.',
      actOut: '{subject} walks through the space and shows the room and its view to the lens.',
      detail: '{subject} points out one clean, well-kept detail of the space up close.',
    },
    cta: { WhatsApp: ['Booking lewat WhatsApp, ya.'], Reservasi: ['Reservasi kamar lewat link.'], 'Lokasi outlet': ['Lokasi di bawah, mampir!'], Website: ['Booking lewat website ya.'] },
    caption: { WhatsApp: 'Booking atau tanya ketersediaan lewat WhatsApp.', Reservasi: 'Reservasi lewat link, sebelum penuh.',
      'Lokasi outlet': 'Simpan lokasinya dan mampir langsung.', Website: 'Cek ketersediaan dan booking di website kami.' },
  },
  hiburan: {
    label: 'Hiburan & sewa', how: 'dimainkan/disewa', verbs: ['main', 'sewa', 'seru-seruan'],
    praise: ['seru', 'lengkap', 'lancar', 'bikin betah', 'rame'],
    avoid: W`gurih|renyah|kriuk|garing|lumer|kenyang|dimakan|diminum|seruput|teguk|jahitan|bahannya`,
    lines: {
      payoff: ['Seru banget. Serius.', 'Mainnya lancar!', 'Bikin betah!'],
      actOut: ['Lihat, gamenya lengkap.', 'Colok, langsung main.', 'Lihat setnya, lengkap.'],
      tryIt: ['Aku main dulu. Seru!', 'Satu ronde dulu… seru!', 'Lancar, nggak ngelag!'],
    },
    hooks: {},
    act: { tryIt: '{subject} plays with {product} for a moment, clearly enjoying it, reacting to the screen.' },
    cta: { WhatsApp: ['Sewa lewat WhatsApp, ya.'], 'Lokasi outlet': ['Lokasi di bawah, mampir!'], Reservasi: ['Booking lewat link, ya.'] },
    caption: { WhatsApp: 'Sewa atau tanya jadwal lewat WhatsApp.', 'Lokasi outlet': 'Simpan lokasinya dan mampir main.', Reservasi: 'Booking jadwal main lewat link.' },
  },
  barang: {
    label: 'Barang', how: 'dipakai', verbs: ['pakai', 'coba', 'gunakan'],
    praise: ['bagus', 'rapi', 'awet', 'kokoh', 'praktis', 'worth it'],
    avoid: FOOD_WORDS.replace(/enak\|/, ''),
    lines: {}, hooks: {}, act: {}, cta: {}, caption: {},
  },
};

// The generic lines (any object): the renderer's own original lines, kept for a kind without its own.
const GENERIC_LINES = {
  payoff: ['Mantap banget. Serius.', 'Worth it, sumpah!', 'Suka banget!'],
  reveal: ['{p}, lihat ini.', 'Ini dia {p}.'],
  actOut: ['Bahannya begini, rapi semua.', 'Lihat isinya, lengkap.'],
  tryIt: ['Aku coba ya. Hmm, bagus!', 'Aku pakai dulu. Praktis!'],
  spec: ['Ukurannya pas, tutupnya rapat.', 'Kokoh, nggak ringkih.'],
  detail: ['Halus, nggak kasar.', 'Rapi sampai ujung.'],
  proof: ['Beratnya pas, solid.', 'Kokoh di tangan.'],
  showcase: ['Ini dia, {p}.'],
};
const GENERIC_CTA = {
  'Keranjang kuning': ['Cek keranjang kuning ya.', 'Klik keranjang kuning, ya.', 'Ada di keranjang kuning!', 'Checkout di keranjang kuning!', 'Langsung klik keranjang kuning!'],
  WhatsApp: ['Chat WhatsApp di bawah.'], Website: ['Info lengkap di website ya.'],
  'Lokasi outlet': ['Lokasi di bawah, mampir!'], Reservasi: ['Reservasi lewat link bawah.'],
};
// Hooks for any product, per persona, when the kind has none of its own. At most two words besides the product's
// short name (itself at most two words), so a hook is said in under two seconds; none claims something unknown
// ("baru buka", "diskon").
const GENERIC_HOOKS = {
  AFFILIATOR: ['Lagi cari {p}?', 'Kenapa {p} ini beda?', 'Ternyata {p} bisa gini!', 'Manfaat {p}? Lihat ini!', 'Stop scroll! {p}!', 'Tunggu! {p} beda.'],
  SELLER: ['Lagi cari {p}?', 'Kenapa {p} ini beda?', 'Ternyata {p} bisa gini!', 'Manfaat {p}? Lihat ini!', '{p}, cek dulu!'],
  SERVICE: ['Bantu kamu, sekarang.', 'Ribet? Serahkan kami.', 'Butuh {p}? Sini!'],
  UMKM_OFFLINE: ['{p}? Mampir sini!', 'Lagi cari {p}?', 'Ada {p} di sini!', 'Kenalan sama {p}!'],
};
// Short words for the 8 s video, which says every line in at most four words.
const SHORT_CTA = {
  'Keranjang kuning': ['Cek keranjang kuning ya.', 'Klik keranjang kuning, ya.', 'Ada di keranjang kuning!', 'Checkout di keranjang kuning!'],
  WhatsApp: ['Chat WhatsApp di bawah.', 'Pesan lewat WhatsApp, ya.'], Website: ['Cek website kami, ya.'],
  'Lokasi outlet': ['Lokasi di bawah, mampir!'], Reservasi: ['Reservasi lewat link bawah.'],
};
const GENERIC_CAPTION = {
  'Keranjang kuning': 'Cek detail dan harga di keranjang kuning, ya.', WhatsApp: 'Tanya ketersediaan dan ongkir lewat WhatsApp.',
  Website: 'Cek detail lengkap di website kami.', Reservasi: 'Pesan jadwalmu lewat link reservasi.', 'Lokasi outlet': 'Simpan lokasi dan mampir ke outlet kami.',
};

// WHICH KIND: the product's own words first (a "Es Teh" in a profile set to Kuliner is a drink), then the profile's
// category, then the persona (a service persona sells a service).
const RULES = [
  ['minuman', /\b(es\s|es$|jus|juice|kopi|coffee|teh|tea|thai tea|boba|susu|milk|milkshake|smoothie|soda|sirup|sirop|wedang|jamu gendong|cendol|dawet|lemon(ade)?|matcha|latte|cappuccino|americano|espresso|cokelat panas|minuman|drink|beverage|air mineral|kelapa muda)\b/i],
  ['makanan', /\b(nasi|mie|mi|bakso|soto|sate|ayam|bebek|ikan|seafood|udang|cumi|rawon|pecel|gado|rujak|martabak|roti|kue|cake|donat|pizza|burger|kebab|dimsum|siomay|batagor|cilok|seblak|gorengan|keripik|kerupuk|camilan|snack|sambal|rendang|gudeg|lontong|ketoprak|bakmi|pempek|tahu|tempe|geprek|penyet|steak|pasta|sushi|ramen|lalapan|nugget|frozen food|makanan|kuliner|menu|warung|lauk|bolu|brownies|cookies|pisang|lumpia|risol|pastel|manuk|burung)\b/i],
  ['kecantikan', /\b(skincare|serum|toner|moisturi[sz]er|pelembap|sunscreen|sunblock|facial wash|sabun muka|cleanser|masker wajah|lipstik|lipstick|lip|bedak|foundation|cushion|makeup|make up|maskara|eyeliner|parfum|parfume|perfume|body lotion|lotion|shampo|sampo|conditioner|hair|kosmetik|kecantikan|salon|nail|kuku)\b/i],
  ['kesehatan', /\b(suplemen|vitamin|herbal|madu|jamu|habbatussauda|minyak kayu putih|obat|kesehatan|probiotik|kolagen|collagen|teh herbal)\b/i],
  ['fashion', /\b(baju|kaos|kemeja|blouse|gamis|abaya|kaftan|tunik|khimar|bergo|dress|rok|celana|jeans|hoodie|jaket|sweater|hijab|jilbab|kerudung|pashmina|mukena|sepatu|sandal|sneakers|tas|dompet|topi|kaus kaki|batik|outfit|fashion|pakaian|busana|piyama|daster)\b/i],
  ['elektronik', /\b(hp|handphone|smartphone|iphone|android|tablet|laptop|earphone|headset|tws|speaker|charger|powerbank|kabel|kamera|smartwatch|jam pintar|lampu led|router|elektronik|gadget|mouse|keyboard|monitor|printer)\b/i],
  ['hiburan', /\b(playstation|ps[1-5]|playbox|rental ps|konsol|game|billiard|biliar|karaoke|futsal|sewa mainan|odong)\b/i],
  ['hospitality', /\b(hotel|homestay|villa|penginapan|guest ?house|kos|kost|resort|glamping|camping ground|wisata|kafe tempat|ruang meeting|gedung|venue)\b/i],
  ['pendidikan', /\b(kursus|les|bimbel|bimbingan|kelas|training|pelatihan|workshop|sekolah|tahfidz|mengaji|privat|bootcamp)\b/i],
  ['otomotif', /\b(oli|ban|velg|knalpot|sparepart|suku cadang|aki|helm|spion|jok|cover motor|kampas)\b/i],
  ['jasa', /\b(jasa|servis|service|bengkel|cuci|laundry|reparasi|perbaikan|pasang|instalasi|desain|design|fotografi|foto produk|catering|katering|antar|kurir|delivery|cleaning|pijat|potong rambut|barbershop|konsultan|konsultasi|sewa mobil|rental mobil|travel|tour|wedding|event|ekspedisi|titip)\b/i],
  ['kerajinan', /\b(kerajinan|handmade|anyaman|rajut|souvenir|suvenir|dekorasi|hiasan|pajangan|lukisan|keramik|gerabah|ukiran|tenun)\b/i],
  ['rumah_tangga', /\b(panci|wajan|teflon|piring|gelas|toples|rak|sapu|pel|kasur|bantal|sprei|seprai|gorden|perabot|furnitur|meja|kursi|lemari|dapur|rumah tangga|alat masak|blender|rice cooker|kompor)\b/i],
];
const BY_CATEGORY = {
  kuliner: 'makanan', fashion: 'fashion', kecantikan: 'kecantikan', kesehatan: 'kesehatan', kerajinan: 'kerajinan', otomotif: 'otomotif',
  'rumah tangga': 'rumah_tangga', pendidikan: 'pendidikan', hospitality: 'hospitality', 'retail lokal': 'barang', elektronik: 'elektronik',
};

// `input`: { persona, category, name, knowledge }. Returns a KINDS key.
export function productKind(input = {}) {
  const name = String(input.name ?? input.title ?? '');
  const knowledge = String(input.knowledge ?? '').slice(0, 400);
  const category = String(input.category ?? '').trim().toLowerCase();
  const service = input.persona === 'SERVICE';
  // The name says it most clearly; the description only when the name says nothing.
  for (const text of [name, knowledge]) {
    const hit = RULES.find(([, pattern]) => pattern.test(text));
    if (!hit) continue;
    const kind = hit[0];
    // A service persona that names a thing ("servis AC", "cuci sepatu") sells the service, not the thing.
    if (service && !['pendidikan', 'hospitality', 'hiburan', 'jasa'].includes(kind) && RULES.find(([id]) => id === 'jasa')[1].test(`${name} ${knowledge}`)) return 'jasa';
    // A culinary outlet whose menu item is not recognised by name is still food, unless it is clearly a drink.
    if (category === 'kuliner' && !['makanan', 'minuman'].includes(kind) && text === knowledge) return 'makanan';
    return kind;
  }
  if (BY_CATEGORY[category]) return service && !['pendidikan', 'hospitality'].includes(BY_CATEGORY[category]) ? 'jasa' : BY_CATEGORY[category];
  return service ? 'jasa' : 'barang';
}

// A small, stable choice: the same draft always gets the same words; another draft (or another angle) other ones.
export function pick(list, seed, salt = '') {
  if (!list?.length) return undefined;
  let hash = 2166136261;
  for (const char of String(seed) + '|' + salt) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return list[hash % list.length];
}

const fill = (line, product) => line.replaceAll('{p}', product);
export const kindOf = kind => KINDS[kind] ?? KINDS.barang;

// The spoken line for a beat of the video, for this kind of product (with the generic line as fallback).
export function beatLine(kind, beat, product, seed) {
  const own = kindOf(kind).lines?.[beat];
  const line = pick(own?.length ? own : GENERIC_LINES[beat], seed, beat);
  return line ? fill(line, product) : undefined;
}
export function hookLine(kind, persona, product, seed) {
  const own = kindOf(kind).hooks?.[persona];
  const list = own?.length ? own : GENERIC_HOOKS[persona] ?? GENERIC_HOOKS.SELLER;
  return fill(pick(list, seed, 'hook'), product);
}
// CTA ROTATION (Cak, 2026-12-17): not every video ends "cek keranjang
// kuning". Variants rotate deterministically per draft/profile: the seed
// carries profile + scheduled time, so consecutive slots of one profile
// never repeat the same CTA, while the same draft always renders the same
// line (caption and spoken CTA stay aligned). Comment CTAs never promise
// a reply or a price: "cek harga berapa" asks what the viewer sees.
export const CTA_ROTATION = [
  { id: 'harga-komen', line: 'Coba cek kamu dapat harga berapa, tulis di komen!', short: 'Cek harga, komen ya!',
    caption: 'Coba cek kamu dapat harga berapa di keranjang kuning, tulis di komen ya.' },
  { id: 'ketik-mau', line: 'Kalau mau produk ini, ketik MAU di komentar!', short: 'Ketik MAU di komentar!',
    caption: 'Kalau mau produk ini, ketik MAU di komentar. Detailnya ada di keranjang kuning.' },
  { id: 'keranjang', line: 'Cek keranjang kuning ya.', short: 'Cek keranjang kuning ya.',
    caption: 'Cek detail dan harga di keranjang kuning, ya.' },
  { id: 'warna-komen', line: 'Kamu tim warna apa? Tulis di komentar!', short: 'Komen warna favoritmu!',
    caption: 'Kamu tim warna apa? Tulis di komentar, pilihannya ada di keranjang kuning.' },
  { id: 'checkout', line: 'Klik produknya, langsung checkout ya!', short: 'Klik produk, checkout ya!',
    caption: 'Klik produk di keranjang kuning, langsung checkout sebelum kehabisan.' },
  { id: 'tanya-komen', line: 'Ada yang mau ditanya? Komen aja, sekalian cek keranjang kuning!', short: 'Tanya di komen ya!',
    caption: 'Ada yang mau ditanya? Tulis di komentar, sekalian cek keranjang kuning.' },
  { id: 'simpan', line: 'Simpan dulu videonya, cek keranjang kuning nanti!', short: 'Simpan, cek keranjang kuning!',
    caption: 'Simpan dulu videonya biar nggak hilang, cek keranjang kuning kapan saja.' },
  { id: 'klik-keranjang', line: 'Langsung klik keranjang kuning!', short: 'Klik keranjang kuning!',
    caption: 'Langsung klik keranjang kuning untuk lihat detail dan harganya.' },
];
export function ctaVariantIndex(seed, count = CTA_ROTATION.length) {
  const text = String(seed ?? '');
  // Seed shape "profile|2026-12-18T13:00:00.000Z|draft": the scheduled
  // hour is the rotation step, offset per profile, so back-to-back slots
  // of one profile always move to the next variant.
  const at = /\d{4}-\d{2}-\d{2}T\d{2}/.exec(text);
  const profile = text.split('|')[0] ?? '';
  let hash = 0;
  for (const ch of profile) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  if (at) return (Math.floor(Date.parse(at[0] + ':00:00Z') / 3600_000) + hash) % count;
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % count;
}
export function ctaVariant(seed) { return CTA_ROTATION[ctaVariantIndex(seed)]; }
export function shortCtaLine(cta, seed) {
  if (!cta || cta === 'Keranjang kuning') return ctaVariant(seed).short;
  return pick(SHORT_CTA[cta] ?? SHORT_CTA['Keranjang kuning'], seed, 'cta');
}

// WHAT THE PRODUCT IS WORTH, in its own facts. Lines of at most four words, each said only when the product's name
// or description (product knowledge) states that fact: the material, a feature, a certificate. Nothing is added
// that the seller did not write. A negated fact ("tidak busui friendly") is skipped.
const FACTS = [
  // The choice on offer: how many colours, which sizes.
  [/\b(\d{1,2}) ?(pilihan )?(warna|varian warna)\b/i, match => `Ada ${match[1]} pilihan warna!`],
  [/\b(?:size|ukuran)\s*([SMLX]{1,4}|\d{2})\s*(?:-|–|sampai|s\.?d\.?|hingga|to)\s*([SMLX]{1,4}|\d{2})\b/i, match => `Size ${match[1].toUpperCase()} sampai ${match[2].toUpperCase()}!`],
  [/\b(rayon|viscose)\b/i, 'Bahannya rayon, adem.'],
  [/\b(katun|cotton)\b/i, 'Bahannya katun, adem.'],
  [/\blinen\b/i, 'Bahannya linen, adem.'],
  [/\bvoal\b/i, 'Bahannya voal, adem.'],
  [/\bair ?flow\b/i, 'Bahan airflow, adem.'],
  [/\bcrinkle\b/i, 'Bahan crinkle, anti kusut.'],
  [/\bceruti\b/i, 'Bahan ceruti, jatuhnya cantik.'],
  [/\b(wolfis|wolvis|wollpeach)\b/i, 'Bahannya wolfis, adem.'],
  [/\bjersey\b/i, 'Bahannya jersey, melar.'],
  [/\bsatin\b/i, 'Bahan satin, kilaunya cantik.'],
  [/\b(moscrepe|moss ?crepe)\b/i, 'Bahan moscrepe, jatuhnya cantik.'],
  [/\btoyobo\b/i, 'Bahannya toyobo, adem.'],
  [/\bbusui\b/i, 'Busui friendly, praktis!'],
  [/\bwudh?u\b/i, 'Wudhu friendly, praktis!'],
  [/\b(tidak|nggak|gak|anti) ?(me)?nerawang\b/i, 'Nggak nerawang, aman!'],
  [/\b(anti ?kusut|tidak (mudah |gampang )?kusut)\b/i, 'Anti kusut, praktis!'],
  [/\ball ?size\b/i, 'All size, pas!'],
  [/\b(jumbo|big ?size|xxl)\b/i, 'Ada ukuran jumbo!'],
  [/\boversize\b/i, 'Modelnya oversize, santai!'],
  [/\b(layer|lapis|tumpuk)\b/i, 'Modelnya berlapis, elegan!'],
  [/\b(saku|kantong|kantung)\b/i, 'Ada sakunya, praktis!'],
  [/\b(resleting|ritsleting|zipper|sleting)\b/i, 'Ada resletingnya, praktis!'],
  [/\bbpom\b/i, 'Sudah terdaftar BPOM.'],
  [/\bhalal\b/i, 'Sudah bersertifikat halal.'],
  [/\bniacinamide\b/i, 'Ada niacinamide-nya!'],
  [/\bspf ?\d+/i, 'Ada SPF-nya, lho!'],
  [/\bnon[- ]?comedogenic\b/i, 'Non-comedogenic, lho!'],
  [/\btanpa pengawet\b/i, 'Tanpa pengawet, lho!'],
  [/\bhomemade\b/i, 'Homemade, bikin sendiri!'],
  [/\bgula aren\b/i, 'Pakai gula aren!'],
  [/\bgaransi\b/i, 'Ada garansinya, tenang!'],
  [/\b(waterproof|anti air|tahan air)\b/i, 'Tahan air, lho!'],
  [/\b(lipat|foldable)\b/i, 'Bisa dilipat, praktis!'],
  [/\b(rechargeable|bisa dicas)\b/i, 'Bisa dicas, praktis!'],
  [/\bstainless\b/i, 'Bahannya stainless, awet.'],
  [/\banti ?uv\b/i, 'Bahannya anti UV!'],
  [/\b(renda|brukat|lace)\b/i, 'Ada detail rendanya!'],
  [/\b(bordir|sulam)\b/i, 'Ada detail bordirnya!'],
  [/\b(tahan panas|panas (dan |& |\/ ?)?dingin)\b/i, 'Tahan panas dan dingin!'],
  [/\banti ?bocor\b/i, 'Anti bocor, aman!'],
];
// A fact written in the negative ("tidak busui", "belum BPOM") is not a selling point.
const NEGATED = /\b(tidak|bukan|belum|nggak|gak|non|tanpa)\s*$/i;
export function valueLines(name = '', knowledge = '') {
  const text = `${name} . ${String(knowledge ?? '').slice(0, 1500)}`;
  const lines = [];
  for (const [pattern, line] of FACTS) {
    const match = pattern.exec(text);
    if (!match || NEGATED.test(text.slice(Math.max(0, match.index - 10), match.index))) continue;
    const said = typeof line === 'function' ? line(match) : line;
    if (!lines.includes(said)) lines.push(said);
  }
  return lines;
}
// What the presenter does in a beat, for this kind (English, for the video model), or undefined for the default.
export function beatAction(kind, beat, c, product) {
  const text = kindOf(kind).act?.[beat];
  return text ? text.replaceAll('{subject}', c.subjectCap).replaceAll('{possessive}', c.possessive).replaceAll('{product}', product) : undefined;
}
export function ctaLineFor(kind, cta, seed) {
  if (!cta || cta === 'Keranjang kuning') return ctaVariant(seed).line;
  const own = kindOf(kind).cta?.[cta];
  return pick(own?.length ? own : GENERIC_CTA[cta] ?? GENERIC_CTA['Keranjang kuning'], seed, 'cta');
}
export function captionCta(kind, cta, seed) {
  if (!cta || cta === 'Keranjang kuning') return ctaVariant(seed).caption;
  return kindOf(kind).caption?.[cta] ?? GENERIC_CAPTION[cta] ?? `Info dan pemesanan: ${cta}.`;
}

// The word in `text` that does not fit this kind of product, or undefined when every word fits.
export function misfit(text, kind) {
  const avoid = kindOf(kind).avoid;
  if (!avoid) return undefined;
  const match = new RegExp(`(?<![\\p{L}\\p{N}])(${avoid})(?![\\p{L}\\p{N}])`, 'iu').exec(String(text ?? ''));
  return match ? match[1].toLowerCase() : undefined;
}

// The rules a writer (AI) gets for this kind, in Indonesian.
export function lexiconRules(kind) {
  const k = kindOf(kind);
  const banned = k.avoid.split('|').filter(word => !word.includes(' ') || word.length < 18).slice(0, 18).join(', ');
  return [
    `Jenis produk: ${k.label} (${k.how}). Pakai kosakata yang benar untuk jenis ini.`,
    `Kata kerja yang tepat: ${k.verbs.join(', ')}. Kata pujian yang tepat (variasikan, jangan diulang): ${k.praise.join(', ')}.`,
    `DILARANG memakai kata ini karena tidak cocok untuk ${k.label.toLowerCase()}: ${banned}.`,
  ].join('\n');
}

// FASHION THAT IS WORN: the presenter wears the product in its own place (a dress replaces the reference's clothes,
// shoes only the shoes) and keeps the rest of the reference look. A hijab of the reference stays, unless the product
// is itself a hijab. Bags, wallets and other carried things are held, not worn. Returns undefined when not worn.
const WEAR = [
  ['hijab', /\b(hijab|jilbab|kerudung|pashmina|bergo|khimar|ciput)\b/i, 'the hijab'],
  ['full', /\b(gamis|dress|abaya|kaftan|mukena|daster|piyama|setelan|jumpsuit|overall|kebaya|baju kurung|one ?set)\b/i, 'the whole outfit (the hijab or hair stays as described)'],
  ['outer', /\b(jaket|jacket|hoodie|sweater|cardigan|blazer|outer|rompi|vest|parka|bomber)\b/i, 'the outer layer (jacket/blazer)'],
  ['top', /\b(kaos|kaus|t-?shirt|kemeja|blouse|tunik|atasan|polo|crop top|batik|baju koko)\b/i, 'the top'],
  ['bottom', /\b(celana|jeans|rok|skirt|kulot|legging|jogger|sarung)\b/i, 'the trousers or skirt'],
  ['feet', /\b(sepatu|sneakers|sandal|heels|flat shoes|slip on|boots|selop)\b/i, 'the shoes'],
  ['head', /\b(topi|cap|beanie|peci|songkok)\b/i, 'the headwear'],
];
export function wornSlot(kind, name = '', knowledge = '') {
  if (kind !== 'fashion') return undefined;
  for (const text of [String(name), String(knowledge).slice(0, 300)]) {
    const hit = WEAR.find(([, pattern]) => pattern.test(text));
    if (hit) return { slot: hit[0], replaces: hit[2] };
  }
  return undefined;
}

// WHO IS WATCHING: the word the presenter calls the viewer, as sellers on TikTok do ("Cek keranjang kuning, Bun!").
// Chosen in Produksi akun, or by Asiko from the product and its audience: mothers are "Bun", young buyers "Guys",
// men "Bang", Muslim women's fashion "Bun" or "Kak", everyone else "Kak". 'none' leaves the viewer unnamed.
export const GREETINGS = ['Kak', 'Bun', 'Sis', 'Guys', 'Bestie', 'Bang', 'Gan'];
export function greetingFor({ greeting, kind, name = '', knowledge = '', audience = '' } = {}, seed = '') {
  if (greeting === 'none') return undefined;
  if (GREETINGS.includes(greeting)) return greeting;
  const text = `${name} ${String(knowledge).slice(0, 600)} ${audience}`.toLowerCase();
  if (/\b(remaja|gen ?z|mahasiswa|mahasiswi|anak muda|anak kos|kuliah|pelajar)\b/.test(text)) return 'Guys';
  if (/\b(ibu|bunda|mama|mom|moms|busui|bumil|ibu hamil|bayi|balita|mpasi|anak)\b/.test(text)) return 'Bun';
  if (/\b(pria|cowok|laki-laki|bapak|ayah|men|cowo)\b/.test(text)) return 'Bang';
  if (kind === 'fashion' && /\b(gamis|abaya|mukena|hijab|jilbab|kerudung|khimar|pashmina|syar'?i|muslimah|tunik)\b/.test(text)) return pick(['Bun', 'Kak'], seed, 'greeting');
  return 'Kak';
}
// The call to action with the viewer's name, in at most four words (8 s videos).
const SHORT_CTA_GREETING = {
  'Keranjang kuning': ['Cek keranjang kuning, {g}!', 'Klik keranjang kuning, {g}!', 'Ke keranjang kuning, {g}!'],
  WhatsApp: ['Chat WhatsApp, {g}!'], Website: ['Cek website, {g}!'], 'Lokasi outlet': ['Lokasi di bawah, {g}!'], Reservasi: ['Reservasi sekarang, {g}!'],
};
export function shortCtaWithGreeting(cta, greeting, seed) {
  return pick(SHORT_CTA_GREETING[cta] ?? SHORT_CTA_GREETING['Keranjang kuning'], seed, 'cta').replace('{g}', greeting);
}
// A longer call to action with the viewer's name: "Cek keranjang kuning ya." -> "Cek keranjang kuning, Kak!"
export function withGreeting(line, greeting) {
  const base = String(line).trim().replace(/[,\s]*\bya\b[.!?]*$/i, '').replace(/[.!?,\s]+$/, '');
  return `${base}, ${greeting}!`;
}
// ASK FOR A COMMENT (15 s and longer): a question the viewer can answer, never a promise Asiko cannot keep (Asiko
// does not reply to comments). A product with colours asks for the favourite colour.
export function commentAsk(name = '', knowledge = '', seed = '') {
  const colours = /\bwarna\b/i.test(`${name} ${knowledge}`);
  return pick(colours ? ['Komen warna favoritmu!', 'Tulis warna incaranmu, ya!'] : ['Ada pertanyaan? Komen, ya!', 'Tanya-tanya di komen, ya!'], seed, 'comment');
}
