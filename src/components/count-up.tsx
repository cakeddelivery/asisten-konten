'use client';
import { useEffect, useRef, useState } from 'react';

// A number that counts up from where it was to its new value. Text that is not a whole number is shown as is,
// and with reduced motion the final value appears at once.
export function CountUp({ value }: { value: string }) {
  const end = /^\d+$/.test(value) ? Number(value) : NaN;
  const [shown, setShown] = useState(Number.isFinite(end) ? 0 : end);
  const from = useRef(0);
  useEffect(() => {
    if (!Number.isFinite(end)) return;
    const start = from.current;
    from.current = end;
    if (start === end || matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(end); return; }
    const began = performance.now(), length = 900;
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - began) / length);
      setShown(Math.round(start + (end - start) * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [end]);
  return <>{Number.isFinite(end) ? shown : value}</>;
}
