import { useState, type FormEvent } from 'react';
import type { WorkspaceData } from '@/lib/workspace-data';

type Accounts = NonNullable<WorkspaceData['flowAccounts']>;
const numbers = new Intl.NumberFormat('id-ID');

export function FlowPool({ accounts, busy, save }: {
  accounts: Accounts;
  busy: boolean;
  save: (accounts: Accounts) => Promise<boolean>;
}) {
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState('');
  const total = accounts.reduce((sum, account) => sum + account.credits, 0);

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
    <h2 id="flow-pool-heading">Pool Google Flow</h2>
    <p>{numbers.format(total)} kredit tercatat dari {accounts.length} akun untuk render video.</p>
    <p>Catat saldo dari Google Flow secara manual. Untuk saldo Family Sharing, catat sekali melalui akun pengelola.</p>
    <form className="form-grid" onSubmit={update}>
      <label>Email akun Google<input name="email" type="email" maxLength={254} required/></label>
      <label>Saldo terakhir<input name="credits" type="number" min={0} max={1_000_000} step={1} required/></label>
      <button className="btn btn-outline" disabled={busy}>Simpan saldo</button>
    </form>
    {accounts.length > 0 && <>
      <ul className="draft-list">{accounts.map(account => <li key={account.email}>
        <button type="button" disabled={busy} onClick={async () => {
          if (await save(accounts.filter(item => item.email !== account.email))) {
            setSelected('');
            setNotice('Akun dilepas dari pool.');
          }
        }} aria-label={`Lepas ${account.email} dari pool`}>
          <span>{account.email}<small>{numbers.format(account.credits)} kredit · {new Date(account.updatedAt).toLocaleString('id-ID', {timeZone:'Asia/Jakarta'})} WIB</small></span>
          <span>Lepas</span>
        </button>
      </li>)}</ul>
      <form className="form-grid" onSubmit={rotate}>
        <label>Kredit yang dibutuhkan untuk render<input name="needed" type="number" min={1} max={1_000_000} step={1} required/></label>
        <button className="btn btn-dark" disabled={busy}>Pilih akun render</button>
      </form>
    </>}
    {notice && <p role="status">{notice}</p>}
    {selected && <a className="text-link" href="https://labs.google/fx/tools/flow" target="_blank" rel="noreferrer">Buka Google Flow</a>}
  </section>;
}
