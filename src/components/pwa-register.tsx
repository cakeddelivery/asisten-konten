'use client';
import { useEffect } from 'react';
import { registerWorker } from '@/lib/push-client';

// Registers Asiko's service worker on every page, so the site can be installed as an app (PWA) from anywhere.
export function PwaRegister() {
  useEffect(() => { void registerWorker(); }, []);
  return null;
}
