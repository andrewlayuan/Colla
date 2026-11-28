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
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  auditQuerySchema,
  botCreateSchema,
  memberUpdateSchema,
  searchQuerySchema,
  spaceCreateSchema,
  spaceUpdateSchema,
} from '@colla/shared';
import { CONTAINER, parse, type Container } from '../container.js';
import { AuthGuard } from '../http/auth.guard.js';
import { principalOf, requestMeta, type AuthedRequest } from '../http/http.util.js';

const uuid = z.string().uuid();

@Controller('api/spaces')
@UseGuards(AuthGuard)
export class SpacesController {
  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.c.spaces.list(principalOf(req));
  }

  @Post()
  create(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.c.spaces.create(principalOf(req), parse(spaceCreateSchema, body), requestMeta(req));
  }

  @Get(':spaceId')
  async get(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    return this.c.spaces.get(principalOf(req), parse(uuid, spaceId));
  }

  @Patch(':spaceId')
  update(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Body() body: unknown) {
    return this.c.spaces.update(
      principalOf(req),
      parse(uuid, spaceId),
      parse(spaceUpdateSchema, body),
      requestMeta(req),
    );
  }

  @Delete(':spaceId')
  async remove(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    await this.c.spaces.remove(principalOf(req), parse(uuid, spaceId), requestMeta(req));
    return { ok: true };
  }

  @Get(':spaceId/members')
  members(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    return this.c.spaces.members(principalOf(req), parse(uuid, spaceId));
  }

  @Put(':spaceId/members/:principalId')
  setMember(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Param('principalId') principalId: string,
    @Body() body: unknown,
  ) {
    const input = parse(memberUpdateSchema, body);
    return this.c.spaces.setMember(
      principalOf(req),
      parse(uuid, spaceId),
      parse(uuid, principalId),
      input.role,
      requestMeta(req),
    );
  }

  @Delete(':spaceId/members/:principalId')
  async removeMember(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Param('principalId') principalId: string,
  ) {
    await this.c.spaces.removeMember(
      principalOf(req),
      parse(uuid, spaceId),
      parse(uuid, principalId),
      requestMeta(req),
    );
    return { ok: true };
  }

  @Get(':spaceId/bots')
  bots(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string) {
    return this.c.bots.list(principalOf(req), parse(uuid, spaceId));
  }

  @Post(':spaceId/bots')
  createBot(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Body() body: unknown) {
    return this.c.bots.create(
      principalOf(req),
      parse(uuid, spaceId),
      parse(botCreateSchema, body),
      requestMeta(req),
    );
  }

  @Post(':spaceId/bots/:botId/revoke')
  async revokeBot(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Param('botId') botId: string,
  ) {
    await this.c.bots.revoke(
      principalOf(req),
      parse(uuid, spaceId),
      parse(uuid, botId),
      requestMeta(req),
    );
    return { ok: true };
  }

  @Get(':spaceId/audit')
  async audit(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Query() query: unknown,
  ) {
    const id = parse(uuid, spaceId);
    await this.c.access.requireSpace(principalOf(req), id, 'audit.read');
    return this.c.audit.list(id, parse(auditQuerySchema, query));
  }

  @Get(':spaceId/search')
  search(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Query() query: unknown) {
    const input = parse(searchQuerySchema, query);
    return this.c.pages.search(principalOf(req), parse(uuid, spaceId), input.q, input.limit);
  }
}
