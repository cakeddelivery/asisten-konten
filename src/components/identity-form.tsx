'use client';
import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';

const messages: Record<string, string> = {
  name: 'Isi nama lengkap, minimal 3 huruf.',
  whatsapp: 'Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.',
  username: 'Username 3–30 karakter: huruf kecil, angka, titik, atau garis bawah, diawali dan diakhiri huruf/angka.',
  username_taken: 'Username itu sudah dipakai. Coba yang lain.',
  password: 'Kata sandi minimal 8 karakter dan berisi huruf serta angka.',
  confirm: 'Konfirmasi kata sandi tidak sama.',
  account: 'Sesi berakhir. Masuk lagi dengan Google.',
};

// Identity form: shown after the first Google sign-in (all fields required) and later from Akun to edit them.
export function IdentityForm({ email, fullName, whatsapp, username, hasPassword, next }: {
  email: string; fullName: string; whatsapp: string; username: string; hasPassword: boolean; next: string;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (data.password !== data.confirm) return setError(messages.confirm);
    if (!hasPassword && !data.password) return setError(messages.password);
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/account/identity', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName: data.fullName, whatsapp: data.whatsapp, username: data.username.trim().toLowerCase(), password: data.password || undefined }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) { setError(messages[result.error] ?? 'Belum bisa disimpan. Coba lagi.'); return; }
      window.location.assign(next);
    } catch { setError('Koneksi terputus. Coba lagi.'); }
    finally { setBusy(false); }
  }
  return <form className="form-grid" onSubmit={submit} noValidate>
    <label className="full">Nama lengkap<input name="fullName" defaultValue={fullName} autoComplete="name" required maxLength={120}/></label>
    <label className="full">Nomor WhatsApp aktif<input name="whatsapp" defaultValue={whatsapp ? '+' + whatsapp : ''} inputMode="tel" autoComplete="tel" placeholder="0812 3456 7890" required maxLength={20}/>
      <span className="compact-help">Untuk konfirmasi pembayaran, pengingat, invoice, dan info akses akun.</span></label>
    <label className="full">Email aktif<input value={email} readOnly aria-readonly="true"/>
      <span className="compact-help">Dari akun Google Anda. Dipakai untuk invoice dan informasi login.</span></label>
    <label className="full">Username<input name="username" defaultValue={username} autoComplete="username" required maxLength={30} pattern="[a-z0-9._]{3,30}" spellCheck={false} autoCapitalize="none"/>
      <span className="compact-help">Dibuat dari email Anda; boleh diganti. Dipakai untuk masuk tanpa Google.</span></label>
    <label>{hasPassword ? 'Kata sandi baru (opsional)' : 'Kata sandi'}<span className="pass-field"><input name="password" type={shown ? 'text' : 'password'} autoComplete="new-password" minLength={8} maxLength={128} required={!hasPassword}/>
      <button type="button" onClick={() => setShown(value => !value)} aria-label={shown ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}>{shown ? <EyeOff size={18}/> : <Eye size={18}/>}</button></span></label>
    <label>Ulangi kata sandi<input name="confirm" type={shown ? 'text' : 'password'} autoComplete="new-password" maxLength={128} required={!hasPassword}/></label>
    <p className="full compact-help">Minimal 8 karakter, berisi huruf dan angka.</p>
    {error && <p className="full auth-alert" role="alert">{error}</p>}
    <button className="btn btn-primary btn-lg full" type="submit" disabled={busy}>{busy ? 'Menyimpan…' : hasPassword ? 'Simpan perubahan' : 'Simpan & masuk ke dashboard'}</button>
  </form>;
}
