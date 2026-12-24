'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Monitor, Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  canAddSlot, fallbackControlVisible, fallbackLimitText, fallbackPromiseText, limitText,
  revokeLimitText, slotCreditView, slotScreenHref, slotScreenLabel,
  slotStatusLabel, slotStatusTone, type SlotLimitView, type SlotUiStatus,
} from '@/lib/account-slot-ui';
import { HelpDetails } from './ui';

// Akun Terhubung: user-controlled account slots over sessions that stay inside
// the connector Chrome profile. This page only talks to /api/account-slots; it
// never receives or shows a Google/TikTok cookie, session, or token.
// Control promised here, exactly: the active Flow slot controls the render
// queue (fallback same-machine only, on proven-insufficient balance); the
// active TikTok slot is the posting account for its business profile —
// new drafts and unposted old drafts alike deliver to it, and it syncs
// the profile link (plus the global active account for the open profile).
// A post already enqueued keeps its account unless that account is
// revoked, which parks it in review. Revoking a slot cleans Asiko's
// metadata and legacy links and stops in-flight results from landing
// (render/post marked review, never posted); it does not log the account
// out of the connector Chrome profile.

type Platform = 'flow' | 'tiktok';
type Slot = {
  id: string; platform: Platform; label: string; businessProfileId: string;
  machine?: string; profileRef?: string; accountRef?: string; handle?: string;
  active: boolean; allowFallback?: boolean; credits?: number; creditsReadAt?: string;
  resetAt?: string; lastUsedAt?: string; lastErrorCode?: string;
  status: SlotUiStatus; liveCredits?: number | null; liveMachine?: string; overPlanLimit?: boolean; planRetained?: boolean;
  liveProfileRef?: string; note?: string;
};
type Machine = { machine: string; reportedAt: number; fresh: boolean; screen?: boolean; profiles: number; renderer: boolean; busy: boolean; held?: boolean; resourceReason?: string | null; resourceSummary?: string | null };
type Revoked = { flowAccountsRemoved: number; profilesUnlinked: number; draftsParked: number; productionProfilesDisabled?: number };
type View = {
  mode?: string;
  emergency?: boolean;
  canControl?: boolean;
  tiktokTargetHeld?: { profileId: string; code: string; legacyRevoked?: boolean }[];
  plan: string;
  productionVisible?: boolean;
  activeProfileId?: string;
  revoked?: Revoked;
  liveFlowAccounts?: { machine: string; profileRef: string; account: string; credits: number | null; fresh: boolean; problem?: string; profileStatus?: string; resting?: boolean; held?: boolean; busy?: boolean }[];
  liveTikTokAccounts?: { openId: string; username?: string; status: string; canPublish?: boolean; browser?: boolean }[];
  profiles: { id: string; name: string; tiktokAccountId?: string }[];
  slots: Slot[];
  machines: Machine[];
  limits: { flow: SlotLimitView; tiktok: SlotLimitView };
};

const numbers = new Intl.NumberFormat('id-ID');
const when = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
const platformLabel: Record<Platform, string> = { flow: 'Google Flow', tiktok: 'TikTok' };

async function readView(response: Response): Promise<View> {
  const data = await response.json().catch(() => undefined) as View & { message?: string } | undefined;
  if (!response.ok || !data?.slots) throw new Error(data?.message ?? 'Data akun belum bisa dimuat. Coba lagi.');
  return data;
}

function creditText(slot: Slot): string {
  const view = slotCreditView(slot);
  switch (view.kind) {
    case 'live':
      return `Saldo Flow ${numbers.format(view.credits)} kredit${view.readAt ? ` · terbaca ${when.format(new Date(view.readAt))} WIB` : ' · terbaca dari connector'}.`;
    case 'unread':
      return view.lastKnown === undefined
        ? 'Saldo Flow belum terbaca dari connector.'
        : `Saldo Flow belum terbaca dari connector. Terakhir tercatat ${numbers.format(view.lastKnown)} kredit${view.lastReadAt ? ` pada ${when.format(new Date(view.lastReadAt))} WIB` : ''} (bukan saldo sekarang).`;
    case 'last-known':
      return `Saldo Flow terakhir tercatat ${numbers.format(view.credits)} kredit${view.readAt ? ` pada ${when.format(new Date(view.readAt))} WIB` : ''}.`;
    case 'none':
      return 'Saldo Flow belum pernah terbaca.';
  }
}

