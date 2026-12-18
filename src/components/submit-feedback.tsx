'use client';
import Link from 'next/link';
import { CheckCircle2, LoaderCircle, TriangleAlert } from 'lucide-react';

export type SubmitFeedbackState = {
  kind: 'busy' | 'ok' | 'error';
  text: string;
  /** Form field name to highlight/focus when this is the cause. */
  field?: string;
  /** Button that fixes it / page that fixes it. */
  action?: { label: string; href?: string; onClick?: () => void };
} | null;

/** Feedback right next to the submit button (never only at the top of the
 * form): animated busy, success check, or the exact field/action to fix. */
export function SubmitFeedback({ feedback }: { feedback: SubmitFeedbackState }) {
  if (!feedback) return null;
  const Icon = feedback.kind === 'busy' ? LoaderCircle : feedback.kind === 'ok' ? CheckCircle2 : TriangleAlert;
  return <p className="submit-feedback full" data-kind={feedback.kind} role={feedback.kind === 'error' ? 'alert' : 'status'} aria-live="polite">
    <Icon size={17} aria-hidden="true" className="submit-feedback-icon"/>
    <span>{feedback.text}</span>
    {feedback.action && (feedback.action.href
      ? <Link className="btn btn-outline btn-small" href={feedback.action.href}>{feedback.action.label}</Link>
      : <button type="button" className="btn btn-outline btn-small" onClick={feedback.action.onClick}>{feedback.action.label}</button>)}
  </p>;
}

/** Mark + focus the field that caused the failure, inside its own form. */
export function focusField(form: HTMLFormElement | null | undefined, field?: string) {
  if (!form || !field) return;
  const el = form.elements.namedItem(field) as HTMLElement | null;
  if (!el) return;
  el.setAttribute('aria-invalid', 'true');
  el.classList.add('field-invalid');
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if ('focus' in el) (el as HTMLInputElement).focus({ preventScroll: true });
  const clear = () => { el.removeAttribute('aria-invalid'); el.classList.remove('field-invalid'); el.removeEventListener('input', clear); };
  el.addEventListener('input', clear);
}
export const busyFeedback = (text = 'Menyimpan…'): SubmitFeedbackState => ({ kind: 'busy', text });
export const okFeedback = (text: string): SubmitFeedbackState => ({ kind: 'ok', text });
export const errorFeedback = (text: string, field?: string, action?: NonNullable<SubmitFeedbackState>['action']): SubmitFeedbackState =>
  ({ kind: 'error', text, field, action });

/** A submit/action button that visibly works: spinner + busy label while the
 * request runs, disabled + aria-busy so a second click cannot double-submit.
 * Every important dashboard submit uses this (or shows SubmitFeedback right
 * beside it) — a click must never look like nothing happened. */
export function SubmitButton({ busy, busyLabel, children, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; busyLabel?: string }) {
  return <button {...props} type={props.type ?? 'button'} disabled={busy || props.disabled} aria-busy={busy || undefined}>
    {busy
      ? <><LoaderCircle size={15} aria-hidden="true" className="submit-feedback-icon submit-spin"/> {busyLabel ?? 'Memproses…'}</>
      : children}
  </button>;
}
