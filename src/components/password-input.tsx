'use client';
import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

// Password box with a show/hide button; the value never leaves the form.
export function PasswordInput() {
  const [shown, setShown] = useState(false);
  return <span className="pass-field">
    <input name="password" type={shown ? 'text' : 'password'} autoComplete="current-password" required maxLength={1024}/>
    <button type="button" onClick={() => setShown(value => !value)} aria-label={shown ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'} aria-pressed={shown}>
      {shown ? <EyeOff size={18}/> : <Eye size={18}/>}
    </button>
  </span>;
}
