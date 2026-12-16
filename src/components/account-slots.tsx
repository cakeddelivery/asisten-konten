'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Monitor, Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  canAddSlot, fallbackControlVisible, limitText, slotCreditView, slotScreenHref, slotScreenLabel,
  slotStatusLabel, slotStatusTone, type SlotLimitView, type SlotUiStatus,
} from '@/lib/account-slot-ui';

// Akun Terhubung: user-controlled account slots over sessions that stay inside
// the connector Chrome profile. This page only talks to /api/account-slots; it
// never receives or shows a Google/TikTok cookie, session, or token.
// Control promised here, exactly: the active Flow slot controls the render
// queue; the active TikTok slot is the posting target for new content of its
// business profile (existing drafts keep their account). Revoking a slot
// cleans Asiko's metadata and legacy links; it does not log the account out
// of the connector Chrome profile.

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
type Revoked = { flowAccountsRemoved: number; profilesUnlinked: number; draftsParked: number };
type View = {
  mode?: string;
  plan: string;
  productionVisible?: boolean;
  revoked?: Revoked;
  liveFlowAccounts?: { machine: string; profileRef: string; account: string; credits: number | null; fresh: boolean; problem?: string; profileStatus?: string }[];
  liveTikTokAccounts?: { openId: string; username?: string; status: string; canPublish?: boolean }[];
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

export function AccountSlots({ canOpenScreen }: { canOpenScreen: boolean }) {
  const [view, setView] = useState<View>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [platform, setPlatform] = useState<Platform>('flow');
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
      setProfileId(current => current || next.profiles[0]?.id || '');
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
    busyRef.current = key; setBusy(key); setError(''); setNotice('');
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
    const [accountRef, machine, profileRef] = value.split('|');
    void patch(slot, { bind: { accountRef, ...(machine ? { machine } : {}), ...(profileRef ? { profileRef } : {}) } },
      `Slot “${slot.label}” terhubung ke akun terdeteksi.`)
      .then(ok => { if (!ok) select.value = ''; });
  }

  function activate(slot: Slot) {
    const current = view?.slots.find(item =>
      item.platform === slot.platform && item.businessProfileId === slot.businessProfileId && item.active);
    if (current && current.id !== slot.id &&
      !window.confirm(`Aktifkan “${slot.label}” menggantikan “${current.label}” sebagai akun ${platformLabel[slot.platform]} aktif profil ini?`)) return;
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
      ? `Slot “${slot.label}” sekarang aktif: konten baru profil ini ditujukan ke akun TikTok ini. Draft lama tetap ke akun semula.`
      : `Slot “${slot.label}” sekarang aktif.`);
  }

  function remove(slot: Slot) {
    const lines = [
      `Cabut slot “${slot.label}”?`,
      slot.active
        ? 'Ini slot aktif: sesudah dicabut tidak ada akun aktif untuk profil ini sampai Anda mengaktifkan slot lain.'
        : '',
      slot.platform === 'flow'
        ? 'Akun ini juga dikeluarkan dari daftar pool Flow lama agar tidak dipakai lagi.'
        : 'Tautan TikTok profil bisnis ini dilepas, dan draft profil ini yang ditujukan ke akun ini dihentikan jadwalnya (tidak dihapus, tidak dialihkan ke akun lain).',
      'Ini tidak logout dari Chrome connector: akun tetap login di sana. Logout manual lewat Layar connector bila memang diinginkan.',
    ].filter(Boolean).join('\n');
    if (!window.confirm(lines)) return;
    void mutate(slot.id,
      () => fetch(`/api/account-slots?id=${encodeURIComponent(slot.id)}`, { method: 'DELETE' }),
      next => {
        const cleaned = [
          next.revoked?.flowAccountsRemoved ? 'dikeluarkan dari pool Flow lama' : '',
          next.revoked?.profilesUnlinked ? 'tautan TikTok profil dilepas' : '',
          next.revoked?.draftsParked ? `${next.revoked.draftsParked} draft dihentikan jadwalnya` : '',
        ].filter(Boolean).join(' · ');
        return `Slot dicabut dari Asiko${cleaned ? ` (${cleaned})` : ''}. Akun tidak logout dari Chrome connector.`;
      });
  }

  if (loading && !view) {
    return <section className="work-card" aria-labelledby="account-slots-heading">
      <h2 id="account-slots-heading">Akun Terhubung</h2>
      <p role="status">Memuat akun terhubung…</p>
    </section>;
  }

  if (!view) {
    return <section className="work-card" aria-labelledby="account-slots-heading">
      <h2 id="account-slots-heading">Akun Terhubung</h2>
      <p role="alert">{error || 'Data akun belum bisa dimuat.'}</p>
      <button type="button" className="btn btn-outline btn-small" onClick={() => void load()}>
        <RefreshCw size={15}/> Coba lagi
      </button>
    </section>;
  }

  const profileName = (id: string) => view.profiles.find(profile => profile.id === id)?.name ?? id;
  const addLimit = view.limits[platform];
  const tiktokOccupied = platform === 'tiktok' && view.slots.some(slot =>
    slot.platform === 'tiktok' && slot.businessProfileId === profileId);
  const firstSlotOfProfile = !view.slots.some(slot =>
    slot.platform === platform && slot.businessProfileId === profileId);

  return <section className="work-card account-slots" aria-labelledby="account-slots-heading">
    <div className="section-title-row">
      <div>
        <h2 id="account-slots-heading">Akun Terhubung</h2>
        <p className="compact-help">
          Slot Flow aktif mengendalikan antrean render. Slot TikTok aktif adalah tujuan posting
          konten baru profil bisnisnya; draft lama tetap ke akun semula. Sesi login tetap di profil
          Chrome connector; Asiko hanya menyimpan nama slot, akun terdeteksi, status, dan saldo terakhir terbaca.
        </p>
      </div>
      <button type="button" className="btn btn-outline btn-small" disabled={loading || !!busy} onClick={() => void load()}>
        <RefreshCw size={15}/> Muat ulang
      </button>
    </div>

    <p className="compact-help">
      Paket {view.plan}. {limitText('Flow', view.limits.flow)}. {limitText('TikTok', view.limits.tiktok)}.
      Produksi lewat VPS bisa jalan saat PC Anda mati, tetapi jumlah jendela Chrome yang aktif bersamaan
      bergantung kapasitas RAM VPS.
    </p>
    {view.productionVisible === false && <p className="compact-help" role="status">
      Status connector dan pengikatan akun hanya ditampilkan/dilakukan admin produksi.
      Slot Anda tetap tersimpan; status di bawah bukan berarti akun terputus.
    </p>}

    {view.machines.length > 0 && <ul className="account-slot-machines" aria-label="Mesin connector">
      {view.machines.map(machine => <li key={machine.machine} className="account-slot-machine">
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
    {view.machines.some(machine => !machine.fresh) && <p className="compact-help" role="status">
      Mesin yang terputus ditampilkan apa adanya dan tidak tertutup mesin lain yang masih melapor.
    </p>}
    {view.machines.filter(machine => machine.held).map(machine => <p key={machine.machine} className="compact-help" role="status">
      {machine.machine}: {machine.resourceReason ?? 'Pekerjaan baru ditahan agar mesin tetap responsif.'}
      {' '}Pekerjaan yang sedang jalan tidak dihentikan.
    </p>)}

    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}

    {view.slots.length === 0
      ? <p className="compact-help">Belum ada slot akun. Buat slot kosong di bawah, lalu hubungkan akunnya lewat layar connector.</p>
      : (['flow', 'tiktok'] as Platform[]).map(group => {
        const slots = view.slots.filter(slot => slot.platform === group);
        if (!slots.length) return null;
        return <div key={group} className="account-slot-group">
          <h3>{platformLabel[group]}</h3>
          <ul className="account-slot-list">
            {slots.map(slot => {
              const href = slotScreenHref(slot, canOpenScreen, view.machines);
              const machineName = slot.liveMachine ?? slot.machine;
              const machineKnown = view.machines.find(item => item.machine === machineName);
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
                    ? ' Tujuan posting konten baru profil ini.' : ''}
                </p>
                <div className="account-slot-actions">
                  {!slot.active && <button type="button" className="btn btn-dark btn-small" disabled={!!busy}
                    onClick={() => activate(slot)}>Aktifkan</button>}
                  {href
                    ? <a className="btn btn-outline btn-small" href={href}><Monitor size={15}/> {slotScreenLabel(slot.status)}</a>
                    : canOpenScreen && machineName && machineKnown && (!machineKnown.fresh || !machineKnown.screen)
                      ? <span className="compact-help">
                          Layar mesin {machineName} tidak dibuka: mesin {machineKnown.fresh ? 'tidak punya layar' : 'sedang terputus'}.
                        </span>
                      : <span className="compact-help">
                          {canOpenScreen
                            ? 'Langkah berikutnya: nyalakan connector, lalu hubungkan akun ini dari Layar connector.'
                            : 'Langkah berikutnya: minta admin membuka Layar connector untuk menghubungkan akun ini.'}
                        </span>}
                </div>
                <details className="account-slot-detail" open={slot.active || undefined}>
                  <summary>Detail slot</summary>
                  <p className="compact-help">
                    {machineName ? `Mesin ${machineName}. ` : 'Mesin connector belum diketahui. '}
                    {slot.note ?? ''}
                  </p>
                  {fallbackControlVisible(slot) && <label className="account-slot-fallback">
                    <input type="checkbox" checked={slot.allowFallback === true} disabled={!!busy}
                      onChange={event => void patch(slot, { allowFallback: event.target.checked },
                        event.target.checked
                          ? 'Akun Flow lain boleh dipakai hanya bila saldo terbaca akun aktif tidak cukup. Akun yang dipakai akan dicatat.'
                          : 'Hanya akun Flow aktif yang boleh dipakai.')}/>
                    <span>
                      Izinkan akun Flow lain hanya bila saldo terbaca akun aktif tidak cukup.
                      <small>Bawaan mati. Pilihan ini tidak berlaku saat akun aktif tidak terdeteksi, perlu login, atau bermasalah: pekerjaan berhenti dan menunggu Anda. Asiko tidak berpindah akun diam-diam.</small>
                    </span>
                  </label>}
                  {slot.platform === 'flow' && !slot.active && slot.allowFallback === true &&
                    <p className="compact-help">Akun cadangan diizinkan untuk slot ini; berlaku bila slot ini diaktifkan dan saldonya tidak cukup.</p>}
                  {slot.overPlanLimit && <p className="compact-help" role="status">
                    Slot {platformLabel[slot.platform]} melebihi batas paket sekarang.
                    {slot.planRetained === true ? ' Slot ini dipertahankan dalam batas paket.' : ' Slot ini belum dipertahankan; aktifkan untuk memilih slot yang dipertahankan.'}
                  </p>}
                  {!slot.accountRef && canOpenScreen && <label className="account-slot-bind">
                    Hubungkan ke akun terdeteksi
                    <select defaultValue="" disabled={!!busy} onChange={event => bind(slot, event.currentTarget)}>
                      <option value="">Pilih akun yang sudah login di connector…</option>
                      {slot.platform === 'flow'
                        ? (view.liveFlowAccounts ?? [])
                          .filter(item => item.fresh && !item.problem &&
                            (!item.profileStatus || item.profileStatus === 'READY'))
                          .map(item =>
                            <option key={`${item.machine}|${item.profileRef}|${item.account}`}
                              value={`${item.account}|${item.machine}|${item.profileRef}`}>
                              {item.account} · {item.machine}{item.credits === null ? ' · kredit belum terbaca' : ` · ${item.credits} kredit`}
                            </option>)
                        : (view.liveTikTokAccounts ?? [])
                          .filter(item => item.status === 'connected' && item.canPublish !== false)
                          .map(item =>
                            <option key={item.openId} value={item.openId}>@{item.username ?? item.openId}</option>)}
                    </select>
                    <small>Login dilakukan di Layar connector. Asiko hanya menyimpan akun terdeteksi, bukan cookie/sesi. Akun bermasalah atau tanpa izin posting tidak ditawarkan.</small>
                  </label>}
                  <div className="account-slot-actions">
                    <details className="account-slot-edit">
                      <summary>Ubah nama</summary>
                      <form onSubmit={event => {
                        event.preventDefault();
                        const label = String(new FormData(event.currentTarget).get('label') ?? '').trim();
                        if (label) void patch(slot, { label }, 'Nama slot disimpan.');
                      }}>
                        <label>Nama slot<input name="label" defaultValue={slot.label} maxLength={80} required/></label>
                        <button type="submit" className="btn btn-outline btn-small" disabled={!!busy}>Simpan nama</button>
                      </form>
                    </details>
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

    <form className="form-grid account-slot-add" onSubmit={addSlot}>
      <label>Platform
        <select value={platform} onChange={event => setPlatform(event.target.value as Platform)}>
          <option value="flow">Google Flow</option>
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
              : `Slot kosong belum terhubung ke akun.${firstSlotOfProfile ? ' Slot pertama profil ini otomatis menjadi akun aktif.' : ''} Setelah dibuat, login dilakukan lewat layar connector.`}
        </p>
      </div>
    </form>
  </section>;
}
