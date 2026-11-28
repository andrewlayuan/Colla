import { describe, expect, it } from 'vitest';
import { assertPublicHttpUrl, isBlockedHostname, isBlockedIp } from '../src/net-guard.js';

describe('内网地址判定', () => {
  it.each([
    '127.0.0.1',
    '127.8.9.10',
    '10.1.2.3',
    '9.9.9.9',
    '11.0.0.1',
    '21.1.1.1',
    '30.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
  ])('%s 应被拦截', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(['1.1.1.1', '8.8.8.8', '114.114.114.114', '120.53.1.1'])('%s 是公网地址', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });

  it.each([
    '::1',
    '::',
    'fd00::1',
    'fc00::abcd',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '2002:7f00:0001::1',
  ])('IPv6 %s 应被拦截', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it('公网 IPv6 放行', () => {
    expect(isBlockedIp('2400:3200::1')).toBe(false);
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('无法解析的 IPv4 视为可疑，不当作公网', () => {
    expect(isBlockedIp('0177.0.0.1')).toBe(true);
    expect(isBlockedIp('0x7f.0.0.1')).toBe(true);
    expect(isBlockedIp('')).toBe(true);
  });
});

describe('主机名判定', () => {
  it.each(['localhost', 'app.localhost', 'redis.local', 'db.internal', 'metadata', 'svc.lan'])(
    '%s 是内网主机',
    (host) => {
      expect(isBlockedHostname(host)).toBe(true);
    },
  );

  it('公网域名放行', () => {
    expect(isBlockedHostname('gitee.com')).toBe(false);
    expect(isBlockedHostname('api.gitee.com.')).toBe(false);
  });
});

describe('assertPublicHttpUrl', () => {
  it('放行公网 https', () => {
    expect(assertPublicHttpUrl('https://gitee.com/andrewlayuan/Colla').hostname).toBe('gitee.com');
  });

  it.each([
    'http://127.0.0.1:8080/admin',
    'http://localhost/',
    'http://10.0.0.5/',
    'http://9.0.0.1/',
    'http://30.1.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://[fd00::1]/',
  ])('拒绝内网目标 %s', (url) => {
    expect(() => assertPublicHttpUrl(url)).toThrow(/内网/);
  });

  it('拒绝非 http(s) 协议与带凭据的 URL', () => {
    expect(() => assertPublicHttpUrl('file:///etc/passwd')).toThrow(/协议/);
    expect(() => assertPublicHttpUrl('javascript:alert(1)')).toThrow(/协议/);
    expect(() => assertPublicHttpUrl('https://user:pass@gitee.com/')).toThrow(/凭据/);
  });

  it('显式开启后才允许内网', () => {
    expect(
      assertPublicHttpUrl('http://127.0.0.1:9000/', {
        allowPrivateNetwork: true,
      }).port,
    ).toBe('9000');
  });

  it('允许名单可放行指定内网主机', () => {
    expect(() =>
      assertPublicHttpUrl('http://minio.local:9000/', {
        allowedHosts: ['minio.local'],
      }),
    ).not.toThrow();
  });
});
