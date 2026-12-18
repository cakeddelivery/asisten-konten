'use client';

// Operational numbers are shown at their final value immediately: a count-up
// animation made screenshots/audits read wrong intermediate values
// (audit 2026-12-18). Kept as a component so call sites stay unchanged.
export function CountUp({ value }: { value: string }) {
  return <>{value}</>;
}
