'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { themeStorageKey as storageKey } from '@/lib/theme';

// The Asiko monogram: an orange "Continuous Ribbon Flow" A with a charcoal right leg (white in dark mode).
// `mono` draws it in one colour, for the app icon (white on orange).
export function Monogram({ size = 32, mono, className }: { size?: number; mono?: string; className?: string }) {
  return <svg className={'monogram ' + (className ?? '')} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <path className="monogram-leg" d="M31 9 51 55" fill="none" stroke={mono ?? 'var(--logo-leg)'} strokeWidth="10" strokeLinecap="round"/>
    <path className="monogram-ribbon" d="M31 9 14 49Q11.5 56 18.5 52.5L44 34" fill="none" stroke={mono ?? '#FF5A00'} strokeWidth="10" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M14.6 47.6Q11.5 56 18.5 52.5" fill="none" stroke={mono ?? '#D94600'} strokeWidth="10" strokeLinecap="round"/>
    <path className="monogram-arrow" d="M54.5 26.4 48.5 41.9 37.9 27.3z" fill={mono ?? '#FF5A00'}/>
  </svg>;
}

// Wordmark lockup: monogram, ASIKO in Plus Jakarta Sans 800, tagline at about 38% of the wordmark size.
export function Logo({ href = '/', tagline = true, className }: { href?: string; tagline?: boolean; className?: string }) {
  return <Link href={href} className={'logo ' + (className ?? '')} aria-label="Asiko, ke beranda">
    <Monogram size={34}/>
    <span className="logo-text"><span className="logo-word">ASIKO</span>{tagline && <span className="logo-tag">ASISTEN KONTEN</span>}</span>
  </Link>;
}

// The same lockup without a link, for decorative mockups.
export function LogoMark() {
  return <span className="logo"><Monogram size={34}/><span className="logo-text"><span className="logo-word">ASIKO</span><span className="logo-tag">ASISTEN KONTEN</span></span></span>;
}

type Theme = 'light' | 'dark';
function currentTheme(): Theme {
  const set = document.documentElement.dataset.theme;
  if (set === 'light' || set === 'dark') return set;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// Light/dark switch. The choice is kept per browser; without one the page follows the system setting.
export function ThemeToggle({ label = false, className }: { label?: boolean; className?: string }) {
  const [theme, setTheme] = useState<Theme>();
  useEffect(() => {
    setTheme(currentTheme());
    const media = matchMedia('(prefers-color-scheme: dark)');
    const follow = () => setTheme(currentTheme());
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, []);
  function toggle() {
    const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.dataset.theme = next;
    try { localStorage.setItem(storageKey, next); } catch { /* the choice only lasts this page view */ }
    setTheme(next);
    window.setTimeout(() => root.classList.remove('theme-switching'), 400);
  }
  const dark = theme === 'dark';
  const text = dark ? 'Mode terang' : 'Mode malam';
  return <button type="button" className={'theme-toggle ' + (label ? 'theme-toggle-label ' : '') + (className ?? '')}
    onClick={toggle} aria-label={label ? undefined : text} title={text} aria-pressed={theme ? dark : undefined}>
    <span className="theme-icon" data-dark={dark}>{dark ? <Sun size={18}/> : <Moon size={18}/>}</span>
    {label && <span>{text}</span>}
  </button>;
}
