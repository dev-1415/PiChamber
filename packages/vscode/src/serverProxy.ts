// Loopback HTTP + WebSocket proxy between the webview and the PiChamber
// server.
//
// Why the webview does not talk to the server directly: the server's CORS and
// request-origin gates accept `PACKAGED_CLIENT_ORIGINS` and loopback HTTP
// origins, never `vscode-webview://`. The proxy therefore
//
//   - listens on 127.0.0.1 with an ephemeral port (loopback-only, like the
//     server itself — it adds no new network exposure),
//   - rewrites the upstream `Origin`/`Host` to the loopback target so the
//     server's origin gates pass,
//   - reflects the webview's own origin back in `Access-Control-Allow-Origin`
//     (with credentials) so the browser accepts the responses,
//   - answers CORS preflights locally with the same header allowlist the
//     server uses,
//   - pipes request/response bodies and WebSocket upgrades in both directions,
//     which keeps SSE streaming and the terminal/realtime sockets working.
//
// The proxy holds no credentials and no state: every request carries whatever
// auth the webview attaches (bearer header or `oc_url_token` query).
import {
  connect as tlsConnect,
  type TLSSocket,
} from 'node:tls';
import {
  connect as netConnect,
  type Socket,
} from 'node:net';
import {
  Agent as HttpAgentClass,
  createServer as createHttpServer,
  request as httpRequest,
  type Agent as HttpAgent,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import {
  Agent as HttpsAgentClass,
  request as httpsRequest,
  type Agent as HttpsAgent,
} from 'node:https';
import type { Duplex } from 'node:stream';

export interface ProxyTarget {
  protocol: 'http:' | 'https:';
  host: string;
  port: number;
}

export interface ServerProxyOptions {
  /** Resolved per request/upgrade so restarts and config changes are picked up. */
  getTarget: () => ProxyTarget | null;
  onLog?: (message: string) => void;
}

/** Mirrors ALLOWED_CORS_HEADER_NAMES in packages/web/server/lib/server/cors.js. */
const ALLOWED_CORS_HEADERS = [
  'Accept',
  'Authorization',
  'Cache-Control',
  'Content-Type',
  'X-Requested-With',
  'x-pichamber-directory',
  'x-pichamber-filename',
  'x-pichamber-mime',
].join(',');

/** Mirrors EXPOSED_UI_CORS_HEADERS in the same server module. */
const EXPOSED_CORS_HEADERS = 'x-pichamber-file-revision,x-pichamber-file-exists';

const UPSTREAM_REQUEST_TIMEOUT_MS = 0;

const loopbackOrigin = (port: number): string => `http://127.0.0.1:${port}`;

const clientOriginOf = (req: IncomingMessage): string => {
  const origin = req.headers.origin;
  return typeof origin === 'string' && origin.length > 0 ? origin : '';
};

/**
 * Copy the client's headers for the upstream hop, overriding the ones the
 * server's origin gates judge: `Host` names the target, `Origin` becomes the
 * loopback target origin. `x-forwarded-*` keeps the webview's address trail.
 */
const rewriteUpstreamHeaders = (req: IncomingMessage, target: ProxyTarget): Record<string, string | string[] | number> => {
  const headers: Record<string, string | string[] | number> = { ...req.headers } as Record<string, string | string[] | number>;
  headers.host = `${target.host}:${target.port}`;
  headers.origin = loopbackOrigin(target.port);
  const clientHost = req.headers.host;
  if (typeof clientHost === 'string' && clientHost.length > 0) {
    headers['x-forwarded-host'] = clientHost;
  }
  headers['x-forwarded-for'] = '127.0.0.1';
  // `connection` is preserved on purpose: WebSocket upgrades are only
  // recognized upstream when `Connection: Upgrade` survives the rewrite.
  return headers;
};

const applyCorsForWebview = (res: ServerResponse, clientOrigin: string): void => {
  res.setHeader('Access-Control-Allow-Origin', clientOrigin || '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
};

// Headers the proxy manages itself on the client leg; copying them from the
// upstream response would fight Node's connection framing.
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authenticate',
  'proxy-authentication-info',
  'te',
  'trailer',
]);

const copyUpstreamHeaders = (
  res: ServerResponse,
  upstream: IncomingMessage,
  clientOrigin: string,
): void => {
  const headers: Record<string, string | string[] | number> = {};
  for (const [key, value] of Object.entries(upstream.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'access-control-allow-origin') continue; // replaced below
    if (lower === 'access-control-allow-credentials') continue; // set below
    if (lower === 'vary') continue; // set below
    if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue;
    headers[key] = value as string | string[] | number;
  }
  applyCorsForWebview(res, clientOrigin);
  res.writeHead(upstream.statusCode ?? 502, headers);
};

export class ServerProxy {
  #server: HttpServer;

  // Every client socket the proxy has accepted, including ones later taken
  // over by a WebSocket upgrade. `server.close()` waits for all connections,
  // and upgraded sockets are detached from Node's own tracking, so stop()
  // destroys this registry itself instead of relying on closeAllConnections
  // (which some runtimes do not implement).
  #sockets = new Set<import('node:net').Socket>();

  #target: () => ProxyTarget | null;

  #onLog: (message: string) => void;

  #httpAgent: HttpAgent;

  #httpsAgent: HttpsAgent;

  #origin = '';

