'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { hookVariants, rotationPreview, rotationShare, simulateCredits, thumbnailVariants, wizardSteps } from '@/lib/kocu-adoption';
import { flowClipDurations, type FlowResolution } from '@/lib/domain';
import type { Product } from '@/lib/catalog';

// Wizard pemula 3 langkah + simulator kredit/ritme sebelum generate (adopsi
// KOCu). Angka kredit adalah estimasi tarif Flow; tidak ada klaim views/cuan.
export function BeginnerWizard({ profileName, persona, products, scheduled, autopilot, azkaMode = false }: {
  profileName?: string; persona?: string; products: Product[]; scheduled: number; autopilot?: boolean; azkaMode?: boolean;
}) {
  const [duration, setDuration] = useState('10');
  const [resolution, setResolution] = useState<FlowResolution>('360p');
  const [perDay, setPerDay] = useState(3);
  const [balance, setBalance] = useState('');
  const steps = wizardSteps({ profileName, persona, products: products.length, scheduled, autopilot });
  const sim = useMemo(() => simulateCredits({ duration, resolution, videosPerDay: perDay,
    balance: balance.trim() ? Number(balance) : undefined }), [duration, resolution, perDay, balance]);
  const rotation = rotationPreview(products, Math.min(9, Math.max(perDay, 1) * 3));
  const shares = rotationShare(products).filter(item => item.share > 0);
  const first = products.find(item => item.weight > 0);
  return <section className="work-card" aria-labelledby="wizard-heading">
    <div className="section-title-row"><div><h2 id="wizard-heading">Mulai dalam 3 langkah</h2>
      <p>{azkaMode ? 'Isi sekali, sisanya otomatis dibuat azka lalu diposting ke TikTok.' : 'Isi sekali, sisanya otomatis. Storyboard dicek sebelum kredit Flow dipakai.'}</p></div></div>
    <ol className="draft-list">{steps.map((step, index) => <li key={step.id}>
      <Link href={step.href}><span><strong>{index + 1}. {step.label} {step.done ? '✓' : ''}</strong>
      <small>{step.hint}</small></span><span>{step.done ? 'Beres' : 'Isi'}</span></Link></li>)}</ol>
    {!azkaMode && <details><summary>Simulator kredit &amp; ritme posting</summary>
      <div className="form-grid">
        <label>Durasi video<select value={duration} onChange={event => setDuration(event.target.value)}>
          {flowClipDurations.map(value => <option key={value} value={value}>{value} detik</option>)}</select></label>
        <label>Resolusi<select value={resolution} onChange={event => setResolution(event.target.value as FlowResolution)}>
          <option value="720p">720p</option><option value="360p">360p (hemat)</option></select></label>
        <label>Video per hari<input type="number" min={1} max={10} value={perDay}
          onChange={event => setPerDay(Math.min(10, Math.max(1, Number(event.target.value) || 1)))}/></label>
        <label>Saldo kredit Flow (opsional)<input type="number" min={0} value={balance} placeholder="mis. 200"
          onChange={event => setBalance(event.target.value)}/></label>
      </div>
      <p className="compact-help">Estimasi: <strong>{sim.perVideo} kredit/video</strong> · {sim.perDay}/hari ·
        {' '}{sim.perWeek}/minggu · {sim.perMonth}/bulan · {perDay * 7} posting/minggu.
        {sim.videosFromBalance !== undefined && <> Saldo cukup untuk ±{sim.videosFromBalance} video
          {sim.daysFromBalance !== undefined ? ` (${sim.daysFromBalance} hari ritme ini)` : ''}.
          {sim.balanceEnoughForDay === false && ' Saldo belum cukup untuk satu hari penuh.'}</>}
        {' '}Tarif akhir mengikuti Flow saat generate.</p>
    </details>}
    {shares.length > 0 && <details><summary>Rotasi produk berbobot</summary>
      <p className="compact-help">{shares.map(item =>
        `${item.name} ${Math.round(item.share * 100)}%`).join(' · ')}</p>
      {rotation.length > 0 && <p className="compact-help">Berikutnya: {rotation.map(item => item.name).join(' → ')}</p>}
    </details>}
    {first && <details><summary>Hook &amp; thumbnail A/B untuk {first.name}</summary>
      <ul className="draft-list">{hookVariants(first.name).map(hook =>
        <li key={hook}><span><strong>{hook}</strong></span></li>)}</ul>
      <p className="compact-help">{thumbnailVariants(first.name).map(item =>
        `Varian ${item.id}: “${item.hook}” — ${item.composition}`).join(' ')}</p>
      <p className="compact-help">Pemenang A/B ditentukan performa nyata setelah tayang, bukan janji views.</p>
    </details>}
  </section>;
}
