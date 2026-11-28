/**
 * 服务端外联（链接预览 / AI 抓取 / 沙箱）的 SSRF 防护。
 * 策略：默认拒绝。只允许 http/https，且目标 IP 不得落在任何私网/保留段。
 * 团队显式列出的 9.*、10.*、11.*、21.*、30.* 一律拦截。
 */

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['9.0.0.0', 8],
  ['10.0.0.0', 8],
  ['11.0.0.0', 8],
  ['21.0.0.0', 8],
  ['30.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['255.255.255.255', 32],
];

const BLOCKED_HOST_SUFFIXES = [
  '.local',
  '.internal',
  '.localhost',
  '.home.arpa',
  '.lan',
  '.intranet',
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // 只接受纯十进制，拒绝 0x7f / 0177 这类解析歧义写法
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value >>> 0;
}

function inCidr4(ipInt: number, base: string, prefix: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isBlockedIpv4(ip: string): boolean {
  const int = ipv4ToInt(ip);
  if (int === null) return false;
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inCidr4(int, base, prefix));
}

/** 展开 IPv6 为 8 个 16 位分组；失败返回 null */
function expandIpv6(input: string): number[] | null {
  let ip = input;
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);

  // 末尾内嵌 IPv4（::ffff:192.168.0.1）
  let tail: number[] = [];
  const lastColon = ip.lastIndexOf(':');
  const maybeV4 = ip.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    const v4 = ipv4ToInt(maybeV4);
    if (v4 === null) return null;
    tail = [Math.floor(v4 / 65536), v4 % 65536];
    ip = ip.slice(0, lastColon + 1) + '0:0';
  }

  const doubleColon = ip.indexOf('::');
  let head: string[];
  let rest: string[];
  if (doubleColon >= 0) {
    if (ip.indexOf('::', doubleColon + 1) >= 0) return null;
    head = ip.slice(0, doubleColon).split(':').filter(Boolean);
    rest = ip
      .slice(doubleColon + 2)
      .split(':')
      .filter(Boolean);
  } else {
    head = ip.split(':');
    rest = [];
  }

  const total = head.length + rest.length;
  if (total > 8) return null;
  const fill = doubleColon >= 0 ? 8 - total : 0;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...rest];
  if (groups.length !== 8) return null;

  const parsed = groups.map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (parsed.some((n) => Number.isNaN(n))) return null;
  if (tail.length === 2) {
    parsed[6] = tail[0] as number;
    parsed[7] = tail[1] as number;
  }
  return parsed;
}

function isBlockedIpv6(input: string): boolean {
  const groups = expandIpv6(input);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  const allZero = groups.every((g) => g === 0);
  if (allZero) return true; // ::
  // ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) return true;
  // IPv4-mapped / IPv4-compatible（::ffff:a.b.c.d）一律拒绝，避免绕过 v4 黑名单
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return true;
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 文档段
  // 6to4 / Teredo 可能封装内网地址
  if (g0 === 0x2002) return true;
  if (g0 === 0x2001 && g1 === 0x0000) return true;
  return false;
}

export function looksLikeIp(host: string): boolean {
  const h = host.trim();
  if (h.startsWith('[') && h.endsWith(']')) return true;
  return h.includes(':') || /^[0-9.]+$/.test(h);
}

/**
 * 失败关闭：无法解析为 IP 的输入一律视为被拦截，
 * 避免 0177.0.0.1 / 0x7f.0.0.1 这类歧义写法绕过。
 */
export function isBlockedIp(ip: string): boolean {
  if (!ip) return true;
  const normalized = ip.trim();
  if (normalized.includes(':') || normalized.startsWith('[')) {
    return expandIpv6(normalized) === null ? true : isBlockedIpv6(normalized);
  }
  return ipv4ToInt(normalized) === null ? true : isBlockedIpv4(normalized);
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // 没有点的主机名（如 metadata）只可能是内网解析
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

export class BlockedUrlError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'BlockedUrlError';
  }
}

export interface UrlGuardOptions {
  /** 团队允许内网直连时显式开启（默认关闭） */
  allowPrivateNetwork?: boolean;
  allowedHosts?: readonly string[];
}

/**
 * 语法层校验。真正发请求前必须再对 DNS 解析出的每个 IP 调 isBlockedIp，
 * 防 DNS rebinding（见 apps/api 的 safeFetch）。
 */
export function assertPublicHttpUrl(rawUrl: string, options: UrlGuardOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedUrlError('URL 无法解析', 'invalid-url');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedUrlError(`不允许的协议：${url.protocol}`, 'protocol');
  }
  if (url.username || url.password) {
    throw new BlockedUrlError('URL 不允许携带凭据', 'credentials');
  }
  if (options.allowPrivateNetwork) return url;

  const host = url.hostname;
  if (options.allowedHosts?.some((h) => h.toLowerCase() === host.toLowerCase())) return url;

  if (isBlockedHostname(host)) {
    throw new BlockedUrlError(`拒绝访问内网主机：${host}`, 'private-host');
  }
  if (looksLikeIp(host) && isBlockedIp(host)) {
    throw new BlockedUrlError(`拒绝访问内网地址：${host}`, 'private-ip');
  }
  return url;
}
