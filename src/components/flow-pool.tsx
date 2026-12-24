import { useState, type FormEvent } from 'react';
import type { WorkspaceData } from '@/lib/workspace-data';
import { HelpDetails } from './ui';
import { cleanTimes, defaultFlowDuration, durationLabel, flowClipDurations, type FlowDuration, flowCreditEstimate, flowMaxClips, recommendedTimes, type FlowResolution } from '@/lib/domain';
import { flowCreditSummaryText, type FlowCreditSummary } from '@/lib/flow-credit-summary';

type Accounts = NonNullable<WorkspaceData['flowAccounts']>;
const numbers = new Intl.NumberFormat('id-ID');

export function FlowPool({ accounts, live, creditSummary, busy, connectHref, save, productionProfiles, tiktokAccountId, saveProductionProfile }: {
  // The accounts the connector found by itself in its Flow windows (private dashboard); replaces the manual pool.
  live?: { window: string; account: string; credits: number | null; active: boolean; note: string; reset: string; counted?: boolean; placeholder?: boolean }[];
  // Header counts come from the shared credit predicate
  // (lib/flow-credit-summary), never from summing the rows below: those
  // include stale-machine rows and login-placeholder windows, which used
  // to inflate the account count and the "kredit terbaca" total against
  // Beranda/CCTV (audit 2026-12-19).
  creditSummary?: FlowCreditSummary;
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
  const [duration, setDuration] = useState<string>(defaultFlowDuration);
  const [resolution, setResolution] = useState<FlowResolution>('360p');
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
    <div className="flow-pool-primary"><div><h2 id="flow-pool-heading">Google Flow</h2><p>{live && creditSummary
      ? `${numbers.format(creditSummary.freshCreditsTotal)} kredit terbaca segar · ${flowCreditSummaryText(creditSummary)}`
      : live
      ? 'Akun terdeteksi otomatis dari connector'
      : `${numbers.format(total)} kredit tercatat · ${accounts.length} akun`}</p></div>
      {live ? <a className="btn btn-dark" href="/dashboard/layar?for=flow">Tambah akun Flow</a>
        : connectHref
        ? <a className="btn btn-dark" href={connectHref} target="_blank" rel="noopener noreferrer">Tambah akun Flow</a>
        : <button className="btn btn-outline" type="button" disabled aria-describedby="flow-connect-status">Tambah akun Flow</button>}
    </div>
    <p id="flow-connect-status" className="compact-help">{live ? 'Login Google dilakukan langsung di halaman Asiko, bisa dari HP. Kata sandi tidak disimpan Asiko.' : connectHref ? 'Akun Flow ditambahkan di halaman connector pada PC yang menjalankan connector (Chrome tempat akun Google login).' : 'Connector lokal belum aktif.'}</p>
    {live && (live.length
      ? <ul className="flow-account-list">{live.map(item => <li key={item.window + item.account}><span>{item.account}<small>{item.note || (item.active ? 'Aktif di jendela Flow' : 'Siap')}{item.reset ? ' · ' + item.reset : ''} · jendela {item.window}</small></span><b>{item.credits === null ? 'kredit belum terbaca' : numbers.format(item.credits) + ' kredit'}</b></li>)}</ul>
      : <p className="compact-help">Belum ada akun terdeteksi. Pastikan connector menyala (PC atau VPS); akun Google yang login di jendela Flow connector terdeteksi sendiri.</p>)}
    <p className="compact-help" role="status">Video dibuat selama connector menyala; bila mati, antrean dilanjutkan saat menyala lagi. Akun dipindai ulang otomatis saat connector menyala dan setiap 6 jam; kredit dibaca ulang tiap ±20 menit.</p>
    {tiktokAccountId && saveProductionProfile && <TikTokProductionProfile accountId={tiktokAccountId} current={productionProfiles?.find(item=>item.accountId===tiktokAccountId)} save={saveProductionProfile}/>}
    {!live && accounts.length > 0 && <details className="flow-profile-spec"><summary>Akun Flow · {accounts.length}</summary>
      <ul className="flow-account-list">{accounts.map(account => <li key={account.email}><span>{account.email}<small>{account.status === 'REAUTH_REQUIRED' ? 'Perlu login ulang' : account.status === 'UNAVAILABLE' ? 'Tidak tersedia' : 'Siap'} · diperbarui {new Date(account.updatedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB</small></span><b>{numbers.format(account.credits)} kredit</b><button type="button" className="btn btn-small btn-outline" disabled={busy} onClick={async()=>{if(await save(accounts.filter(item=>item.email!==account.email))){setSelected('');setNotice('Akun dihapus dari pool.')}}}>Hapus</button></li>)}</ul>
      <details><summary>Perbarui saldo manual</summary><p className="compact-help">Gunakan hanya jika connector tidak dapat membaca saldo otomatis.</p><form className="form-grid" onSubmit={update}><label>Email Google<input name="email" type="email" maxLength={254} required/></label><label>Saldo kredit<input name="credits" type="number" min={0} max={1_000_000} step={1} required/></label><button className="btn btn-outline" disabled={busy}>Simpan saldo</button></form></details>
    </details>}
    <details className="flow-profile-spec"><summary>Rincian estimasi kredit</summary>
      <div className="form-grid"><label>Durasi<select value={duration} onChange={event=>setDuration(event.target.value)}>{flowClipDurations.map(seconds=><option key={seconds} value={seconds}>{durationLabel(seconds,resolution)}</option>)}</select></label><label>Resolusi<select value={resolution} onChange={event=>setResolution(event.target.value==='360p'?'360p':'720p')}><option>720p</option><option>360p</option></select></label></div>
      <p>Estimasi satu video: <b>{numbers.format(estimate.total)} kredit</b> · Maks. {flowMaxClips} klip. Quote Flow saat render menjadi biaya final.</p>
      <div className="form-grid"><label>Video per bulan<input type="number" min={1} max={400} value={monthlyVideos} onChange={event=>setMonthlyVideos(Math.min(400,Math.max(1,Math.trunc(Number(event.target.value)))))}/></label><label>Klip per video<select value={clipsPerVideo} onChange={event=>setClipsPerVideo(Number(event.target.value))}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label><label>Kredit per klip<input type="number" min={1} max={1_000_000} value={creditsPerClip} onChange={event=>setCreditsPerClip(Math.min(1_000_000,Math.max(1,Math.trunc(Number(event.target.value)))))}/></label></div>
      <p>{numbers.format(requiredCredits)} kredit/bulan · saldo pool mendanai sekitar {numbers.format(supportedVideos)} video lengkap.</p>
    </details>
    {notice && <p role="status">{notice}</p>}
  </section>;
}

export function TikTokProductionProfile({accountId,current,save,shopCreators=[],browser=false,azkaMode=false}:{accountId:string;current?:NonNullable<WorkspaceData['productionProfiles']>[number];save:(v:NonNullable<WorkspaceData['productionProfiles']>[number])=>Promise<boolean>;azkaMode?:boolean;
  // TikTok Shop creators connected in Akun & koneksi → TikTok Shop (for the yellow cart).
  shopCreators?:{openId:string;username:string;canPost:boolean}[];
  // The account is signed in to a connector's Chrome window: the connector posts in TikTok Studio, and tags the
  // product (yellow cart) there itself, without a TikTok Shop connection.
  browser?:boolean}) {
  const [privacy,setPrivacy]=useState<'public'|'friends'|'private'>(current?.browserPrivacy??'public');
  const [shopAnchor,setShopAnchor]=useState(current?.shopAnchor??false);
  const [shopCreatorId,setShopCreatorId]=useState(current?.shopCreatorId??shopCreators.find(item=>item.canPost)?.openId??'');
  const [quantity,setQuantity]=useState<1|3|5|10>(current?.videosPerDay??1); const [duration,setDuration]=useState<FlowDuration>(current?.duration??'10'); const [resolution,setResolution]=useState<FlowResolution>(azkaMode?'720p':current?.resolution??'360p'); const [enabled,setEnabled]=useState(current?.enabled??true); const [autopilot,setAutopilot]=useState(current?.autopilot??false); const [subtitles,setSubtitles]=useState(current?.subtitles??true);
  const [greeting,setGreeting]=useState<string>(current?.greeting??''); const [commentAsk,setCommentAsk]=useState(current?.commentAsk!==false); const [storyboardMode,setStoryboardMode]=useState<'auto'|'owner'|'off'>(current?.storyboardMode??'auto');
  // Posting times (WIB): one per video a day. They start as Asiko's suggestion and can be changed freely.
  const [times,setTimes]=useState<string[]>(()=>current?.recommendedTimes?.length===(current?.videosPerDay??1)?[...current!.recommendedTimes]:recommendedTimes(current?.videosPerDay??1));
  const [notice,setNotice]=useState('');
  const per=flowCreditEstimate(duration,resolution);
  const clean=cleanTimes(times);
  // Times already typed are kept; the rest are filled with suggestions that are not taken yet.
  function changeQuantity(next:1|3|5|10){setQuantity(next);setTimes(previous=>{const kept=cleanTimes(previous).slice(0,next);const fill=cleanTimes([...recommendedTimes(next),...recommendedTimes(10)]).filter(time=>!kept.includes(time)).sort((a,b)=>Number(!recommendedTimes(next).includes(a))-Number(!recommendedTimes(next).includes(b)));return cleanTimes([...kept,...fill.slice(0,next-kept.length)]);});}
  async function submit(){
    if(clean.length!==quantity)return setNotice('Setiap jam posting harus berbeda dan terisi.');
    if(shopAnchor&&!browser&&!shopCreators.some(item=>item.openId===shopCreatorId))return setNotice('Pilih akun TikTok Shop untuk keranjang kuning, atau sambungkan dulu di tab TikTok Shop.');
    if(await save({accountId,videosPerDay:quantity,duration,resolution,recommendedTimes:clean,enabled,...(autopilot?{autopilot:true}:{}),subtitles,...(greeting?{greeting:greeting as NonNullable<WorkspaceData['productionProfiles']>[number]['greeting']}:{}),...(commentAsk?{}:{commentAsk:false}),...(storyboardMode==='auto'?{}:{storyboardMode}),
      ...(shopAnchor?(browser?{shopAnchor:true}:{shopAnchor:true,shopCreatorId}):{}),...(browser&&privacy!=='public'?{browserPrivacy:privacy}:{})}))setNotice(autopilot?'Tersimpan. Autopilot menulis dan menjadwalkan konten akun ini sendiri, mulai dalam 10 menit.':'Pengaturan produksi tersimpan. Brief berikutnya diposting di jam ini.');
  }
  return <div className="form-grid">
    <label>Video per hari<select value={quantity} onChange={e=>changeQuantity(Number(e.target.value) as 1|3|5|10)}>{[1,3,5,10].map(x=><option key={x} value={x}>{x}</option>)}</select></label>
    <label>Durasi<select value={duration} onChange={e=>setDuration(e.target.value as FlowDuration)}>{flowClipDurations.map(x=><option key={x} value={x}>{durationLabel(x,resolution,azkaMode)}</option>)}</select></label>
    {azkaMode
      ? <label>Resolusi<input value="720p (azka)" readOnly aria-readonly="true"/></label>
      : <label>Resolusi<select value={resolution} onChange={e=>setResolution(e.target.value as FlowResolution)}><option value="360p">360p</option><option value="720p">720p</option></select></label>}
    <label className="check-field"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Produksi otomatis aktif</label>
    <fieldset className="full subtitle-option"><legend>Subtitle</legend>
      <label className="check-field"><input type="checkbox" checked={subtitles} onChange={e=>setSubtitles(e.target.checked)}/> Tampilkan subtitle di video</label>
      <div className="subtitle-sample" aria-hidden="true"><span className="subtitle-sample-text">Cek keranjang</span><span className="subtitle-sample-caption">@akun · caption TikTok…</span><span className="subtitle-sample-icons"/></div>
      <HelpDetails title="Penjelasan subtitle">      <p className="compact-help">Ucapan di video muncul sebagai teks putih berhuruf Poppins, potongan pendek (paling banyak 3 kata) mengikuti suara. Letaknya di atas area caption, nama akun, dan keranjang kuning TikTok, dan tidak terhalang tombol di sisi kanan. Berlaku untuk video yang selesai dirender setelah disimpan. Teks mengikuti naskah; {azkaMode ? 'kalau suara model azka mengucapkan kata sedikit berbeda, subtitle bisa beda sedikit.' : 'kalau Flow mengucapkan kata sedikit berbeda, subtitle bisa beda sedikit.'} Review kuliner selalu memakai subtitle.</p></HelpDetails>
    </fieldset>
    <fieldset className="full"><legend>Naskah video</legend>
      <label>Sapaan ke penonton<select value={greeting} onChange={e=>setGreeting(e.target.value)}>
        <option value="">Otomatis sesuai produk</option>
        {['Kak','Bun','Sis','Guys','Bestie','Bang','Gan'].map(word=><option key={word} value={word}>{word}</option>)}
        <option value="none">Tanpa sapaan</option>
      </select></label>
      <HelpDetails title="Penjelasan sapaan">      <p className="compact-help">Dipakai di ajakan penutup, misalnya “Cek keranjang kuning, Bun!”. Otomatis: produk ibu & anak atau busana muslimah memakai “Bun”/“Kak”, produk anak muda “Guys”, produk pria “Bang”, lainnya “Kak”.</p></HelpDetails>
      <label className="check-field"><input type="checkbox" checked={commentAsk} onChange={e=>setCommentAsk(e.target.checked)}/> Ajak penonton berkomentar (video 15 detik ke atas)</label>
      {!azkaMode && <label>Storyboard sebelum render<select value={storyboardMode} onChange={e=>setStoryboardMode(e.target.value as 'auto'|'owner'|'off')}>
        <option value="auto">Otomatis — gambar scene + thumbnail di Flow, QC lulus langsung render</option>
        <option value="owner">Setujui dulu — render terkunci sampai kamu setujui tiap scene</option>
        <option value="off">Mati — render langsung tanpa storyboard</option>
      </select></label>}
      <HelpDetails title={azkaMode ? 'Penjelasan komentar & fakta produk' : 'Penjelasan storyboard, komentar & fakta produk'}>
      {!azkaMode && <p className="compact-help">Gambar tiap scene (Hook Close-Up, Model Ngomong, Try On, Detail, CTA) dan thumbnail dibuat di Flow dari foto produk asli, lalu di-QC kemiripan/dimensinya sebelum kredit video Flow dipakai.</p>}
      <p className="compact-help">Penutup ditambah pertanyaan, misalnya “Komen warna favoritmu!”. Video 8–10 detik tidak cukup waktunya untuk kalimat ini; caption buatan autopilot dan Gemini sudah berisi ajakan komentar. Asiko tidak membalas komentar; balas sendiri dari aplikasi TikTok.</p>
      <p className="compact-help">Setiap video juga menyebut fakta produk dari deskripsi di menu Produk (bahan, ukuran, jumlah warna, busui/wudhu friendly, BPOM, halal) dan menampilkan close-up produk. Makin lengkap deskripsinya, makin berisi videonya.{!azkaMode && ' Storyboard tiap video bisa dilihat di jendela draft.'}</p></HelpDetails>
    </fieldset>
    <fieldset className="full autopilot"><legend>Autopilot</legend>
      <label className="check-field"><input type="checkbox" checked={autopilot} disabled={!enabled} onChange={e=>setAutopilot(e.target.checked)}/> Buat konten sendiri setiap hari</label>
      <HelpDetails title="Cara Autopilot bekerja">      <p className="compact-help">Asiko menulis konten untuk setiap jam posting di bawah, hari ini (yang masih lebih dari 3 jam lagi) dan besok: produk bergiliran dari menu Produk profil ini, caption dan naskah tanpa harga, ada ajakan komentar, dan hashtag yang berganti setiap video. {azkaMode ? 'Konten muncul di Jadwal dan bisa diubah atau dihapus sebelum dibuat azka.' : 'Konten muncul di Jadwal dan bisa diubah atau dihapus sebelum dirender.'}</p></HelpDetails>
    </fieldset>
    <fieldset className="full post-times"><legend>Jam posting (WIB)</legend>
      <div>{times.map((time,index)=><input key={index} type="time" step={300} value={time} aria-label={'Jam posting '+(index+1)} onChange={e=>setTimes(list=>list.map((item,at)=>at===index?e.target.value:item))}/>)}</div>
      <p className="compact-help">Jam awal adalah saran Asiko (malam hari paling ramai di TikTok Indonesia). Ubah sesuai kapan penonton Anda aktif. <button type="button" className="text-link" onClick={()=>setTimes(recommendedTimes(quantity))}>Kembalikan ke saran</button></p>
    </fieldset>
    {browser?<fieldset className="full shop-anchor"><legend>Posting lewat Chrome (TikTok Studio)</legend>
      <label>Siapa yang bisa menonton<select value={privacy} onChange={e=>setPrivacy(e.target.value as 'public'|'friends'|'private')}><option value="public">Semua orang</option><option value="friends">Teman</option><option value="private">Hanya saya</option></select></label>
      <label className="check-field"><input type="checkbox" checked={shopAnchor} onChange={e=>setShopAnchor(e.target.checked)}/> Tambahkan produk (keranjang kuning)</label>
      <HelpDetails title="Cara posting & keranjang kuning">      <p className="compact-help"><b>Jadwal di TikTok:</b> begitu video selesai dibuat, connector posting langsung mengunggahnya ke TikTok Studio dan menjadwalkannya di sana untuk jam posting Asiko (menit dibulatkan ke kelipatan 5, aturan TikTok). Pantau dan ubah di aplikasi TikTok Studio › Postingan › Terjadwal; setelah itu video tidak disimpan lagi di Asiko. TikTok yang menayangkannya, jadi connector posting boleh mati di jam posting. Video yang jamnya kurang dari 30 menit lagi, atau yang tidak bisa dijadwalkan TikTok Studio, diposting langsung dari jendela Chrome tepat di jamnya seperti biasa.</p>
      <p className="compact-help">Connector mengunggah video di jendela Chrome tempat akun ini login, dengan jeda klik dan ketikan seperti orang. Produk konten dicari di etalase akun: lewat ID produk TikTok Shop bila diisi di Produk, kalau tidak lewat namanya. Bila tombol &quot;Add link&quot; tidak ada (akun belum bisa menautkan produk) atau produk tidak ditemukan, video tidak diposting dan muncul sebagai &quot;Perlu diperiksa&quot; di status.</p></HelpDetails>
    </fieldset>:<fieldset className="full shop-anchor"><legend>Keranjang kuning (TikTok Shop)</legend>
      <label className="check-field"><input type="checkbox" checked={shopAnchor} disabled={!shopCreators.length} onChange={e=>setShopAnchor(e.target.checked)}/> Posting dengan keranjang kuning</label>
      {shopCreators.length>0&&shopAnchor&&<label>Akun TikTok Shop<select value={shopCreatorId} onChange={e=>setShopCreatorId(e.target.value)}>{shopCreators.map(item=><option key={item.openId} value={item.openId} disabled={!item.canPost}>@{item.username||item.openId}{item.canPost?'':' (izin posting belum diberikan)'}</option>)}</select></label>}
      <p className="compact-help">{shopCreators.length
        ?'Video yang produknya punya ID TikTok Shop diposting lewat TikTok Shop dengan keranjang kuning. Penting: video ini langsung tayang PUBLIK (TikTok Shop tidak punya pilihan privat). Video tanpa ID produk tetap diposting biasa.'
        :'Sambungkan akun TikTok Shop dulu di Akun & koneksi → TikTok Shop.'}</p>
    </fieldset>}
    <button type="button" className="btn btn-dark" onClick={submit}>Simpan pengaturan produksi</button>
    {notice&&<p className="full" role="status">{notice}</p>}
    <p className="full compact-help">{azkaMode
      ? <>Dibuat azka 720p · diposting setiap hari pukul {clean.join(', ') || '-'} WIB lewat connector posting TikTok.</>
      : <>{per} kredit/video · {per*quantity} kredit/hari · Diposting setiap hari pukul {clean.join(', ') || '-'} WIB. Video dirender lebih dulu {browser?'oleh connector':'di PC Anda'}, lalu diunggah tepat di jam itu.</>}</p>
  </div>;
}