  constructor(options: ServerProxyOptions) {
    this.#target = options.getTarget;
    this.#onLog = options.onLog ?? (() => {});
    this.#httpAgent = new HttpAgentClass({ keepAlive: true });
    this.#httpsAgent = new HttpsAgentClass({ keepAlive: true });
    this.#server = createHttpServer({
      // SSE and long-lived streams must not hit the default 300s cap.
      requestTimeout: UPSTREAM_REQUEST_TIMEOUT_MS,
    });
    this.#server.on('request', (req, res) => {
      this.#forwardRequest(req, res).catch((error) => {
        this.#safeEnd(res, 502, `proxy error: ${(error as Error)?.message ?? error}`);
      });
    });
    this.#server.on('upgrade', (req, clientSocket, head) => {
      this.#forwardUpgrade(req, clientSocket, head);
    });
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket);
      socket.on('close', () => {
        this.#sockets.delete(socket);
      });
    });
    this.#server.on('clientError', (error, socket) => {
      this.#onLog(`client error: ${error.message}`);
      socket.destroy();
    });
  }

  /** Start listening on 127.0.0.1 with an ephemeral port; returns the origin. */
  async start(): Promise<string> {
    if (this.#origin) return this.#origin;
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', () => {
        this.#server.off('error', reject);
        resolve();
      });
    });
    const address = this.#server.address();
    if (!address || typeof address === 'string') throw new Error('proxy did not bind a TCP port');
    this.#origin = `http://127.0.0.1:${address.port}`;
    this.#onLog(`proxy listening on ${this.#origin}`);
    return this.#origin;
  }

  get origin(): string {
    return this.#origin;
  }

  get port(): number {
    const address = this.#server.address();
    return address && typeof address === 'object' ? address.port : 0;
  }

  async stop(): Promise<void> {
    const origin = this.#origin;
    this.#origin = '';
    this.#httpAgent.destroy();
    this.#httpsAgent.destroy();
    for (const socket of this.#sockets) {
      socket.destroy();
    }
    this.#sockets.clear();
    await new Promise<void>((resolve) => {
      this.#server.close(() => resolve());
      // Runtimes that implement it drop lingering keep-alive sockets too.
      this.#server.closeAllConnections?.();
    });
    if (origin) this.#onLog(`proxy stopped (${origin})`);
  }

  #upstreamRequest(target: ProxyTarget, req: IncomingMessage): ReturnType<typeof httpRequest> {
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    return send(
      {
        protocol: target.protocol,
        hostname: target.host,
        port: target.port,
        method: req.method,
        path: req.url,
        headers: rewriteUpstreamHeaders(req, target),
        agent: target.protocol === 'https:' ? this.#httpsAgent : this.#httpAgent,
        timeout: UPSTREAM_REQUEST_TIMEOUT_MS,
      },
    );
  }

  async #forwardRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const target = this.#target();
    if (!target) {
      this.#safeEnd(res, 503, 'PiChamber proxy: no server target');
      return;
    }
    const clientOrigin = clientOriginOf(req);

    // Preflight: answer locally with the same allowlist the server applies.
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
      const headers: Record<string, string> = {
        'Access-Control-Allow-Origin': clientOrigin || '*',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': ALLOWED_CORS_HEADERS,
        'Access-Control-Expose-Headers': EXPOSED_CORS_HEADERS,
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      };
      // Chromium's Private Network Access preflight (a webview document
      // fetching loopback) requires this header on the preflight response.
      if (req.headers['access-control-request-private-network'] !== undefined) {
        headers['Access-Control-Allow-Private-Network'] = 'true';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const upstream = this.#upstreamRequest(target, req);
    upstream.on('response', (upstreamRes) => {
      copyUpstreamHeaders(res, upstreamRes, clientOrigin);
      upstreamRes.pipe(res);
    });
    upstream.on('error', (error) => {
      this.#onLog(`upstream request failed: ${error.message}`);
      this.#safeEnd(res, 502, `PiChamber proxy: upstream unreachable (${error.message})`);
    });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });
    req.pipe(upstream);
  }

  #forwardUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    const target = this.#target();
    if (!target) {
      clientSocket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const headers = rewriteUpstreamHeaders(req, target);
    const headerLines = Object.entries(headers)
      .flatMap(([name, value]) =>
        Array.isArray(value)
          ? value.map((entry) => `${name}: ${entry}`)
          : [`${name}: ${value}`])
      .join('\r\n');
    const handshake = `${req.method} ${req.url} HTTP/1.1\r\n${headerLines}\r\n\r\n`;

    const connectDone = target.protocol === 'https:'
      ? (onData: (socket: TLSSocket) => void, onError: (error: Error) => void): void => {
          const socket = tlsConnect(
            { host: target.host, port: target.port, servername: target.host },
            () => onData(socket),
          );
          socket.on('error', onError);
        }
      : (onData: (socket: Socket) => void, onError: (error: Error) => void): void => {
          const socket = netConnect({ host: target.host, port: target.port });
          socket.on('error', onError);
          socket.on('connect', () => onData(socket));
        };

    connectDone(
      (upstreamSocket) => {
        upstreamSocket.write(handshake);
        if (head && head.length > 0) upstreamSocket.write(head);
        const teardown = (): void => {
          if (!upstreamSocket.destroyed) upstreamSocket.end();
          if (!clientSocket.destroyed) clientSocket.end();
        };
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
        clientSocket.on('close', teardown);
        upstreamSocket.on('close', teardown);
        upstreamSocket.on('error', (error) => {
          this.#onLog(`websocket upstream error: ${error.message}`);
          teardown();
        });
      },
      (error) => {
        this.#onLog(`websocket upstream error: ${error.message}`);
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      },
    );
  }

  #safeEnd(res: ServerResponse, status: number, body: string): void {
    if (res.headersSent || res.writableEnded) {
      res.end();
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }
}
