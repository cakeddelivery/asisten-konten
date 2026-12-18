import type { Brief } from './domain';
import type { Product } from './catalog';
import { captionCta, productKind } from '../../connector/product-lexicon.mjs';
import { stripOwnerGreeting } from './ai-copywriter';

function hashtag(value: string) {
  const parts = value.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
  return parts.slice(0,5).map(part=>part.charAt(0).toUpperCase()+part.slice(1)).join('').slice(0,48);
}

const usefulTerms = (value:string) => {
  const stop=new Set(['dengan','untuk','yang','dari','pada','dalam','adalah','atau','kamu','anda','kami','area','ini','itu','bisa','lebih','sangat','agar','free','ongkir','di','dan','buat','cocok']);
  return (value.match(/[\p{L}\p{N}]+/gu)??[]).filter(word=>word.length>2&&!stop.has(word.toLowerCase()));
};

const PRICE_SENTENCE = /\brp\.?\s?\d|\d+\s?(ribu|rb|k|juta|jt)\b|\bharga\b|\bdiskon\b|%/i;
export function cleanCaption(caption: string) {
  // Creator POV, no price: drop any sentence naming harga/nominal/diskon and
  // any greeting addressing the account owner by name.
  const kept = caption.split(/(?<=[.!?])\s+|\n+/).filter(part => !PRICE_SENTENCE.test(part) || part.trim().startsWith('#'));
  return stripOwnerGreeting(kept.join('\n\n').replace(/#dibuatdengan[ \t]*ai(?![\p{L}\p{N}_])/giu, '').trim());
}

export function contentCaption(brief: Brief, product?: Product, seed?: string) {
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
  // The call to action in the words of this kind of product: a drink is "dipesan", a menu "mampir makan", a service "dijadwalkan".
  const kind = productKind({ persona: brief.persona, category: product?.category, name, knowledge: product?.knowledge });
  const cta = captionCta(kind, brief.cta, seed ?? name);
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
