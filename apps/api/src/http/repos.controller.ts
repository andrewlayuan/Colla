import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { repoBatchImportSchema, repoRegisterSchema, repoUpdateSchema } from '@colla/shared';
import { CONTAINER, parse, type Container } from '../container.js';
import { AuthGuard } from '../http/auth.guard.js';
import { principalOf, requestMeta, type AuthedRequest } from '../http/http.util.js';

const uuid = z.string().uuid();

@Controller()
@UseGuards(AuthGuard)
export class ReposController {
  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Get('api/spaces/:spaceId/repos')
  list(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    return this.c.repos.list(principalOf(req), parse(uuid, spaceId));
  }

  @Post('api/spaces/:spaceId/repos')
  register(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Body() body: unknown) {
    return this.c.repos.register(
      principalOf(req),
      parse(uuid, spaceId),
      parse(repoRegisterSchema, body),
      requestMeta(req),
    );
  }

  @Post('api/spaces/:spaceId/repos/import')
  batchImport(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Body() body: unknown) {
    return this.c.repos.batchImport(
      principalOf(req),
      parse(uuid, spaceId),
      parse(repoBatchImportSchema, body),
      requestMeta(req),
    );
  }

  /** 当前登录用户在 Gitee 上可访问的仓库（批量导入的候选，标注是否已登记） */
  @Get('api/spaces/:spaceId/gitee/repos')
  giteeCandidates(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Query('page') page?: string,
  ) {
    const p = page ? parse(z.coerce.number().int().min(1).max(200), page) : 1;
    return this.c.repos.listGiteeCandidates(principalOf(req), parse(uuid, spaceId), p);
  }

  /** 给 Agent / MCP 读的仓库地图（Markdown） */
  @Get('api/spaces/:spaceId/repo-map')
  async repoMap(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Res() res: Response,
  ) {
    const markdown = await this.c.repos.repoMap(principalOf(req), parse(uuid, spaceId));
    res.type('text/markdown; charset=utf-8').send(markdown);
  }

  @Patch('api/repos/:repoId')
  update(@Req() req: AuthedRequest, @Param('repoId') repoId: string, @Body() body: unknown) {
    return this.c.repos.update(
      principalOf(req),
      parse(uuid, repoId),
      parse(repoUpdateSchema, body),
      requestMeta(req),
    );
  }

  @Delete('api/repos/:repoId')
  async remove(@Req() req: AuthedRequest, @Param('repoId') repoId: string) {
    await this.c.repos.remove(principalOf(req), parse(uuid, repoId), requestMeta(req));
    return { ok: true };
  }
}
