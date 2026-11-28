import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import type { AppConfig } from '../config.js';
import type { CollabContext } from './collab.service.js';

export const COLLAB_PATH = '/collab';
const MAX_MESSAGE_BYTES = 1024 * 1024;

function rawToUint8Array(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function reject(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(new URL(req.url ?? '/', 'http://localhost'), { headers });
}

/**
 * 把 Hocuspocus 挂到已有的 HTTP 服务上（同端口，路径 /collab）。
 * 升级阶段先校验 Origin，再交给 ws；认证由 Hocuspocus 的 onAuthenticate 完成。
 */
export function attachCollab(
  httpServer: Server,
  hocuspocus: Hocuspocus<CollabContext>,
  config: Pick<AppConfig, 'webBaseUrl' | 'apiBaseUrl'>,
): { close(): Promise<void> } {
  const allowedOrigins = new Set([config.webBaseUrl, config.apiBaseUrl]);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== COLLAB_PATH) {
      reject(socket, '404 Not Found');
      return;
    }
    // 浏览器会带 Origin；非浏览器客户端（测试/脚本）没有，靠令牌认证
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      reject(socket, '403 Forbidden');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const connection = hocuspocus.handleConnection(ws as never, toWebRequest(req));
      ws.on('message', (data) => connection.handleMessage(rawToUint8Array(data)));
      ws.on('pong', () => connection.touch());
      ws.on('close', (code, reason) => connection.handleClose({ code, reason: reason.toString() }));
      ws.on('error', () => ws.terminate());
    });
  };

  httpServer.on('upgrade', onUpgrade);

  return {
    async close() {
      httpServer.off('upgrade', onUpgrade);
      // 先把挂起的落盘全部执行完，再断开连接
      hocuspocus.flushPendingStores();
      hocuspocus.closeConnections();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
