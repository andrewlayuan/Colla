import { z } from 'zod';
import { PAGE_VISIBILITIES, SPACE_TEMPLATES, WORK_ITEM_KINDS } from './types.js';

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);

export const spaceKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/, '只能是小写字母、数字与连字符');

export const spaceCreateSchema = z.object({
  key: spaceKeySchema,
  name: trimmed(1, 80),
  description: trimmed(0, 500).optional(),
  template: z.enum(SPACE_TEMPLATES).default('blank'),
});

export const spaceUpdateSchema = z
  .object({
    name: trimmed(1, 80).optional(),
    description: trimmed(0, 500).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, '至少提供一个待更新字段');

export const memberUpdateSchema = z.object({
  role: z.enum(['admin', 'editor', 'viewer']),
});

export const pageCreateSchema = z.object({
  title: trimmed(1, 200),
  contentHtml: z.string().max(200_000).default(''),
  parentId: z.string().uuid().nullish(),
  visibility: z.enum(PAGE_VISIBILITIES).default('space'),
  sortOrder: z.number().int().min(0).max(100_000).default(0),
});

export const pageUpdateSchema = z
  .object({
    title: trimmed(1, 200).optional(),
    contentHtml: z.string().max(200_000).optional(),
    parentId: z.string().uuid().nullable().optional(),
    visibility: z.enum(PAGE_VISIBILITIES).optional(),
    changeNote: trimmed(0, 200).optional(),
    /** 乐观锁：不匹配则拒绝，避免覆盖别人的修改 */
    expectedVersion: z.number().int().positive().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, '至少提供一个待更新字段');

export const suggestionCreateSchema = z.object({
  title: trimmed(1, 200).optional(),
  contentHtml: z.string().max(200_000),
  baseVersion: z.number().int().positive(),
  note: trimmed(0, 500).optional(),
});

export const repoRegisterSchema = z.object({
  giteeFullName: trimmed(3, 120).regex(/^[\w.-]+\/[\w.-]+$/, '格式应为 owner/repo'),
  name: trimmed(1, 100).optional(),
  description: trimmed(0, 500).optional(),
  responsibility: trimmed(3, 500),
  ownerPrincipalId: z.string().uuid().optional(),
  localRun: trimmed(0, 2000).optional(),
  conventions: trimmed(0, 2000).optional(),
  forbidden: trimmed(0, 2000).optional(),
  defaultBranch: trimmed(1, 100).default('main'),
});

export const repoBatchImportSchema = z.object({
  repos: z
    .array(
      z.object({
        giteeFullName: trimmed(3, 120).regex(/^[\w.-]+\/[\w.-]+$/, '格式应为 owner/repo'),
        name: trimmed(1, 100).optional(),
        description: trimmed(0, 500).optional(),
        responsibility: trimmed(0, 500).optional(),
        defaultBranch: trimmed(1, 100)
          .regex(/^[\w./-]+$/, '分支名含非法字符')
          .optional(),
      }),
    )
    .min(1)
    .max(50),
});

export const repoUpdateSchema = z
  .object({
    responsibility: trimmed(3, 500).optional(),
    ownerPrincipalId: z.string().uuid().nullish(),
    description: trimmed(0, 500).nullable().optional(),
    localRun: trimmed(0, 2000).nullable().optional(),
    conventions: trimmed(0, 2000).nullable().optional(),
    forbidden: trimmed(0, 2000).nullable().optional(),
    defaultBranch: trimmed(1, 100).optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, '至少提供一个待更新字段');

export const botCreateSchema = z.object({
  name: trimmed(2, 60),
  /** Bot 默认只读；editor 需显式授予，且正文写入仍走建议流程 */
  role: z.enum(['viewer', 'editor']).default('viewer'),
});

export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().datetime().optional(),
});

export const searchQuerySchema = z.object({
  q: trimmed(1, 100),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const workItemListQuerySchema = z.object({
  kind: z.enum(WORK_ITEM_KINDS).optional(),
  state: trimmed(1, 30).optional(),
  repoId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().datetime().optional(),
});

export const workItemLinkPageSchema = z.object({
  pageId: z.string().uuid().nullable(),
});

export type SpaceCreateInput = z.infer<typeof spaceCreateSchema>;
export type SpaceUpdateInput = z.infer<typeof spaceUpdateSchema>;
export type PageCreateInput = z.infer<typeof pageCreateSchema>;
export type PageUpdateInput = z.infer<typeof pageUpdateSchema>;
export type SuggestionCreateInput = z.infer<typeof suggestionCreateSchema>;
export type RepoRegisterInput = z.infer<typeof repoRegisterSchema>;
export type RepoBatchImportInput = z.infer<typeof repoBatchImportSchema>;
export type RepoUpdateInput = z.infer<typeof repoUpdateSchema>;
export type BotCreateInput = z.infer<typeof botCreateSchema>;
export type MemberUpdateInput = z.infer<typeof memberUpdateSchema>;
export type WorkItemListInput = z.infer<typeof workItemListQuerySchema>;
export type WorkItemLinkPageInput = z.infer<typeof workItemLinkPageSchema>;
