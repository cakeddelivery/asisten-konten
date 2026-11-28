import { useState, type FormEvent } from 'react';
import type { WorkspaceData } from '@/lib/workspace-data';
import { flowClipDurations, flowCreditEstimate, flowMaxClips, type FlowResolution } from '@/lib/domain';

type Accounts = NonNullable<WorkspaceData['flowAccounts']>;
const numbers = new Intl.NumberFormat('id-ID');

export function FlowPool({ accounts, busy, connectHref, save, productionProfiles, tiktokAccountId, saveProductionProfile }: {
  productionProfiles?: NonNullable<WorkspaceData['productionProfiles']>;
  tiktokAccountId?: string;
  saveProductionProfile?: (value: NonNullable<WorkspaceData['productionProfiles']>[number])=>Promise<boolean>;
  accounts: Accounts;
  busy: boolean;
  connectHref?: string;
  save: (accounts: Accounts) => Promise<boolean>;
}) {
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState('');
  const [monthlyVideos, setMonthlyVideos] = useState(30);
  const [clipsPerVideo, setClipsPerVideo] = useState(1);
  const [creditsPerClip, setCreditsPerClip] = useState(30);
  // The length and resolution the plan is costed for. The estimate follows the choice at once.
  const [duration, setDuration] = useState<string>(flowClipDurations[0]);
  const [resolution, setResolution] = useState<FlowResolution>('720p');
  const estimate = { total: flowCreditEstimate(duration, resolution) };
  const total = accounts.reduce((sum, account) => sum + account.credits, 0);
  const requiredClips = monthlyVideos * clipsPerVideo;
  const requiredCredits = requiredClips * creditsPerClip;
  const supportedClips = accounts.reduce((sum, account) => sum + Math.floor(account.credits / creditsPerClip), 0);
  const supportedVideos = Math.floor(supportedClips / clipsPerVideo);

  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email')).trim().toLowerCase();
    const credits = Number(data.get('credits'));
    const entry = {email, credits, updatedAt: new Date().toISOString()};
    const next = accounts.some(account => account.email === email)
      ? accounts.map(account => account.email === email ? entry : account)
      : [...accounts, entry];
    if (await save(next)) {
      form.reset();
      setSelected('');
      setNotice('Saldo tercatat diperbarui.');
    }
  }

  async function rotate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const needed = Number(new FormData(event.currentTarget).get('needed'));
    const account = accounts.find(account => account.credits >= needed);
    setSelected('');
    setNotice('');
    if (!account) return setNotice('Belum ada satu akun dengan saldo yang cukup untuk render ini.');
    if (await save([...accounts.filter(item => item.email !== account.email), account])) {
      setSelected(account.email);
      setNotice(`Gunakan ${account.email} untuk render berikutnya. Perbarui saldo setelah render selesai.`);
    }
  }

  return <section id="flow-pool" className="work-card" aria-labelledby="flow-pool-heading">
    <div className="flow-pool-primary"><div><h2 id="flow-pool-heading">Google Flow</h2><p>{numbers.format(total)} kredit tercatat · {accounts.length} akun</p></div>
      {connectHref
        ? <a className="btn btn-dark" href={connectHref} target="_blank" rel="noopener noreferrer">Tambah akun Flow</a>
        : <button className="btn btn-outline" type="button" disabled aria-describedby="flow-connect-status">Tambah akun Flow</button>}
    </div>
    <p id="flow-connect-status" className="compact-help">{connectHref ? 'Login Google dilakukan di browser Flow yang dikelola Asiko.' : 'Connector lokal belum aktif.'}</p>
    <p className="compact-help" role="status">Produksi berjalan saat PC menyala; antrean dilanjutkan saat PC hidup kembali.</p>
    {tiktokAccountId && saveProductionProfile && <TikTokProductionProfile accountId={tiktokAccountId} current={productionProfiles?.find(item=>item.accountId===tiktokAccountId)} save={saveProductionProfile}/>}
    {accounts.length > 0 && <details className="flow-profile-spec"><summary>Akun Flow · {accounts.length}</summary>
      <ul className="flow-account-list">{accounts.map(account => <li key={account.email}><span>{account.email}<small>{account.status === 'REAUTH_REQUIRED' ? 'Perlu login ulang' : account.status === 'UNAVAILABLE' ? 'Tidak tersedia' : 'Siap'} · diperbarui {new Date(account.updatedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB</small></span><b>{numbers.format(account.credits)} kredit</b><button type="button" className="btn btn-small btn-outline" disabled={busy} onClick={async()=>{if(await save(accounts.filter(item=>item.email!==account.email))){setSelected('');setNotice('Akun dihapus dari pool.')}}}>Hapus</button></li>)}</ul>
      <details><summary>Perbarui saldo manual</summary><p className="compact-help">Gunakan hanya jika connector tidak dapat membaca saldo otomatis.</p><form className="form-grid" onSubmit={update}><label>Email Google<input name="email" type="email" maxLength={254} required/></label><label>Saldo kredit<input name="credits" type="number" min={0} max={1_000_000} step={1} required/></label><button className="btn btn-outline" disabled={busy}>Simpan saldo</button></form></details>
    </details>}
    <details className="flow-profile-spec"><summary>Rincian estimasi kredit</summary>
      <div className="form-grid"><label>Durasi<select value={duration} onChange={event=>setDuration(event.target.value)}>{flowClipDurations.map(seconds=><option key={seconds} value={seconds}>{seconds} detik</option>)}</select></label><label>Resolusi<select value={resolution} onChange={event=>setResolution(event.target.value==='360p'?'360p':'720p')}><option>720p</option><option>360p</option></select></label></div>
      <p>Estimasi satu video: <b>{numbers.format(estimate.total)} kredit</b> · Maks. {flowMaxClips} klip. Quote Flow saat render menjadi biaya final.</p>
      <div className="form-grid"><label>Video per bulan<input type="number" min={1} max={400} value={monthlyVideos} onChange={event=>setMonthlyVideos(Math.min(400,Math.max(1,Math.trunc(Number(event.target.value)))))}/></label><label>Klip per video<select value={clipsPerVideo} onChange={event=>setClipsPerVideo(Number(event.target.value))}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label><label>Kredit per klip<input type="number" min={1} max={1_000_000} value={creditsPerClip} onChange={event=>setCreditsPerClip(Math.min(1_000_000,Math.max(1,Math.trunc(Number(event.target.value)))))}/></label></div>
      <p>{numbers.format(requiredCredits)} kredit/bulan · saldo pool mendanai sekitar {numbers.format(supportedVideos)} video lengkap.</p>
    </details>
    {notice && <p role="status">{notice}</p>}
  </section>;
}

export function TikTokProductionProfile({accountId,current,save}:{accountId:string;current?:NonNullable<WorkspaceData['productionProfiles']>[number];save:(v:NonNullable<WorkspaceData['productionProfiles']>[number])=>Promise<boolean>}) {
  const [quantity,setQuantity]=useState<1|3|5|10>(current?.videosPerDay??5); const [duration,setDuration]=useState<'10'|'15'|'20'|'25'|'30'>(current?.duration??'20'); const [resolution,setResolution]=useState<FlowResolution>(current?.resolution??'720p'); const [enabled,setEnabled]=useState(current?.enabled??true);
  const times=quantity===1?['19:00']:quantity===3?['09:00','15:00','19:00']:quantity===5?['09:00','12:00','15:00','19:00','21:00']:['08:00','11:00','14:00','17:00','19:00','20:00','21:00','22:00','23:00']; const per=flowCreditEstimate(duration,resolution);
  return <div className="form-grid">
    <label>Video per hari<select value={quantity} onChange={e=>setQuantity(Number(e.target.value) as 1|3|5|10)}>{[1,3,5,10].map(x=><option key={x} value={x}>{x}</option>)}</select></label>
    <label>Durasi<select value={duration} onChange={e=>setDuration(e.target.value as '10'|'15'|'20'|'25'|'30')}>{flowClipDurations.map(x=><option key={x} value={x}>{x} detik</option>)}</select></label>
    <label>Resolusi<select value={resolution} onChange={e=>setResolution(e.target.value as FlowResolution)}><option value="360p">360p</option><option value="720p">720p</option></select></label>
    <label className="check-field"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Aktif</label>
    <button type="button" className="btn btn-dark" onClick={()=>save({accountId,videosPerDay:quantity,duration,resolution,recommendedTimes:times,enabled})}>Simpan pengaturan produksi</button>
    <p className="full compact-help">{per} kredit/video · {per*quantity} kredit/hari · Jam tayang WIB: {times.join(', ')}.</p>
  </div>;
}