export function AccountSlots({ canOpenScreen, azkaMode = false }: { canOpenScreen: boolean; azkaMode?: boolean }) {
  const [view, setView] = useState<View>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeHref, setNoticeHref] = useState('');
  const [platform, setPlatform] = useState<Platform>(azkaMode ? 'tiktok' : 'flow');
  const [profileId, setProfileId] = useState('');
  const loadSeq = useRef(0);
  const busyRef = useRef('');

  const load = useCallback(async (silent = false) => {
    const seq = ++loadSeq.current;
    if (!silent) setLoading(true);
    try {
      const next = await readView(await fetch('/api/account-slots', { cache: 'no-store' }));
      if (seq !== loadSeq.current) return; // a newer load/mutation won
      setView(next);
      setProfileId(next.activeProfileId || next.profiles[0]?.id || '');
      if (!silent) setError('');
    } catch (caught) {
      if (seq === loadSeq.current && !silent) {
        setError(caught instanceof Error ? caught.message : 'Data akun belum bisa dimuat. Coba lagi.');
      }
    } finally { if (seq === loadSeq.current && !silent) setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Keep freshness honest without a manual reload: re-read once a minute
  // while the page is visible and no mutation is in flight.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !busyRef.current) void load(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  async function mutate(
    key: string,
    run: () => Promise<Response>,
    done: string | ((next: View) => string),
  ): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = key; setBusy(key); setError(''); setNotice(''); setNoticeHref('');
    loadSeq.current++; // an in-flight load must not overwrite this result
    try {
      const next = await readView(await run());
      setView(next);
      setNotice(typeof done === 'function' ? done(next) : done);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Perubahan belum bisa disimpan. Coba lagi.');
      return false;
    } finally { busyRef.current = ''; setBusy(''); }
  }

  const patch = (slot: Slot, body: Record<string, unknown>, done: string) =>
    mutate(slot.id, () => fetch('/api/account-slots', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: slot.id, ...body }),
    }), done);

  async function addSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const label = String(new FormData(form).get('label') ?? '').trim();
    if (!label || !profileId) return;
    const ok = await mutate('add', () => fetch('/api/account-slots', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform, label, businessProfileId: profileId }),
    }), 'Slot kosong dibuat. Hubungkan akunnya lewat layar connector.');
    // Only clear the form when the slot was actually created; on failure the
    // typed name stays so it can be corrected and retried.
    if (ok) form.reset();
  }

  function bind(slot: Slot, select: HTMLSelectElement) {
    const value = select.value;
    if (!value) return;
    if (!window.confirm(`Hubungkan slot “${slot.label}” ke akun terdeteksi ini? Bila akun ini pernah dicabut, menghubungkannya lagi mengaktifkan kembali akun itu di Asiko.`)) {
      select.value = '';
      return;
    }
    let accountRef = value, machine: string | undefined, profileRef: string | undefined;
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        [accountRef, machine, profileRef] = parsed as [string, string?, string?];
      }
    } catch { /* a bare accountRef (TikTok) */ }
    void patch(slot, { bind: { accountRef, ...(machine ? { machine } : {}), ...(profileRef ? { profileRef } : {}) } },
      `Slot “${slot.label}” terhubung ke akun terdeteksi.`)
      .then(ok => { if (!ok) select.value = ''; });
  }

  function activate(slot: Slot) {
    const current = view?.slots.find(item =>
      item.platform === slot.platform && item.businessProfileId === slot.businessProfileId && item.active);
    if (current && current.id !== slot.id &&
      !window.confirm(`Aktifkan “${slot.label}” menggantikan “${current.label}” sebagai akun ${platformLabel[slot.platform]} aktif profil ini?`)) return;
    if (!slot.accountRef && slot.platform === 'flow' &&
      !window.confirm(`Slot “${slot.label}” belum terhubung ke akun Flow. Mengaktifkannya membuat pekerjaan render profil ini menunggu sampai slot ini dihubungkan. Lanjutkan?`)) return;
    if (slot.accountRef && slot.status !== 'siap' &&
      !window.confirm(`Slot “${slot.label}” berstatus ${slotStatusLabel[slot.status]}. Mengaktifkannya tetap bisa, tetapi pekerjaan menunggu sampai akun ini siap. Lanjutkan?`)) return;
    if (slot.platform === 'tiktok' && !slot.accountRef &&
      !window.confirm(`Slot “${slot.label}” belum terhubung ke akun TikTok. Mengaktifkannya melepas tautan TikTok profil ini, jadi konten baru tidak ditujukan ke akun mana pun sampai slot ini dihubungkan. Lanjutkan?`)) return;
    if (slot.overPlanLimit && slot.planRetained !== true) {
      const limit = view?.limits[slot.platform].limit ?? 0;
      const others = (view?.slots ?? []).filter(item => item.platform === slot.platform && item.id !== slot.id);
      const retain = [slot.id, ...others.filter(item => item.planRetained === true || item.active).map(item => item.id),
        ...others.map(item => item.id)].filter((id, index, all) => all.indexOf(id) === index).slice(0, Math.max(limit, 1));
      if (!window.confirm(`Slot ${platformLabel[slot.platform]} melebihi batas paket sekarang. Aktifkan “${slot.label}” dan pertahankan ${retain.length} slot terpilih? Slot lain tetap tampil tetapi tidak bisa diaktifkan.`)) return;
      void patch(slot, { active: true, retainSlotIds: retain }, `Slot “${slot.label}” sekarang aktif dan dipertahankan dalam batas paket.`);
      return;
    }
    void patch(slot, { active: true }, slot.platform === 'tiktok'
      ? slot.accountRef
        ? `Slot “${slot.label}” sekarang aktif: tautan TikTok profil ini mengikuti akun ini, dan bila profil ini sedang terbuka akun global juga diarahkan ke sini. Draft profil ini yang belum terposting, termasuk draft lama, akan diposting ke akun ini.`
        : `Slot “${slot.label}” sekarang aktif tetapi belum terhubung: posting profil ini berhenti dan tidak dialihkan ke akun lama sampai slot ini dihubungkan ke akun.`
      : `Slot “${slot.label}” sekarang aktif.`);
  }

  function remove(slot: Slot) {
    const href = view ? slotScreenHref(slot, canOpenScreen, view.machines) : undefined;
    const lines = [
      `Cabut slot “${slot.label}”?`,
      slot.active
        ? 'Ini slot aktif: sesudah dicabut tidak ada akun aktif untuk profil ini sampai Anda mengaktifkan slot lain.'
        : '',
      revokeLimitText,
      href
        ? 'Sesudah dicabut, tautan Layar mesin akun ini ditampilkan untuk logout manual.'
        : 'Layar mesin akun ini tidak tersedia sekarang (mesin terputus/tanpa layar/tidak diketahui), jadi logout manual menunggu mesin itu melapor lagi.',
    ].filter(Boolean).join('\n');
    if (!window.confirm(lines)) return;
    void mutate(slot.id,
      () => fetch(`/api/account-slots?id=${encodeURIComponent(slot.id)}`, { method: 'DELETE' }),
      next => {
        const cleaned = [
          next.revoked?.flowAccountsRemoved ? 'dikeluarkan dari daftar pool Flow lama Asiko' : '',
          next.revoked?.profilesUnlinked ? 'tautan TikTok profil dilepas' : '',
          next.revoked?.draftsParked ? `${next.revoked.draftsParked} draft dihentikan jadwalnya` : '',
          next.revoked?.productionProfilesDisabled ? 'pengaturan produksi akun dinonaktifkan' : '',
        ].filter(Boolean).join(' · ');
        if (href) setNoticeHref(href);
        return `Slot dicabut dari Asiko${cleaned ? ` (${cleaned})` : ''}. Pekerjaan render/posting akun ini ditandai berhenti untuk ditinjau dan hasilnya tidak diposting; proses yang terlanjur jalan di Chrome connector mungkin selesai di sana, jadi periksa akunnya. Akun tidak logout dari Chrome connector; logout manual lewat Layar mesinnya bila diinginkan.`;
      });
  }

  function deactivate(slot: Slot, restoreLegacy = false) {
    const lines = slot.platform === 'tiktok'
      ? restoreLegacy
        ? `Nonaktifkan slot “${slot.label}” dan pilih kembali akun lama (draft/akun global) sebagai tujuan posting profil ini? Ini keputusan eksplisit: posting kembali ke akun lama, kecuali akun lama itu sendiri sudah dicabut.`
        : `Nonaktifkan slot “${slot.label}”? Posting profil ini berhenti dan tidak dialihkan ke akun lama sampai slot terhubung lain diaktifkan, atau akun lama dipilih kembali secara eksplisit. Posting yang sudah terantre dan yang sedang berjalan ditandai berhenti untuk ditinjau; proses yang terlanjur jalan di Chrome connector mungkin selesai di sana, jadi periksa akunnya.`
      : view?.emergency
        ? `Nonaktifkan slot “${slot.label}”? Fitur slot sedang mati (flag off): render pool Flow lama masih bisa berjalan pada akun lain di pool, jadi menonaktifkan slot ini saja tidak menghentikan render. Untuk menghentikan akun ini dipakai, cabut slotnya (akun dikeluarkan dari pool) atau nyalakan flag slot.`
        : `Nonaktifkan slot “${slot.label}”? Pekerjaan render profil ini menunggu sampai slot Flow lain diaktifkan.`;
    if (!window.confirm(lines)) return;
    void patch(slot, { active: false, ...(restoreLegacy ? { restoreLegacyTarget: true } : {}) },
      restoreLegacy
        ? 'Slot dinonaktifkan dan akun lama dipilih kembali sebagai tujuan posting profil ini.'
        : slot.platform === 'tiktok'
          ? 'Slot dinonaktifkan. Posting profil ini berhenti, tidak dialihkan ke akun lama, dan posting terantre/berjalan ditandai untuk ditinjau.'
          : view?.emergency
            ? 'Slot dinonaktifkan. Selama flag mati, render pool Flow lama masih bisa berjalan pada akun lain; cabut slot untuk mengeluarkan akun ini dari pool.'
            : 'Slot dinonaktifkan.');
  }

  function restoreLegacy(profileId: string) {
    if (!window.confirm('Pilih kembali akun lama (draft/akun global) sebagai tujuan posting profil ini? Ini keputusan eksplisit: posting kembali ke akun lama, kecuali akun lama itu sendiri sudah dicabut.')) return;
    void mutate('restore-legacy', () => fetch('/api/account-slots', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ restoreLegacyTarget: true, businessProfileId: profileId }),
    }), 'Akun lama dipilih kembali sebagai tujuan posting profil ini.');
  }

  if (loading && !view) {
    return <section className="work-card" aria-labelledby="account-slots-heading">
      <h2 id="account-slots-heading">Akun Terhubung</h2>
      <p role="status">Memuat akun terhubung…</p>
    </section>;
  }

  if (!view) {
    const disabled = /belum diaktifkan/.test(error);
    return <section className="work-card" aria-labelledby="account-slots-heading">
      <h2 id="account-slots-heading">Akun Terhubung</h2>
      {disabled
        ? <p className="compact-help">Fitur slot akun belum diaktifkan (flag mati) dan belum ada slot tersimpan, jadi akun lama (pool Flow dan akun TikTok draft/global) berjalan seperti sebelumnya. Bila nanti slot pernah dibuat lalu flag dimatikan, halaman ini tetap membuka jalur darurat cabut/nonaktifkan/pilih-kembali-akun-lama.</p>
        : <p role="alert">{error || 'Data akun belum bisa dimuat.'}</p>}
      <button type="button" className="btn btn-outline btn-small" onClick={() => void load()}>
        <RefreshCw size={15}/> Coba lagi
      </button>
    </section>;
  }

  const profileName = (id: string) => view.profiles.find(profile => profile.id === id)?.name ?? id;
  // Only the open profile's slots belong on this page; the API already
  // filters, this keeps a stale payload from leaking another profile.
  // Mode azka: slot Google Flow tidak ditampilkan sama sekali; yang
  // relevan hanya slot TikTok untuk posting.
  const visibleSlots = (view.activeProfileId
    ? view.slots.filter(slot => slot.businessProfileId === view.activeProfileId)
    : view.slots).filter(slot => !azkaMode || slot.platform === 'tiktok');
  const addLimit = view.limits[platform];
  const canControl = view.canControl === true;
  const tiktokOccupied = platform === 'tiktok' && visibleSlots.some(slot =>
    slot.platform === 'tiktok' && slot.businessProfileId === profileId);

  return <section className="work-card account-slots" aria-labelledby="account-slots-heading">
    <div className="section-title-row">
      <div>
        <h2 id="account-slots-heading">Akun Terhubung</h2>
        <p className="compact-help">{azkaMode ? 'Akun TikTok profil yang sedang terbuka untuk posting. Video dibuat azka; sesi login TikTok tetap di Chrome connector posting.' : 'Hanya akun profil yang sedang terbuka yang ditampilkan di sini; akun profil bisnis lain tidak tampil dan tidak bisa dipilih. Slot aktif menentukan akun render/posting profil ini. Sesi login tetap di Chrome connector; Asiko tidak menyimpan cookie/sesi.'}</p>
        <HelpDetails title="Cara kerja & keamanan slot"><p className="compact-help">
          Slot Flow aktif mengendalikan antrean render; akun cadangan hanya di mesin yang sama
          bila saldo akun aktif terbukti tidak cukup. Slot TikTok aktif adalah akun posting
          profil bisnisnya (dan akun global bila profil itu sedang terbuka): draft baru dan
          draft lama yang belum terposting sama-sama diposting ke akun slot aktif. Posting yang
          sudah terantre tetap ke akunnya bila slot diganti ke akun terhubung lain; tetapi bila
          slotnya dinonaktifkan, dikosongkan, atau dicabut tanpa memilih akun lama secara
          eksplisit, posting terantre dan yang sedang berjalan berhenti untuk ditinjau dan tidak
          dihitung terposting — proses yang terlanjur jalan di Chrome connector mungkin selesai
          di sana, jadi periksa akunnya. Sesi login tetap di profil
          Chrome connector; Asiko tidak meminta cookie/sesi dan tidak menyimpannya sebagai field — yang disimpan nama slot, akun terdeteksi, status, dan saldo terakhir terbaca. Laporan connector hanya diterima lewat daftar field/kode/templat yang dikenal dan teks bebas lain disaring sebelum disimpan; pemegang token connector yang jahat tetap bisa menyamarkan teks ke field identifier/teks yang sah, jadi jaga token connector seperti kata sandi.
        </p></HelpDetails>
      </div>
      <button type="button" className="btn btn-outline btn-small" disabled={loading || !!busy} onClick={() => void load()}>
        <RefreshCw size={15}/> Muat ulang
      </button>
    </div>

    <p className="compact-help">
      Paket {view.plan}. {azkaMode
        ? <>{limitText('TikTok', view.limits.tiktok)}. Posting lewat connector TikTok yang melapor segar.</>
        : <>{limitText('Flow', view.limits.flow)}. {limitText('TikTok', view.limits.tiktok)}.
          Produksi lewat VPS bisa jalan saat PC Anda mati, tetapi jumlah jendela Chrome yang aktif bersamaan
          bergantung kapasitas RAM VPS.</>}
    </p>
    {view.emergency && <p className="work-notice" role="status"><span className="pill pill-warn">Perlu dicek</span> 
      Fitur slot akun sedang mati (flag off), tetapi slot yang pernah dibuat tetap mengendalikan
      tujuan posting secara aman: posting tidak dialihkan diam-diam ke akun lama. Di halaman ini
      Anda tetap bisa mencabut/menonaktifkan slot dan memilih kembali akun lama secara eksplisit;
      membuat, menghubungkan, atau mengaktifkan slot menunggu flag dinyalakan.
    </p>}
    {(view.tiktokTargetHeld ?? []).map(held => <p key={held.profileId} className="work-notice" role="status"><span className="pill pill-warn">Posting berhenti</span> 
      Posting TikTok profil {profileName(held.profileId)} berhenti: {held.code === 'tiktok_slot_revoked'
        ? 'akun tujuannya sudah dicabut'
        : 'belum ada slot TikTok aktif yang terhubung'} — dan tidak dialihkan ke akun lama.
      Mengikat atau mengaktifkan slot di profil bisnis lain tidak membuka profil ini.
      {held.legacyRevoked
        ? ' Akun lama profil ini sendiri sudah dicabut, jadi tidak bisa dipilih kembali; hubungkan kembali akun itu secara eksplisit lewat slot kosong bila memang diinginkan, atau aktifkan slot terhubung lain untuk profil ini.'
        : <> Aktifkan slot TikTok yang terhubung untuk profil ini, atau{' '}
          <button type="button" className="btn btn-outline btn-small" disabled={!!busy}
            onClick={() => restoreLegacy(held.profileId)}>pilih kembali akun lama</button></>}
    </p>)}
    {view.productionVisible === false && <p className="compact-help" role="status">
      Status connector dan pengikatan akun hanya ditampilkan/dilakukan admin produksi.
      Slot Anda tetap tersimpan; status di bawah bukan berarti akun terputus.
    </p>}

    {view.machines.filter(machine => !azkaMode || machine.fresh).length > 0 && <ul className="account-slot-machines" aria-label="Mesin connector">
      {view.machines.filter(machine => !azkaMode || machine.fresh).map(machine => <li key={machine.machine} className="account-slot-machine">
        <span className={`pill ${!machine.fresh ? 'pill-bad' : machine.held ? 'pill-warn' : 'pill-ok'}`}>
          {machine.machine}: {!machine.fresh ? 'terputus' : machine.held ? 'pekerjaan baru ditahan' : machine.busy ? 'melapor · sedang bekerja' : 'melapor'}
        </span>
        <small>
          terakhir melapor {when.format(new Date(machine.reportedAt))} WIB
          {machine.screen ? ' · ada layar' : ' · tanpa layar'}
          {machine.resourceSummary ? ` · ${machine.resourceSummary}` : ''}
        </small>
      </li>)}
    </ul>}
    {!azkaMode && view.machines.some(machine => !machine.fresh) && <p className="compact-help" role="status">
      Mesin yang terputus ditampilkan apa adanya dan tidak tertutup mesin lain yang masih melapor.
    </p>}
    {view.machines.filter(machine => machine.held).map(machine => <p key={machine.machine} className="compact-help" role="status">
      {machine.machine}: {machine.resourceReason ?? 'Pekerjaan baru ditahan agar mesin tetap responsif.'}
      {' '}Pekerjaan yang sedang jalan tidak dihentikan.
    </p>)}

    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}{noticeHref && <> {' '}
      <a className="text-link" href={noticeHref}>Buka Layar mesin untuk logout manual</a></>}</p>}

    {visibleSlots.length === 0
      ? <p className="compact-help">{view.emergency
          ? 'Tidak ada slot tersimpan; yang tersisa hanya catatan pencabutan/keputusan slot, dan jalur darurat di halaman ini tetap terbuka.'
          : canControl
            ? 'Belum ada slot akun. Buat slot kosong di bawah, lalu hubungkan akunnya lewat layar connector.'
            : 'Belum ada slot akun. Pembuatan dan pengikatan slot dilakukan admin produksi.'}</p>
      : ((azkaMode ? ['tiktok'] : ['flow', 'tiktok']) as Platform[]).map(group => {
        const slots = visibleSlots.filter(slot => slot.platform === group);
        if (!slots.length) return null;
        return <div key={group} className="account-slot-group">
          <h3>{platformLabel[group]}</h3>
          <ul className="account-slot-list">
            {slots.map(slot => {
              const href = slotScreenHref(slot, canOpenScreen, view.machines);
              const machineName = slot.liveMachine ?? slot.machine;
              const machineKnown = view.machines.find(item => item.machine === machineName);
              const orphan = !view.profiles.some(profile => profile.id === slot.businessProfileId);
              return <li key={slot.id} className="account-slot-card">
                <div className="account-slot-head">
                  <div>
                    <strong>{slot.label}</strong>
                    <small>{slot.handle ?? slot.accountRef ?? 'Akun belum terhubung'} · {profileName(slot.businessProfileId)}</small>
                  </div>
                  <span className={`pill pill-${slotStatusTone[slot.status]}`}>{slotStatusLabel[slot.status]}</span>
                </div>
                <p className="compact-help account-slot-summary">
                  {slot.active ? <b>Akun aktif.</b> : 'Belum aktif.'}
                  {slot.platform === 'flow' && slot.accountRef ? ` ${creditText(slot)}` : ''}
                  {slot.platform === 'tiktok' && slot.active && slot.accountRef
                    ? ' Mengarahkan konten baru profil ini.' : ''}
                  {orphan ? ' Profil bisnis slot ini sudah tidak ada: slot yatim tidak bisa diaktifkan/dihubungkan, hanya bisa dicabut.' : ''}
                </p>
                <div className="account-slot-actions">
                  {!slot.active && canControl && <button type="button" className="btn btn-dark btn-small" disabled={!!busy || orphan}
                    onClick={() => activate(slot)}>Aktifkan</button>}
                  {slot.active && <button type="button" className="btn btn-outline btn-small" disabled={!!busy}
                    onClick={() => deactivate(slot)}>Nonaktifkan</button>}
                  {href
                    ? <a className="btn btn-outline btn-small" href={href}><Monitor size={15}/> {slotScreenLabel(slot.status)}</a>
                    : canOpenScreen && machineName && machineKnown && (!machineKnown.fresh || !machineKnown.screen)
                      ? <span className="compact-help">
                          Layar mesin {machineName} tidak dibuka: mesin {machineKnown.fresh ? 'tidak punya layar' : 'sedang terputus'}.
                        </span>
                      : slot.status === 'siap'
                        ? <span className="compact-help">Siap posting untuk profil ini.</span>
                        : <span className="compact-help">
                            {canOpenScreen
                              ? 'Langkah berikutnya: nyalakan connector, lalu hubungkan akun ini dari Layar connector.'
                              : 'Langkah berikutnya: minta admin membuka Layar connector untuk menghubungkan akun ini.'}
                          </span>}
                </div>
                  {slot.overPlanLimit && <p className="work-notice" role="status"><span className="pill pill-warn">Melebihi batas paket</span> 
                    Slot {platformLabel[slot.platform]} melebihi batas paket sekarang.
                    {slot.planRetained === true ? ' Slot ini dipertahankan dalam batas paket.' : ' Slot ini belum dipertahankan; aktifkan untuk memilih slot yang dipertahankan.'}
                  </p>}
                  {!slot.accountRef && canOpenScreen && !orphan && canControl && <label className="account-slot-bind">
                    Hubungkan ke akun terdeteksi
                    <select defaultValue="" disabled={!!busy} onChange={event => bind(slot, event.currentTarget)}>
                      <option value="">Pilih akun yang sudah login di connector…</option>
                      {slot.platform === 'flow'
                        ? (view.liveFlowAccounts ?? [])
                          .filter(item => item.fresh && !item.problem && !item.resting && !item.held &&
                            item.credits !== null && item.credits >= 24 &&
                            (!item.profileStatus || item.profileStatus === 'READY'))
                          .map(item =>
                            <option key={JSON.stringify([item.account, item.machine, item.profileRef])}
                              value={JSON.stringify([item.account, item.machine, item.profileRef])}>
                              {item.account} · {item.machine} · {item.credits} kredit
                            </option>)
                        : (view.liveTikTokAccounts ?? [])
                          .filter(item => item.status === 'connected' && item.canPublish === true)
                          .map(item =>
                            <option key={item.openId} value={item.openId}>@{item.username ?? item.openId}</option>)}
                    </select>
                    <small>Login dilakukan di Layar connector. Asiko tidak meminta cookie/sesi dan tidak menyimpannya sebagai field; yang disimpan akun terdeteksi, dan laporan connector disaring lewat daftar field/kode/templat yang dikenal sebelum disimpan (token connector tetap harus dijaga seperti kata sandi). Akun bermasalah, diistirahatkan, saldo habis, atau tanpa izin posting yang jelas tidak ditawarkan. Slot yang baru dihubungkan menjadi aktif bila belum ada slot aktif di profil ini.</small>
                  </label>}
                <details className="account-slot-detail" open={slot.active || undefined}>
                  <summary>Detail slot</summary>
                  <p className="compact-help">
                    {machineName ? `Mesin ${machineName}. `
                      : slot.status === 'siap'
                        ? 'Mesin connector tidak diperlukan: izin posting akun ini sudah terverifikasi. '
                        : 'Mesin connector belum diketahui. '}
                    {slot.note ?? ''}
                  </p>
                  {fallbackControlVisible(slot) && canControl && <label className="account-slot-fallback">
                    <input type="checkbox" checked={slot.allowFallback === true} disabled={!!busy}
                      onChange={event => void patch(slot, { allowFallback: event.target.checked },
                        event.target.checked
                          ? 'Akun Flow lain di mesin yang sama boleh dipakai hanya bila saldo terbaca akun aktif tidak cukup. Akun cadangan di mesin lain tidak dipakai. Akun yang dipakai akan dicatat.'
                          : 'Hanya akun Flow aktif yang boleh dipakai.')}/>
                    <span>
                      {fallbackPromiseText}
                      <small>{fallbackLimitText}</small>
                    </span>
                  </label>}
                  {slot.platform === 'flow' && !slot.active && slot.allowFallback === true &&
                    <p className="compact-help">Akun cadangan diizinkan untuk slot ini; berlaku bila slot ini diaktifkan dan saldonya tidak cukup.</p>}
                  <div className="account-slot-actions">
                    {slot.platform === 'tiktok' && slot.active && <button type="button" className="btn btn-ghost btn-small" disabled={!!busy}
                      onClick={() => deactivate(slot, true)}>Nonaktifkan &amp; kembali ke akun lama</button>}
                    {canControl && <details className="account-slot-edit">
                      <summary>Ubah nama</summary>
                      <form onSubmit={event => {
                        event.preventDefault();
                        const label = String(new FormData(event.currentTarget).get('label') ?? '').trim();
                        if (label) void patch(slot, { label }, 'Nama slot disimpan.');
                      }}>
                        <label>Nama slot<input name="label" defaultValue={slot.label} maxLength={80} required/></label>
                        <button type="submit" className="btn btn-outline btn-small" disabled={!!busy}>Simpan nama</button>
                      </form>
                    </details>}
                    <button type="button" className="btn btn-ghost btn-small" disabled={!!busy} onClick={() => remove(slot)}>
                      <Trash2 size={15}/> Cabut
                    </button>
                  </div>
                </details>
              </li>;
            })}
          </ul>
        </div>;
      })}

    {canControl && <form className="form-grid account-slot-add" onSubmit={addSlot}>
      <label>Platform
        <select value={platform} onChange={event => setPlatform(event.target.value as Platform)}>
          {!azkaMode && <option value="flow">Google Flow</option>}
          <option value="tiktok">TikTok</option>
        </select>
      </label>
      <label>Profil bisnis
        <select value={profileId} onChange={event => setProfileId(event.target.value)} required>
          {view.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
      </label>
      <label>Nama slot
        <input name="label" maxLength={80} required placeholder={platform === 'flow' ? 'Flow utama' : 'TikTok toko'}/>
      </label>
      <div>
        <button type="submit" className="btn btn-dark" disabled={!!busy || !canAddSlot(addLimit) || tiktokOccupied}>
          <Plus size={16}/> Tambah slot kosong
        </button>
        <p className="compact-help">
          {!canAddSlot(addLimit)
            ? `Batas slot ${platformLabel[platform]} paket Anda sudah penuh.`
            : tiktokOccupied
              ? 'Profil bisnis ini sudah punya slot TikTok. Pilih profil bisnis lain.'
              : `Slot kosong belum terhubung ke akun dan tidak otomatis aktif. Setelah dibuat, hubungkan akunnya lewat layar connector; slot menjadi aktif saat dihubungkan bila belum ada slot aktif di profil ini.`}
        </p>
      </div>
    </form>}
  </section>;
}
