'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Monitor, Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  canAddSlot, limitText, slotScreenHref, slotScreenLabel,
  slotStatusLabel, slotStatusTone, type SlotLimitView, type SlotUiStatus,
} from '@/lib/account-slot-ui';

// Akun Terhubung: user-controlled account slots over sessions that stay inside
// the connector Chrome profile. This page only talks to /api/account-slots; it
// never receives or shows a Google/TikTok cookie, session, or token.

type Platform = 'flow' | 'tiktok';
type Slot = {
  id: string; platform: Platform; label: string; businessProfileId: string;
  machine?: string; profileRef?: string; accountRef?: string; handle?: string;
  active: boolean; allowFallback?: boolean; credits?: number; creditsReadAt?: string;
  resetAt?: string; lastUsedAt?: string; lastErrorCode?: string;
  status: SlotUiStatus; liveCredits?: number | null; liveMachine?: string; overPlanLimit?: boolean; planRetained?: boolean;
  liveProfileRef?: string; note?: string;
};
type Machine = { machine: string; reportedAt: number; fresh: boolean; profiles: number; renderer: boolean; busy: boolean; held?: boolean; resourceReason?: string | null; resourceSummary?: string | null };
type View = {
  mode?: string;
  plan: string;
  liveFlowAccounts?: { machine: string; profileRef: string; account: string; credits: number | null; fresh: boolean }[];
  liveTikTokAccounts?: { openId: string; username?: string; status: string }[];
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

export function AccountSlots({ canOpenScreen }: { canOpenScreen: boolean }) {
  const [view, setView] = useState<View>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [platform, setPlatform] = useState<Platform>('flow');
  const [profileId, setProfileId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await readView(await fetch('/api/account-slots', { cache: 'no-store' }));
      setView(next);
      setProfileId(current => current || next.profiles[0]?.id || '');
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Data akun belum bisa dimuat. Coba lagi.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function mutate(key: string, run: () => Promise<Response>, done: string) {
    if (busy) return;
    setBusy(key); setError(''); setNotice('');
    try {
      setView(await readView(await run()));
      setNotice(done);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Perubahan belum bisa disimpan. Coba lagi.');
    } finally { setBusy(''); }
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
    await mutate('add', () => fetch('/api/account-slots', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform, label, businessProfileId: profileId }),
    }), 'Slot kosong dibuat. Hubungkan akunnya lewat layar connector.');
    form.reset();
  }

  function bind(slot: Slot, value: string) {
    if (!value) return;
    const [accountRef, machine, profileRef] = value.split('|');
    void patch(slot, { bind: { accountRef, ...(machine ? { machine } : {}), ...(profileRef ? { profileRef } : {}) } },
      `Slot “${slot.label}” terhubung ke akun terdeteksi.`);
  }

  function activate(slot: Slot) {
    if (slot.overPlanLimit && slot.planRetained !== true) {
      const limit = view?.limits[slot.platform].limit ?? 0;
      const others = (view?.slots ?? []).filter(item => item.platform === slot.platform && item.id !== slot.id);
      const retain = [slot.id, ...others.filter(item => item.planRetained === true || item.active).map(item => item.id),
        ...others.map(item => item.id)].filter((id, index, all) => all.indexOf(id) === index).slice(0, Math.max(limit, 1));
      if (!window.confirm(`Slot ${platformLabel[slot.platform]} melebihi batas paket sekarang. Aktifkan “${slot.label}” dan pertahankan ${retain.length} slot terpilih? Slot lain tetap tampil tetapi tidak bisa diaktifkan.`)) return;
      void patch(slot, { active: true, retainSlotIds: retain }, `Slot “${slot.label}” sekarang aktif dan dipertahankan dalam batas paket.`);
      return;
    }
    void patch(slot, { active: true }, `Slot “${slot.label}” sekarang aktif.`);
  }

  function remove(slot: Slot) {
    if (!window.confirm(`Cabut slot “${slot.label}”? Ini hanya menghapus metadata slot di Asiko, bukan logout dari Chrome connector.`)) return;
    void mutate(slot.id, () => fetch(`/api/account-slots?id=${encodeURIComponent(slot.id)}`, { method: 'DELETE' }), 'Slot dicabut dari Asiko.');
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

  return <section className="work-card account-slots" aria-labelledby="account-slots-heading">
    <div className="section-title-row">
      <div>
        <h2 id="account-slots-heading">Akun Terhubung</h2>
        <p className="compact-help">
          Slot Flow dan TikTok yang Anda kendalikan sendiri. Sesi login tetap di profil Chrome connector;
          Asiko hanya menyimpan nama slot, akun terdeteksi, status, dan saldo terakhir terbaca.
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

    {view.machines.length > 0 && <div className="account-slot-machines" aria-label="Mesin connector">
      {view.machines.map(machine => <span key={machine.machine} className={`pill ${!machine.fresh ? 'pill-bad' : machine.held ? 'pill-warn' : 'pill-ok'}`}>
        {machine.machine}: {!machine.fresh ? 'terputus' : machine.held ? 'pekerjaan baru ditahan' : machine.busy ? 'melapor · sedang bekerja' : 'melapor'}
        {' · '}{when.format(new Date(machine.reportedAt))} WIB
        {machine.resourceSummary ? ` · ${machine.resourceSummary}` : ''}
      </span>)}
    </div>}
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
              const href = slotScreenHref(slot, canOpenScreen);
              const credits = slot.liveCredits ?? slot.credits;
              return <li key={slot.id} className="account-slot-card">
                <div className="account-slot-head">
                  <div>
                    <strong>{slot.label}</strong>
                    <small>{slot.handle ?? slot.accountRef ?? 'Akun belum terhubung'} · {profileName(slot.businessProfileId)}</small>
                  </div>
                  <span className={`pill pill-${slotStatusTone[slot.status]}`}>{slotStatusLabel[slot.status]}</span>
                </div>
                <p className="compact-help">
                  {slot.active ? <b>Akun aktif. </b> : 'Belum aktif. '}
                  {(slot.liveMachine ?? slot.machine) ? `Mesin ${slot.liveMachine ?? slot.machine}. ` : 'Mesin connector belum diketahui. '}
                  {slot.platform === 'flow' && (credits === null || credits === undefined
                    ? 'Saldo Flow belum terbaca.'
                    : `Saldo Flow ${numbers.format(credits)} kredit${slot.creditsReadAt ? ` · terakhir dibaca ${when.format(new Date(slot.creditsReadAt))} WIB` : ' · terbaca dari connector'}.`)}
                  {slot.note ? ` ${slot.note}` : ''}
                </p>
                {slot.platform === 'flow' && <label className="account-slot-fallback">
                  <input type="checkbox" checked={slot.allowFallback === true} disabled={!!busy}
                    onChange={event => void patch(slot, { allowFallback: event.target.checked },
                      event.target.checked
                        ? 'Akun Flow lain boleh dipakai bila saldo akun aktif tidak cukup. Akun yang dipakai akan dicatat.'
                        : 'Hanya akun Flow aktif yang boleh dipakai.')}/>
                  <span>
                    Izinkan akun Flow lain bila saldo akun aktif tidak cukup.
                    <small>Bawaan mati. Bila mati, pekerjaan berhenti dan menunggu Anda mengaktifkan slot lain; Asiko tidak berpindah akun diam-diam.</small>
                  </span>
                </label>}
                {slot.overPlanLimit && <p className="compact-help" role="status">
                  Slot {platformLabel[slot.platform]} melebihi batas paket sekarang.
                  {slot.planRetained === true ? ' Slot ini dipertahankan dalam batas paket.' : ' Slot ini belum dipertahankan; aktifkan untuk memilih slot yang dipertahankan.'}
                </p>}
                {!slot.accountRef && canOpenScreen && <label className="account-slot-bind">
                  Hubungkan ke akun terdeteksi
                  <select defaultValue="" disabled={!!busy} onChange={event => bind(slot, event.target.value)}>
                    <option value="">Pilih akun yang sudah login di connector…</option>
                    {slot.platform === 'flow'
                      ? (view.liveFlowAccounts ?? []).filter(item => item.fresh).map(item =>
                        <option key={`${item.machine}|${item.profileRef}|${item.account}`}
                          value={`${item.account}|${item.machine}|${item.profileRef}`}>
                          {item.account} · {item.machine}{item.credits === null ? ' · kredit belum terbaca' : ` · ${item.credits} kredit`}
                        </option>)
                      : (view.liveTikTokAccounts ?? []).filter(item => item.status === 'connected').map(item =>
                        <option key={item.openId} value={item.openId}>@{item.username ?? item.openId}</option>)}
                  </select>
                  <small>Login dilakukan di Layar connector. Asiko hanya menyimpan akun terdeteksi, bukan cookie/sesi.</small>
                </label>}
                <div className="account-slot-actions">
                  {!slot.active && <button type="button" className="btn btn-dark btn-small" disabled={!!busy}
                    onClick={() => activate(slot)}>Aktifkan</button>}
                  {href
                    ? <a className="btn btn-outline btn-small" href={href}><Monitor size={15}/> {slotScreenLabel(slot.status)}</a>
                    : <span className="compact-help">
                        {canOpenScreen
                          ? 'Langkah berikutnya: nyalakan connector, lalu hubungkan akun ini dari Layar connector.'
                          : 'Langkah berikutnya: minta admin membuka Layar connector untuk menghubungkan akun ini.'}
                      </span>}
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
              : 'Slot kosong belum terhubung ke akun. Setelah dibuat, login dilakukan lewat layar connector.'}
        </p>
      </div>
    </form>
  </section>;
}
