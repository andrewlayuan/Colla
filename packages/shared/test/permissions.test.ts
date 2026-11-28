import { describe, expect, it } from 'vitest';
import type { SpaceRole } from '../src/types.js';
import {
  ALL_SPACE_ACTIONS,
  canPageOn,
  canSpace,
  effectivePageRole,
  maxSpaceRole,
  mustSuggestInsteadOfWrite,
  ROLE_ACTIONS,
} from '../src/permissions.js';

describe('空间角色权限矩阵', () => {
  it('owner 拥有全部动作，且每个动作都在角色表中登记', () => {
    for (const action of ALL_SPACE_ACTIONS) {
      expect(canSpace('owner', action)).toBe(true);
    }
    expect(ROLE_ACTIONS.owner).toHaveLength(ALL_SPACE_ACTIONS.length);
  });

  it('admin 不能删除空间，其余管理动作可以', () => {
    expect(canSpace('admin', 'space.delete')).toBe(false);
    expect(canSpace('admin', 'space.member.manage')).toBe(true);
    expect(canSpace('admin', 'page.write')).toBe(true);
    expect(canSpace('admin', 'audit.read')).toBe(true);
  });

  it('editor 能写页面但不能管成员、不能看审计', () => {
    expect(canSpace('editor', 'page.write')).toBe(true);
    expect(canSpace('editor', 'page.create')).toBe(true);
    expect(canSpace('editor', 'space.member.manage')).toBe(false);
    expect(canSpace('editor', 'audit.read')).toBe(false);
    expect(canSpace('editor', 'repo.create')).toBe(false);
  });

  it('viewer 只读', () => {
    expect(canSpace('viewer', 'page.read')).toBe(true);
    expect(canSpace('viewer', 'page.write')).toBe(false);
    expect(canSpace('viewer', 'repo.read')).toBe(true);
  });

  it('角色权限单调包含：owner ⊇ admin ⊇ editor ⊇ viewer', () => {
    const chain: Array<[SpaceRole, SpaceRole]> = [
      ['owner', 'admin'],
      ['admin', 'editor'],
      ['editor', 'viewer'],
    ];
    for (const [higher, lower] of chain) {
      for (const action of ROLE_ACTIONS[lower]) {
        expect(canSpace(higher, action)).toBe(true);
      }
    }
  });

  it('非成员 / null 角色一律拒绝', () => {
    expect(canSpace(null, 'space.read')).toBe(false);
    expect(canSpace(undefined, 'page.read')).toBe(false);
  });
});

describe('页面有效角色', () => {
  it('空间 owner/admin 与平台管理员对受限页面也是 owner', () => {
    expect(effectivePageRole({ spaceRole: 'admin', visibility: 'restricted' })).toBe('owner');
    expect(
      effectivePageRole({
        spaceRole: null,
        isPlatformAdmin: true,
        visibility: 'restricted',
      }),
    ).toBe('owner');
  });

  it('受限页面默认拒绝空间内的 editor / viewer', () => {
    expect(effectivePageRole({ spaceRole: 'editor', visibility: 'restricted' })).toBeNull();
    expect(effectivePageRole({ spaceRole: 'viewer', visibility: 'restricted' })).toBeNull();
  });

  it('受限页面对被授权者开放，且授权可提权', () => {
    expect(
      effectivePageRole({
        spaceRole: 'viewer',
        visibility: 'restricted',
        pageRole: 'editor',
      }),
    ).toBe('editor');
    expect(
      effectivePageRole({
        spaceRole: 'viewer',
        visibility: 'space',
        pageRole: 'editor',
      }),
    ).toBe('editor');
    expect(
      effectivePageRole({
        spaceRole: 'editor',
        visibility: 'space',
        pageRole: 'viewer',
      }),
    ).toBe('editor');
  });

  it('页面创建者能看自己的受限页面', () => {
    expect(
      effectivePageRole({
        spaceRole: 'viewer',
        visibility: 'restricted',
        isCreator: true,
      }),
    ).toBe('viewer');
  });

  it('非成员拿不到任何页面角色', () => {
    expect(effectivePageRole({ spaceRole: null, visibility: 'space' })).toBeNull();
  });

  it('写/删动作按角色判定', () => {
    expect(canPageOn('viewer', 'page.read')).toBe(true);
    expect(canPageOn('viewer', 'page.write')).toBe(false);
    expect(canPageOn('editor', 'page.write')).toBe(true);
    expect(canPageOn('editor', 'page.delete')).toBe(false);
    expect(canPageOn('owner', 'page.delete')).toBe(true);
    expect(canPageOn(null, 'page.read')).toBe(false);
  });
});

describe('角色合并', () => {
  it('maxSpaceRole 取较高角色，忽略 null', () => {
    expect(maxSpaceRole('viewer', 'editor')).toBe('editor');
    expect(maxSpaceRole(null, 'admin')).toBe('admin');
    expect(maxSpaceRole('owner', null)).toBe('owner');
    expect(maxSpaceRole(null, null)).toBeNull();
  });
});

describe('AI 写入策略', () => {
  it('Bot 与 system 不直接写正文，人类可以', () => {
    expect(mustSuggestInsteadOfWrite('bot')).toBe(true);
    expect(mustSuggestInsteadOfWrite('system')).toBe(true);
    expect(mustSuggestInsteadOfWrite('human')).toBe(false);
  });
});
