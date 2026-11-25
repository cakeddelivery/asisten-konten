export const id = {
  brand: 'AsKO', tagline: 'Asisten konten siap 24 jam kerja, Anda tinggal terima hasilnya.',
  nav: {workflow:'Cara kerja', features:'Fitur', audience:'Untuk siapa', prices:'Harga', faq:'FAQ', login:'Masuk', start:'Mulai gratis'},
  demo: 'Mode demo · data contoh', disconnected: 'Belum terhubung', ai: 'Dibuat dengan AI',
  menu: [
    {label:'Ringkasan',href:'/dashboard',icon:'overview'},
    {label:'Konten saya',href:'/dashboard/content',icon:'content'},
    {label:'Pustaka Visual',href:'/dashboard/visual',icon:'visual'},
    {label:'Ruang Tinjau',href:'/dashboard/review',icon:'review'},
    {label:'Jadwal posting',href:'/dashboard/schedule',icon:'calendar'},
    {label:'Virtual office',href:'/dashboard/office',icon:'office'},
    {label:'Affiliate',href:'/dashboard/affiliate',icon:'affiliate'},
    {label:'Paket & tagihan',href:'/dashboard/billing',icon:'billing'},
    {label:'Pengaturan',href:'/dashboard/settings',icon:'settings'},
  ],
  faq: [
    {q:'Apakah saya perlu punya akun Google Flow sendiri?',a:'Ya. AsKO menggunakan akun Google Flow milik Anda untuk membuat video. AsKO tidak menyediakan atau membagikan akun Flow antarpengguna. Biaya dan kuota Google Flow mengikuti akun Anda.'},
    {q:'Apakah AsKO bisa langsung posting ke TikTok?',a:'Posting menggunakan koneksi OAuth dan izin resmi TikTok. Selama audit aplikasi belum disetujui, posting dibatasi ke mode privat (SELF_ONLY). Pada website demo ini, koneksi dan posting nyata belum diaktifkan.'},
    {q:'Apa yang saya dapatkan di paket Free?',a:'Anda mendapat 1 profil, 3 video per bulan, 1 akun Flow per pool, penjadwalan 1 kali per minggu, dan penyimpanan 500 MB. Video paket Free menggunakan watermark AsKO. Kuota Flow tetap mengikuti akun Anda.'},
    {q:'Bagaimana cara membayar paket berlangganan?',a:'Pembayaran MVP menggunakan transfer bank atau QRIS dengan nominal unik. Unggah bukti, lalu konfirmasikan via WhatsApp. Admin memverifikasi pembayaran pada jam kerja dengan target rata-rata di bawah 30 menit. Detail pembayaran nyata belum tersedia pada demo.'},
    {q:'Apakah saya bisa meninjau konten sebelum diposting?',a:'Tentu. Anda bisa meninjau naskah, caption, dan CTA sebelum memilih jadwal. Konten buatan AI selalu diberi label. Anda tetap memegang keputusan akhir.'},
    {q:'Bagaimana keamanan akun dan data saya?',a:'Arsitektur produksi mensyaratkan enkripsi token, pembatasan akses berdasarkan peran, serta log akses admin yang dapat Anda lihat. Demo ini tidak meminta atau menyimpan token TikTok, kredensial Flow, maupun bukti pembayaran.'},
  ],
};
