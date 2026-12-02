import { useEffect, useState } from 'react';

type HealthState =
  | { status: 'loading' }
  | { status: 'ok'; body: unknown }
  | { status: 'error'; message: string };

export function App() {
  const [health, setHealth] = useState<HealthState>({ status: 'loading' });

  useEffect(() => {
    fetch('/api/health')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setHealth({ status: 'ok', body: await res.json() });
      })
      .catch((err: unknown) => {
        setHealth({ status: 'error', message: err instanceof Error ? err.message : String(err) });
      });
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 640, margin: '3rem auto', padding: '0 16px' }}>
      <h1>Neighborhood Health Snapshot — coming soon</h1>
      <p>
        API status:{' '}
        {health.status === 'loading' && 'checking…'}
        {health.status === 'ok' && <code>{JSON.stringify(health.body)}</code>}
        {health.status === 'error' && <span>unavailable ({health.message})</span>}
      </p>
    </main>
  );
}
