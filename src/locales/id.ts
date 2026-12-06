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
    {q:'Apakah saya perlu PC sendiri?',a:'Ya. Video dirender di PC Anda lewat Asiko Connector dan akun Google Flow milik Anda. Selama PC dan Connector menyala, antrean berjalan sendiri. Saat PC mati, antrean menunggu dan dilanjutkan otomatis.'},
    {q:'Berapa kredit Flow yang terpakai untuk satu video?',a:'Estimasinya 3 kredit per detik di 720p dan 1 kredit per detik di 360p. Video 10 detik 720p sekitar 30 kredit. Asiko menampilkan estimasi ini sebelum render; tagihan akhir mengikuti penawaran Flow saat render.'},
    {q:'Berapa durasi video yang bisa dibuat?',a:'8, 10, 15, 20, 25, atau 30 detik. Video 8 detik paling hemat (24 kredit di 720p) dan berisi 3 kalimat pendek. Setiap video dipotong menjadi paling banyak 4 klip, lalu disambung dan diedit otomatis dengan hook di detik pertama.'},
    {q:'Apakah Asiko langsung posting ke TikTok?',a:'Ya. Asiko mengunggah video ke akun TikTok Anda sesuai jadwal, lengkap dengan keranjang kuning bila produknya terhubung ke TikTok Shop. Anda tidak perlu mengunggah manual.'},
    {q:'Apakah saya bisa meninjau konten sebelum tayang?',a:'Bisa. Naskah, caption, dan CTA bisa ditinjau dan diubah sebelum jadwal tiba, dan hasil video bisa diputar di menu Produksi. Konten buatan AI selalu diberi label.'},
    {q:'Apa yang saya dapatkan di paket Free?',a:'1 profil dan akun TikTok, 3 video per bulan, 1 akun Flow per pool, penjadwalan 1 kali per minggu, dan penyimpanan 500 MB. Video paket Free memakai watermark Asiko.'},
    {q:'Bagaimana program affiliate Asiko bekerja?',a:'Anda mendapat komisi satu tingkat dari pembayaran pertama referral yang memenuhi syarat. Komisi ditahan 7 hari, dan pencairan mulai Rp100.000.'},
  ],
};
