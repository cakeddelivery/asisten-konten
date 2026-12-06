// BRIEF FROM A PRODUCT: picking a product in "Buat briefing" fills the topic, the main benefit and who it is for,
// from what the owner wrote about the product in Menu Produk (never invented). The owner can still change them.
import { valueLines } from '../../connector/product-lexicon.mjs';
import type { Product } from './catalog';

const clip = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1);
  return (cut.slice(0, Math.max(cut.lastIndexOf(' '), Math.floor(max * 0.6))) || clean.slice(0, max)).replace(/[\s,.;:\-–]+$/, '');
};
const firstSentence = (text: string) => (text.replace(/\s+/g, ' ').trim().match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? text).trim();

export function briefFromProduct(product: Pick<Product, 'name' | 'knowledge' | 'persona' | 'category'> & { food?: { location?: string } }) {
  const name = product.name.replace(/\s+/g, ' ').trim();
  const knowledge = String(product.knowledge ?? '');
  const text = `${name} ${knowledge}`.toLowerCase();
  // The main benefit: the facts the product's own words state (busui friendly, bahan katun, 5 warna…), else the
  // first sentence of its description.
  const facts = (valueLines(name, knowledge) as string[]).slice(0, 3).map(line => line.replace(/,?\s*lho\b/i, '').replace(/[!.]+$/, '').trim());
  const goal = clip(facts.length ? facts.join('. ') + '.' : firstSentence(knowledge) || `Kenalkan ${name}.`, 200);
  // Who it is for: read from the product's own words, else from the kind of business.
  const muslim = /\b(gamis|abaya|hijab|jilbab|kerudung|khimar|pashmina|mukena|syar'?i|muslimah|bergo|tunik)\b/.test(text);
  const audience =
    /\b(busui|menyusui)\b/.test(text) ? (muslim ? 'Ibu menyusui muslimah' : 'Ibu menyusui')
    : /\b(bumil|ibu hamil|hamil)\b/.test(text) ? 'Ibu hamil'
    : /\b(bayi|balita|mpasi)\b/.test(text) ? 'Orang tua dengan bayi atau balita'
    : /\b(anak|kids)\b/.test(text) ? 'Orang tua yang mencari untuk anak'
    : /\b(remaja|mahasiswa|mahasiswi|gen ?z|anak muda|pelajar)\b/.test(text) ? 'Anak muda'
    : /\b(pria|cowok|laki-laki|men)\b/.test(text) ? 'Pria'
    : muslim ? 'Muslimah'
    : /\b(wanita|perempuan|cewek|women)\b/.test(text) ? 'Perempuan'
    : product.persona === 'UMKM_OFFLINE' ? (product.food?.location ? `Pecinta kuliner di sekitar ${clip(product.food.location, 60)}` : 'Warga sekitar')
    : product.persona === 'SERVICE' ? 'Calon pelanggan yang membutuhkan jasa ini'
    : `Pembeli online yang mencari ${clip(name, 60).toLowerCase()}`;
  return { title: clip(name, 100), goal, audience: clip(audience, 200) };
}
