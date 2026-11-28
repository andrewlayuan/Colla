import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError, pageCreateSchema, pageUpdateSchema, suggestionCreateSchema } from '@colla/shared';
import { CONTAINER, parse, type Container } from '../container.js';
import { AuthGuard } from '../http/auth.guard.js';
import { principalOf, RateLimiter, requestMeta, type AuthedRequest } from '../http/http.util.js';

const uuid = z.string().uuid();
const collabLimiter = new RateLimiter();
const grantSchema = z.object({ role: z.enum(['editor', 'viewer']) });

@Controller()
@UseGuards(AuthGuard)
export class PagesController {
  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Get('api/spaces/:spaceId/pages')
  list(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    return this.c.pages.list(principalOf(req), parse(uuid, spaceId));
  }

  @Post('api/spaces/:spaceId/pages')
  create(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Body() body: unknown) {
    return this.c.pages.create(
      principalOf(req),
      parse(uuid, spaceId),
      parse(pageCreateSchema, body),
      requestMeta(req),
    );
  }

  @Get('api/pages/:pageId')
  get(@Req() req: AuthedRequest, @Param('pageId') pageId: string) {
    return this.c.pages.get(principalOf(req), parse(uuid, pageId));
  }

  /** 协同编辑令牌：短期、绑定该页；真正的读写权限在 WebSocket 连接时再校验 */
  @Post('api/pages/:pageId/collab-token')
  collabToken(@Req() req: AuthedRequest, @Param('pageId') pageId: string) {
    const principal = principalOf(req);
    if (!collabLimiter.hit(`collab:${principal.id}`, 60, 60_000)) throw AppError.rateLimited();
    return this.c.collab.issueToken(principal, parse(uuid, pageId));
  }

  @Get('api/pages/:pageId/text')
  text(@Req() req: AuthedRequest, @Param('pageId') pageId: string) {
    return this.c.pages.plainText(principalOf(req), parse(uuid, pageId));
  }

  /** 人类直接落库；Bot 调用会返回 202 + suggestion（需人工确认） */
  @Patch('api/pages/:pageId')
  async update(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.c.pages.update(
      principalOf(req),
      parse(uuid, pageId),
      parse(pageUpdateSchema, body),
      requestMeta(req),
    );
    if (result.kind === 'suggestion') {
      res.status(202);
      return { status: 'pending_confirmation', suggestion: result.suggestion };
    }
    return result.page;
  }

  @Delete('api/pages/:pageId')
  async remove(@Req() req: AuthedRequest, @Param('pageId') pageId: string) {
    await this.c.pages.remove(principalOf(req), parse(uuid, pageId), requestMeta(req));
    return { ok: true };
  }

  @Get('api/pages/:pageId/versions')
  versions(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? parse(z.coerce.number().int().min(1).max(200), limit) : 50;
    return this.c.pages.versions(principalOf(req), parse(uuid, pageId), parsedLimit);
  }

  @Get('api/pages/:pageId/versions/:version')
  version(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Param('version') version: string,
  ) {
    const v = parse(z.coerce.number().int().positive(), version);
    return this.c.pages.version(principalOf(req), parse(uuid, pageId), v);
  }

  @Get('api/pages/:pageId/suggestions')
  suggestions(@Req() req: AuthedRequest, @Param('pageId') pageId: string) {
    return this.c.pages.suggestions(principalOf(req), parse(uuid, pageId));
  }

  @Post('api/pages/:pageId/suggestions')
  createSuggestion(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Body() body: unknown,
  ) {
    return this.c.pages.createSuggestion(
      principalOf(req),
      parse(uuid, pageId),
      parse(suggestionCreateSchema, body),
      requestMeta(req),
    );
  }

  @Post('api/pages/:pageId/suggestions/:suggestionId/accept')
  accept(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Param('suggestionId') suggestionId: string,
  ) {
    return this.c.pages.decideSuggestion(
      principalOf(req),
      parse(uuid, pageId),
      parse(uuid, suggestionId),
      'accept',
      requestMeta(req),
    );
  }

  @Post('api/pages/:pageId/suggestions/:suggestionId/reject')
  reject(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Param('suggestionId') suggestionId: string,
  ) {
    return this.c.pages.decideSuggestion(
      principalOf(req),
      parse(uuid, pageId),
      parse(uuid, suggestionId),
      'reject',
      requestMeta(req),
    );
  }

  @Put('api/pages/:pageId/grants/:principalId')
  setGrant(
    @Req() req: AuthedRequest,
    @Param('pageId') pageId: string,
    @Param('principalId') principalId: string,
    @Body() body: unknown,
  ) {
    const input = parse(grantSchema, body);
    return this.c.pages.setGrant(
      principalOf(req),
      parse(uuid, pageId),
      parse(uuid, principalId),
      input.role,
      requestMeta(req),
    );
  }
}
