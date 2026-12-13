// Proxy behavior against real loopback upstreams: header rewriting, CORS
// reflection, local preflight, body piping, error mapping, and WebSocket
// upgrade tunneling. No mocks of the network stack — the module under test
// is plain node:http/node:net.
import { createHash } from 'node:crypto';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { describe, expect, test } from 'bun:test';
import { ServerProxy, type ProxyTarget } from './serverProxy';

const WEBVIEW_ORIGIN = 'vscode-webview://0123456789abcdef0123456789abcdef';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

interface Harness {
  upstream: Server;
  upstreamPort: number;
  proxy: ServerProxy;
  proxyPort: number;
  close: () => Promise<void>;
}

const listen = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('no address'));
    });
  });

const startHarness = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  options: { target?: ProxyTarget | null; upgrade?: (req: IncomingMessage, socket: Socket, head: Buffer) => void } = {},
): Promise<Harness> => {
  const upstream = createServer(handler);
  if (options.upgrade) upstream.on('upgrade', options.upgrade);
  // Upgraded sockets leave Node's own tracking behind on every runtime;
  // the harness destroys them itself so close() always completes.
  const upstreamSockets = new Set<Socket>();
  upstream.on('connection', (socket) => {
    upstreamSockets.add(socket);
    socket.on('close', () => upstreamSockets.delete(socket));
  });
  const upstreamPort = await listen(upstream);
  const target: ProxyTarget | null = options.target === undefined
    ? { protocol: 'http:', host: '127.0.0.1', port: upstreamPort }
    : options.target;
  const proxy = new ServerProxy({ getTarget: () => target });
  await proxy.start();
  return {
    upstream,
    upstreamPort,
    proxy,
    proxyPort: proxy.port,
    close: async () => {
      await proxy.stop();
      for (const socket of upstreamSockets) socket.destroy();
      upstreamSockets.clear();
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve());
        upstream.closeAllConnections?.();
      });
    },
  };
};

const readResponse = (req: RequestOptions): Promise<{ status: number; headers: IncomingMessage['headers']; body: string }> =>
  new Promise((resolve, reject) => {
    const request = httpRequest(req, (response) => {
      let body = '';
      response.setEncoding('utf-8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    request.on('error', reject);
    request.end();
  });

const readUntil = (socket: Socket, marker: string, timeoutMs = 4_000): Promise<string> =>
  new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`timed out waiting for ${JSON.stringify(marker)}; got ${JSON.stringify(data)}`));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      data += chunk.toString('utf-8');
      if (data.includes(marker)) {
        clearTimeout(timer);
        socket.off('data', onData);
        resolve(data);
      }
    };
    socket.on('data', onData);
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

