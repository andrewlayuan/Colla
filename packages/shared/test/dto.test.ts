import { describe, expect, it } from 'vitest';
import {
  pageCreateSchema,
  pageUpdateSchema,
  repoBatchImportSchema,
  spaceCreateSchema,
} from '../src/dto.js';

describe('spaceCreateSchema', () => {
  it('默认模板为 blank，并 trim 名称', () => {
    const parsed = spaceCreateSchema.parse({
      key: 'eng',
      name: '  研发空间  ',
    });
    expect(parsed.template).toBe('blank');
    expect(parsed.name).toBe('研发空间');
  });

  it('拒绝非法 key', () => {
    expect(spaceCreateSchema.safeParse({ key: 'Eng Space', name: 'x' }).success).toBe(false);
    expect(spaceCreateSchema.safeParse({ key: '-a', name: 'x' }).success).toBe(false);
    expect(spaceCreateSchema.safeParse({ key: 'a', name: 'x' }).success).toBe(false);
  });
});

describe('pageCreateSchema', () => {
  it('默认可见性与排序', () => {
    const parsed = pageCreateSchema.parse({ title: '首页' });
    expect(parsed.visibility).toBe('space');
    expect(parsed.sortOrder).toBe(0);
    expect(parsed.contentHtml).toBe('');
  });

  it('拒绝空标题与超长正文', () => {
    expect(pageCreateSchema.safeParse({ title: '   ' }).success).toBe(false);
    expect(
      pageCreateSchema.safeParse({
        title: 'a',
        contentHtml: 'x'.repeat(200_001),
      }).success,
    ).toBe(false);
  });

  it('parentId 接受 null 与缺省', () => {
    expect(pageCreateSchema.parse({ title: 'a', parentId: null }).parentId).toBeNull();
    expect(pageCreateSchema.parse({ title: 'a' }).parentId).toBeUndefined();
  });
});

describe('pageUpdateSchema', () => {
  it('必须至少改一个字段', () => {
    expect(pageUpdateSchema.safeParse({}).success).toBe(false);
    expect(pageUpdateSchema.safeParse({ title: '新标题' }).success).toBe(true);
  });

  it('expectedVersion 必须是正整数', () => {
    expect(pageUpdateSchema.safeParse({ title: 'a', expectedVersion: 0 }).success).toBe(false);
    expect(pageUpdateSchema.safeParse({ title: 'a', expectedVersion: 3 }).success).toBe(true);
  });
});

describe('repoBatchImportSchema', () => {
  it('限制批量上限 50，并校验 owner/repo 格式', () => {
    const many = Array.from({ length: 51 }, (_, i) => ({
      giteeFullName: `team/repo-${i}`,
    }));
    expect(repoBatchImportSchema.safeParse({ repos: many }).success).toBe(false);
    expect(
      repoBatchImportSchema.safeParse({
        repos: [{ giteeFullName: 'no-slash' }],
      }).success,
    ).toBe(false);
    expect(
      repoBatchImportSchema.safeParse({
        repos: [{ giteeFullName: 'team/api' }],
      }).success,
    ).toBe(true);
  });
});
