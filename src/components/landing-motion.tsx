'use client';
import { useEffect } from 'react';

// Landing page motion: elements marked .reveal / .reveal-zoom / [data-observe] get .is-visible when they scroll
// into view, [data-count] numbers count up once, the nav gets a border after the first scroll, a thin bar shows
// how far the page is read, and feature cards tilt toward the pointer.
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
    const progress = document.querySelector<HTMLElement>('.lp-progress');
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (nav) nav.dataset.scrolled = String(window.scrollY > 8);
        const room = document.documentElement.scrollHeight - innerHeight;
        if (progress) progress.style.transform = `scaleX(${room > 0 ? Math.min(1, window.scrollY / room) : 0})`;
      });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    // Cards lean toward the pointer and a soft light follows it (mouse and trackpad only).
    const cleanups: (() => void)[] = [];
    if (!reduced && matchMedia('(hover: hover) and (pointer: fine)').matches) {
      document.querySelectorAll<HTMLElement>('.bento-card, .lp-fact, .lp-quote').forEach(card => {
        const move = (event: PointerEvent) => {
          const box = card.getBoundingClientRect();
          const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
          card.dataset.hover = ''; card.dataset.touched = '';
          card.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
          card.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
          card.style.setProperty('--ry', `${((x - .5) * 6).toFixed(2)}deg`);
          card.style.setProperty('--rx', `${((.5 - y) * 6).toFixed(2)}deg`);
        };
        const leave = () => { delete card.dataset.hover; card.style.setProperty('--rx', '0deg'); card.style.setProperty('--ry', '0deg'); };
        card.classList.add('tilt');
        card.addEventListener('pointermove', move);
        card.addEventListener('pointerleave', leave);
        cleanups.push(() => { card.removeEventListener('pointermove', move); card.removeEventListener('pointerleave', leave); });
      });
    }
    return () => { observer.disconnect(); window.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); cleanups.forEach(clean => clean()); };
  }, []);
  return null;
}
