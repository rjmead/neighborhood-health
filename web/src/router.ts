import { useSyncExternalStore } from 'react';

/** A tiny history-based router: two routes, no dependency. */
const EVENT = 'app:navigate';

function subscribe(cb: () => void): () => void {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(EVENT, cb);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function navigate(to: string): void {
  if (to === window.location.pathname) return;
  window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(EVENT));
  window.scrollTo(0, 0);
}

export type Route = { name: 'home' } | { name: 'zip'; zip: string } | { name: 'not_found' };

export function matchRoute(path: string): Route {
  if (path === '/' || path === '') return { name: 'home' };
  const m = /^\/zip\/([^/]*)\/?$/.exec(path);
  if (m) return { name: 'zip', zip: decodeURIComponent(m[1] ?? '') };
  return { name: 'not_found' };
}
