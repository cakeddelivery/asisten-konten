import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Logo } from '@/components/ui';

const documents = {
  privacy: {title:'Kebijakan privasi Asiko',text:'Asiko menyimpan data akun Anda (nama lengkap, email dari Google, nomor WhatsApp, username, dan kata sandi dalam bentuk hash) serta isi ruang kerja (profil bisnis, produk, briefing, caption, dan jadwal) di server Asiko dengan enkripsi. Email dan WhatsApp dipakai untuk konfirmasi pembayaran, pengingat, invoice, dan informasi akses akun. Foto produk yang Anda unggah tersimpan di browser Anda. Foto karakter dan API key Gemini Anda disimpan terenkripsi di server Asiko; API key tidak pernah ditampilkan lagi. Saat Gemini tersambung, isi brief, produk, dan foto karakter dikirim ke Google memakai key Anda sendiri dan tunduk pada ketentuan Google; pada key gratis, Google dapat memakai data itu untuk mengembangkan layanannya. Admin Asiko dapat melihat data akun untuk dukungan dan pengelolaan paket.'},
  terms: {title:'Syarat & ketentuan',text:'Akun Asiko dibuat dengan akun Google dan identitas yang benar. Paket mengikuti harga dan batas yang tertera di halaman harga; paket berbayar aktif setelah pembayaran dikonfirmasi admin. Konten yang dibuat memakai AI diberi label, dan Anda bertanggung jawab atas konten yang diposting ke akun TikTok Anda. Admin dapat menonaktifkan akun yang menyalahgunakan layanan.'},
  flow: {title:'Penggunaan Google Flow',text:'Asiko merender video dengan akun Google Flow milik pengguna melalui Asiko Connector di PC pengguna. Asiko tidak menyediakan atau membagikan akun Flow antarpengguna. Biaya dan kuota kredit Flow mengikuti akun Flow Anda; Asiko menampilkan perkiraan kredit sebelum render.'},
};
export default async function Legal({params}: {params:Promise<{document:string}>}) {
  const {document} = await params;
  if (!Object.hasOwn(documents,document)) notFound();
  const copy = documents[document as keyof typeof documents];
  return <main className="entry-page"><Logo/><article className="work-card"><h1>{copy.title}</h1><p>{copy.text}</p><p><Link href="/" className="text-link">Kembali ke beranda</Link></p></article></main>;
}
