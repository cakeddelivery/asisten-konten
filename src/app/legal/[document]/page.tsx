import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Logo } from '@/components/ui';

const documents = {
  privacy: {title:'Privasi demo Asiko',text:'Ruang kerja menyimpan profil demo, briefing, caption, jadwal, dan kode affiliate latihan di penyimpanan lokal browser. Anda bisa menghapusnya melalui pengaturan data situs. Gambar contoh dan font di landing page dimuat dari layanan eksternal.'},
  terms: {title:'Ketentuan penggunaan demo',text:'Demo tersedia untuk mencoba alur Asiko. Paket yang ditampilkan mengikuti PRD. Pembayaran, langganan aktif, dan posting ke TikTok memerlukan layanan produksi.'},
  flow: {title:'Penggunaan Google Flow',text:'Rancangan Asiko menggunakan akun Google Flow milik pengguna dan tidak membagikan akun antarpengguna. Demo tidak menyambungkan akun Google Flow atau meminta token. Dokumen persetujuan produksi akan tersedia sebelum integrasi diaktifkan.'},
};
export default async function Legal({params}: {params:Promise<{document:string}>}) {
  const {document} = await params;
  if (!Object.hasOwn(documents,document)) notFound();
  const copy = documents[document as keyof typeof documents];
  return <main className="entry-page"><Logo/><article className="work-card"><h1>{copy.title}</h1><p>{copy.text}</p><p><Link href="/" className="text-link">Kembali ke beranda</Link></p></article></main>;
}
