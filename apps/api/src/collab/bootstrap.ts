import type { Server } from 'node:http';
import type { Container } from '../container.js';
import { attachCollab } from './attach.js';

/** 创建协同服务并挂到 HTTP 服务上；返回的 close 负责落盘与断开 */
export function startCollab(httpServer: Server, container: Container): { close(): Promise<void> } {
  const hocuspocus = container.collab.createServer();
  return attachCollab(httpServer, hocuspocus, container.config);
}
