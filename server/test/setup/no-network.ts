// Tests must run offline: every source is injected (fixture fetchers, FakeProvider). Any real
// HTTP request or outbound socket from a test fails loudly instead of silently hitting a public API.
import net from 'node:net';

const blocked = (what: string) => {
  throw new Error(`Network access is disabled in tests (${what}). Inject a fake fetcher instead.`);
};

globalThis.fetch = (async (input: unknown) => blocked(`fetch ${String(input)}`)) as typeof fetch;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const opts = args[0] as { path?: string } | undefined;
  // Allow local IPC (named pipes / unix sockets); block TCP.
  if (opts && typeof opts === 'object' && typeof opts.path === 'string') return connect.apply(this, args as never);
  return blocked(`socket connect ${JSON.stringify(args[0])}`);
} as typeof connect;