describe('ServerProxy', () => {
  test('passes requests through and rewrites Origin/Host to the loopback target', async () => {
    const harness = await startHarness((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        origin: req.headers.origin,
        host: req.headers.host,
        url: req.url,
        method: req.method,
        forwardedHost: req.headers['x-forwarded-host'],
      }));
    });
    try {
      const result = await readResponse({
        host: '127.0.0.1',
        port: harness.proxyPort,
        path: '/api/pi/health?probe=1',
        method: 'GET',
        headers: { origin: WEBVIEW_ORIGIN, host: `127.0.0.1:${harness.proxyPort}` },
      });
      expect(result.status).toBe(200);
      const echoed = JSON.parse(result.body) as Record<string, string | undefined>;
      expect(echoed.origin).toBe(`http://127.0.0.1:${harness.upstreamPort}`);
      expect(echoed.host).toBe(`127.0.0.1:${harness.upstreamPort}`);
      expect(echoed.url).toBe('/api/pi/health?probe=1');
      expect(echoed.method).toBe('GET');
      expect(echoed.forwardedHost).toBe(`127.0.0.1:${harness.proxyPort}`);
    } finally {
      await harness.close();
    }
  });

  test('reflects the webview origin in CORS headers and allows credentials', async () => {
    const harness = await startHarness((_req, res) => {
      res.setHeader('access-control-allow-origin', 'http://127.0.0.1:1');
      res.setHeader('x-pichamber-file-revision', 'rev-1');
      res.end('ok');
    });
    try {
      const result = await readResponse({
        host: '127.0.0.1',
        port: harness.proxyPort,
        path: '/api/fs/raw?path=x',
        headers: { origin: WEBVIEW_ORIGIN },
      });
      expect(result.headers['access-control-allow-origin']).toBe(WEBVIEW_ORIGIN);
      expect(result.headers['access-control-allow-credentials']).toBe('true');
      expect(String(result.headers.vary ?? '')).toContain('Origin');
      expect(result.headers['x-pichamber-file-revision']).toBe('rev-1');
    } finally {
      await harness.close();
    }
  });

  test('answers CORS preflights locally without touching the upstream', async () => {
    let upstreamHits = 0;
    const harness = await startHarness((_req, res) => {
      upstreamHits += 1;
      res.end('no');
    });
    try {
      const result = await readResponse({
        host: '127.0.0.1',
        port: harness.proxyPort,
        path: '/api/pi/sessions',
        method: 'OPTIONS',
        headers: {
          origin: WEBVIEW_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-pichamber-directory',
        },
      });
      expect(result.status).toBe(204);
      expect(result.headers['access-control-allow-origin']).toBe(WEBVIEW_ORIGIN);
      const allowedHeaders = String(result.headers['access-control-allow-headers'] ?? '').toLowerCase();
      expect(allowedHeaders).toContain('content-type');
      expect(allowedHeaders).toContain('x-pichamber-directory');
      expect(upstreamHits).toBe(0);
    } finally {
      await harness.close();
    }
  });

  test('answers Private Network Access preflights with the allow header', async () => {
    const harness = await startHarness((_req, res) => res.end('no'));
    try {
      const result = await readResponse({
        host: '127.0.0.1',
        port: harness.proxyPort,
        path: '/auth/session',
        method: 'OPTIONS',
        headers: {
          origin: 'https://file+.vscode-resource.vscode-cdn.net',
          'access-control-request-method': 'GET',
          'access-control-request-private-network': 'true',
        },
      });
      expect(result.status).toBe(204);
      expect(result.headers['access-control-allow-private-network']).toBe('true');
      expect(result.headers['access-control-allow-origin']).toBe('https://file+.vscode-resource.vscode-cdn.net');
    } finally {
      await harness.close();
    }
  });

  test('omits the PNA header for ordinary preflights', async () => {
    const harness = await startHarness((_req, res) => res.end('no'));
    try {
      const result = await readResponse({
        host: '127.0.0.1',
        port: harness.proxyPort,
        path: '/auth/session',
        method: 'OPTIONS',
        headers: {
          origin: WEBVIEW_ORIGIN,
          'access-control-request-method': 'GET',
        },
      });
      expect(result.status).toBe(204);
      expect(result.headers['access-control-allow-private-network']).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  test('pipes request bodies in both directions', async () => {
    const harness = await startHarness((req, res) => {
      let body = '';
      req.setEncoding('utf-8');
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ echoed: body }));
      });
    });
    try {
      const payload = JSON.stringify({ prompt: 'hello 世界', n: 42 });
      const result = await new Promise((resolve, reject) => {
        const request = httpRequest({
          host: '127.0.0.1',
          port: harness.proxyPort,
          path: '/api/pi/sessions/1/messages',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
            origin: WEBVIEW_ORIGIN,
          },
        }, (response) => {
          let body = '';
          response.setEncoding('utf-8');
          response.on('data', (chunk) => { body += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, body }));
        });
        request.on('error', reject);
        request.write(payload);
        request.end();
      });
      const parsed = JSON.parse((result as { body: string }).body) as { echoed: string };
      expect(parsed.echoed).toBe(payload);
    } finally {
      await harness.close();
    }
  });

  test('returns 502 when the upstream refuses and 503 without a target', async () => {
    // Bind then close an upstream port to guarantee a refused connection.
    const dead = createServer();
    const deadPort = await listen(dead);
    await new Promise<void>((resolve) => { dead.close(() => resolve()); });

    const refusing = await startHarness(() => {}, { target: { protocol: 'http:', host: '127.0.0.1', port: deadPort } });
    try {
      const result = await readResponse({ host: '127.0.0.1', port: refusing.proxyPort, path: '/api/pi/health' });
      expect(result.status).toBe(502);
    } finally {
      await refusing.close();
    }

    const targetless = await startHarness(() => {}, { target: null });
    try {
      const result = await readResponse({ host: '127.0.0.1', port: targetless.proxyPort, path: '/api/pi/health' });
      expect(result.status).toBe(503);
    } finally {
      await targetless.close();
    }
  });

  test('tunnels WebSocket upgrades and rewrites the upgrade Origin', async () => {
    let upstreamOrigin: string | undefined;
    const harness = await startHarness((_req, res) => res.end('http'), {
      upgrade: (req, socket) => {
        upstreamOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
        const key = req.headers['sec-websocket-key'] ?? '';
        const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        socket.on('data', (data) => socket.write(data));
        socket.on('error', () => {});
      },
    });
    try {
      const client = createConnection({ host: '127.0.0.1', port: harness.proxyPort });
      client.on('error', () => {});
      await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.once('error', reject);
      });
      client.write(
        'GET /api/pi/terminal HTTP/1.1\r\n'
        + `Host: 127.0.0.1:${harness.proxyPort}\r\n`
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
        + 'Sec-WebSocket-Version: 13\r\n'
        + `Origin: ${WEBVIEW_ORIGIN}\r\n\r\n`,
      );
      const handshake = await readUntil(client, '\r\n\r\n');
      expect(handshake.startsWith('HTTP/1.1 101')).toBe(true);
      expect(upstreamOrigin).toBe(`http://127.0.0.1:${harness.upstreamPort}`);
      client.write('ping-bytes');
      const echo = await readUntil(client, 'ping-bytes');
      expect(echo.endsWith('ping-bytes')).toBe(true);
      client.destroy();
    } finally {
      await harness.close();
    }
  });

  test('stop() closes the listening socket', async () => {
    const harness = await startHarness((_req, res) => res.end('ok'));
    const port = harness.proxyPort;
    expect(port).toBeGreaterThan(0);
    await harness.close();
    // The old proxy port must now refuse connections.
    const refused = await new Promise<boolean>((resolve) => {
      const request = httpRequest({ host: '127.0.0.1', port, path: '/', timeout: 2_000 }, () => resolve(false));
      request.on('error', () => resolve(true));
      request.on('timeout', () => {
        request.destroy();
        resolve(false);
      });
      request.end();
    });
    expect(refused).toBe(true);
  });
});
