export const id = {
  brand: 'Asiko', tagline: 'Satu brief. Video jadi. Tayang tepat waktu.',
  nav: {workflow:'Cara kerja', features:'Fitur', testimonials:'Testimoni', prices:'Harga', faq:'FAQ', login:'Masuk', start:'Mulai gratis'},
  demo: 'Mode demo · data contoh', disconnected: 'Belum terhubung', ai: 'Dibuat dengan AI',
  menu: [
    {label:'Ringkasan',href:'/dashboard',icon:'overview'},
    {label:'Konten saya',href:'/dashboard/content',icon:'content'},
    {label:'Pustaka Visual',href:'/dashboard/visual',icon:'visual'},
    {label:'Ruang Tinjau',href:'/dashboard/review',icon:'review'},
    {label:'Jadwal posting',href:'/dashboard/schedule',icon:'calendar'},
    {label:'Affiliate',href:'/dashboard/affiliate',icon:'affiliate'},
    {label:'Paket & tagihan',href:'/dashboard/billing',icon:'billing'},
    {label:'Pengaturan',href:'/dashboard/settings',icon:'settings'},
  ],
  faq: [
    {q:'Apakah saya perlu PC sendiri?',a:'Video dirender lewat Asiko Connector dan akun Google Flow milik Anda, di PC atau VPS. PC diutamakan bila menyala dan siap; saat PC mati, VPS mengambil antrean otomatis.'},
    {q:'Berapa kredit Flow yang terpakai untuk satu video?',a:'Default render 360p agar hemat kredit. Video 10 detik brief terkunci dibuat 5 scene terpisah (tiap scene digenerate 4 detik lalu dipotong), estimasi 20 kredit di 360p dan 60 kredit di 720p. Asiko menampilkan estimasi ini sebelum render; tagihan akhir mengikuti penawaran Flow saat render.'},
    {q:'Berapa durasi video yang bisa dibuat?',a:'8, 10, 15, 20, 25, atau 30 detik. Default 10 detik brief terkunci: 5 scene terpisah (hook nama produk, try-on, close-up bukti, detail, CTA) di 360p, estimasi 20 kredit, thumbnail krem arch dari frame hasil video 0,1 detik di awal.'},
    {q:'Apakah Asiko langsung posting ke TikTok?',a:'Ya. Asiko mengunggah video ke akun TikTok Anda sesuai jadwal, lengkap dengan keranjang kuning bila produknya terhubung ke TikTok Shop. Anda tidak perlu mengunggah manual.'},
    {q:'Apakah saya bisa meninjau konten sebelum tayang?',a:'Bisa. Naskah, caption, dan CTA bisa ditinjau dan diubah sebelum jadwal tiba, dan hasil video bisa diputar di menu Produksi. Konten buatan AI selalu diberi label.'},
    {q:'Apa yang saya dapatkan di paket Free?',a:'1 profil dan akun TikTok, 3 video per bulan, 1 akun Flow per pool, penjadwalan 1 kali per minggu, dan penyimpanan 500 MB. Video paket Free memakai watermark Asiko.'},
    {q:'Bagaimana program affiliate Asiko bekerja?',a:'Anda mendapat komisi satu tingkat dari pembayaran pertama referral yang memenuhi syarat. Komisi ditahan 7 hari, dan pencairan mulai Rp100.000.'},
  ],
};
