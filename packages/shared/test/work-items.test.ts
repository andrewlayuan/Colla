import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../src/errors.js';
import { SYSTEM_WEBHOOK_PRINCIPAL_ID } from '../src/types.js';
import { workItemLinkPageSchema, workItemListQuerySchema } from '../src/dto.js';

describe('workItemListQuerySchema', () => {
  it('列表查询默认 limit=30', () => {
    expect(workItemListQuerySchema.parse({}).limit).toBe(30);
  });

  it('limit=101 被拒绝', () => {
    expect(workItemListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('kind=commit 被拒绝', () => {
    expect(workItemListQuerySchema.safeParse({ kind: 'commit' }).success).toBe(false);
  });
});

describe('workItemLinkPageSchema', () => {
  it('接受 uuid 与 null，拒绝 "x"', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(workItemLinkPageSchema.safeParse({ pageId: id }).success).toBe(true);
    expect(workItemLinkPageSchema.safeParse({ pageId: null }).success).toBe(true);
    expect(workItemLinkPageSchema.safeParse({ pageId: 'x' }).success).toBe(false);
  });
});

describe('AppError.unavailable', () => {
  it('unavailable 错误码映射 503', () => {
    expect(AppError.unavailable().status).toBe(503);
    expect(AppError.unavailable().code).toBe('unavailable');
  });
});

describe('SYSTEM_WEBHOOK_PRINCIPAL_ID', () => {
  it('系统 Principal id 是合法 uuid', () => {
    expect(z.string().uuid().safeParse(SYSTEM_WEBHOOK_PRINCIPAL_ID).success).toBe(true);
  });
});
