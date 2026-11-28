import type { Brief } from './domain';
import type { Product } from './catalog';

function hashtag(value: string) {
  const parts = value.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
  return parts.slice(0,5).map(part=>part.charAt(0).toUpperCase()+part.slice(1)).join('').slice(0,48);
}

const usefulTerms = (value:string) => {
  const stop=new Set(['dengan','untuk','yang','dari','pada','dalam','adalah','atau','kamu','anda','kami','area','ini','itu','bisa','lebih','sangat','agar','free','ongkir','di','dan','buat','cocok']);
  return (value.match(/[\p{L}\p{N}]+/gu)??[]).filter(word=>word.length>2&&!stop.has(word.toLowerCase()));
};

export function cleanCaption(caption: string) {
  return caption.replace(/#dibuatdengan[ \t]*ai(?![\p{L}\p{N}_])/giu, '').trim();
}

export function contentCaption(brief: Brief, product?: Product) {
  const name = product?.name ?? brief.title;
  const details = product?.knowledge.trim().replace(/\s+/g, ' ').slice(0, 260);
  const goal=brief.goal.trim().replace(/\s+/g,' ').replace(/[.!?]+$/,'');
  const audience=brief.audience.trim().replace(/\s+/g,' ');
  const shopName=/(playstation|playstation\s*3|ps[1-5]|playbox|konsol)/i.test(name);
  const localName=/(lamongan|surabaya|sidoarjo|gresik|bojonegoro|tuban|jombang|malang|kediri)/i.test(audience);
  const hashtags = new Map<string, string>();
  const names=[...usefulTerms(name),...usefulTerms(product?.category??'')];
  const topical=usefulTerms(audience);
  for (const value of [...names.slice(0,3),...topical.slice(0,2)]) {
    const tag = hashtag(value);
    if (tag && tag.toLowerCase() !== 'dibuatdenganai') hashtags.set(tag.toLowerCase(), '#' + tag);
  }
  const regional=usefulTerms(audience).filter(word=>/lamongan|surabaya|sidoarjo|gresik|bojonegoro|tuban|jombang|malang|kediri|indonesia|jakarta/i.test(word));
  for(const word of regional.slice(0,1)){const tag=hashtag(word);if(tag)hashtags.set(tag.toLowerCase(),'#'+tag)}
  const cta = brief.cta === 'Keranjang kuning' ? 'Cek detail dan harga di keranjang kuning, ya.' :
    brief.cta === 'WhatsApp' ? 'Tanya ketersediaan dan ongkir lewat WhatsApp.' :
    brief.cta === 'Website' ? 'Cek detail lengkap di website kami.' :
    brief.cta === 'Reservasi' ? 'Pesan jadwalmu lewat link reservasi.' :
    brief.cta === 'Lokasi outlet' ? 'Simpan lokasi dan mampir ke outlet kami.' : `Info dan pemesanan: ${brief.cta}.`;
  const localizedGoal=shopName&&/free ongkir/i.test(goal)?goal.replace(/free ongkir/ig,'gratis ongkir') : goal;
  const opener=brief.persona==='SERVICE'?`Butuh ${name.toLowerCase()}? ${localizedGoal||'Kami siap bantu.'}`:
    brief.persona==='UMKM_OFFLINE'?`${name}: ${localizedGoal||'Ada pilihan menarik buat kamu'}. Buat ${audience.toLowerCase()}.`:
    `${name}: ${localizedGoal||'Lihat keunggulannya'}.`;
  const localOffer=shopName&&localName?'Belum perlu beli dulu—tanya ketersediaan area Lamongan dan ongkirnya melalui WhatsApp.':undefined;
  return cleanCaption([
    opener,
    brief.persona!=='UMKM_OFFLINE'&&audience?`Untuk ${audience.toLowerCase()}.`:undefined,
    localOffer,
    details&&details.toLowerCase()!==goal.toLowerCase()?details:undefined,
    cta,
    [...hashtags.values()].slice(0,5).join(' '),
  ].filter(Boolean).join('\n\n'));
}
