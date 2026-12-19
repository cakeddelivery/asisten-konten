'use client';
import { useEffect, useState } from 'react';

// Which team portraits exist, loaded once per page and shared by every avatar.
let loading: Promise<Record<string, number>> | undefined;
const listeners = new Set<(times: Record<string, number>) => void>();
export function refreshAgentPhotos() {
  loading = fetch('/api/agents/photos', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  void loading.then(times => listeners.forEach(listener => listener(times)));
  return loading;
}
export function useAgentPhotos() {
  const [times, setTimes] = useState<Record<string, number>>({});
  useEffect(() => {
    listeners.add(setTimes);
    void (loading ?? refreshAgentPhotos()).then(setTimes);
    return () => { listeners.delete(setTimes); };
  }, []);
  return times;
}

// The portrait of an AI team member, or their initial until the super admin has made one.
export function AgentAvatar({ name, className = 'ai-worker-avatar' }: { name: string; className?: string }) {
  const times = useAgentPhotos();
  const version = times[name];
  const [broken, setBroken] = useState(0);
  const show = !!version && broken !== version;
  return <span className={className} data-photo={show} title={show ? name : `${name} — foto belum dibuat`}>
    {show ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/agents/photos?name=${encodeURIComponent(name)}&v=${version}`} alt="" loading="lazy"
      onError={() => { setBroken(version); void refreshAgentPhotos(); }}/> : name[0]}
  </span>;
}
