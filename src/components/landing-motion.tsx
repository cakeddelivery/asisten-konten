'use client';
import { useEffect } from 'react';

// Landing page motion: elements marked .reveal / .reveal-zoom / [data-observe] get .is-visible when they scroll
// into view, [data-count] numbers count up once, and the nav gets a border after the first scroll.
// Without JavaScript (or with reduced motion) everything is simply shown.
export function LandingMotion() {
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const targets = document.querySelectorAll<HTMLElement>('.reveal, .reveal-zoom, [data-observe]');
    const count = (element: HTMLElement) => {
      const end = Number(element.dataset.count);
      if (!Number.isFinite(end)) return;
      if (reduced) { element.textContent = element.dataset.format ? new Intl.NumberFormat('id-ID').format(end) : String(end); return; }
      const start = performance.now(), length = 1200;
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / length), value = Math.round(end * (1 - Math.pow(1 - t, 3)));
        element.textContent = element.dataset.format ? new Intl.NumberFormat('id-ID').format(value) : String(value);
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        element.classList.add('is-visible');
        element.querySelectorAll<HTMLElement>('[data-count]').forEach(count);
        observer.unobserve(element);
      }
    }, { rootMargin: '0px 0px -10% 0px', threshold: .12 });
    targets.forEach(target => observer.observe(target));
    const nav = document.querySelector<HTMLElement>('.lp-nav');
    const onScroll = () => { if (nav) nav.dataset.scrolled = String(window.scrollY > 8); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer.disconnect(); window.removeEventListener('scroll', onScroll); };
  }, []);
  return null;
}
