import { Body, Controller, Get, Inject, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { workItemLinkPageSchema, workItemListQuerySchema } from '@colla/shared';
import { CONTAINER, parse, type Container } from '../container.js';
import { AuthGuard } from '../http/auth.guard.js';
import { principalOf, requestMeta, type AuthedRequest } from '../http/http.util.js';

const uuid = z.string().uuid();

@Controller('api/spaces/:spaceId/work-items')
@UseGuards(AuthGuard)
export class WorkItemsController {
  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Get()
  list(@Req() req: AuthedRequest, @Param('spaceId') spaceId: string, @Query() query: unknown) {
    return this.c.workItems.list(
      principalOf(req),
      parse(uuid, spaceId),
      parse(workItemListQuerySchema, query),
    );
  }

  @Get(':itemId')
  get(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Param('itemId') itemId: string,
  ) {
    return this.c.workItems.get(principalOf(req), parse(uuid, spaceId), parse(uuid, itemId));
  }

  @Put(':itemId/link-page')
  linkPage(
    @Req() req: AuthedRequest,
    @Param('spaceId') spaceId: string,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.c.workItems.linkPage(
      principalOf(req),
      parse(uuid, spaceId),
      parse(uuid, itemId),
      parse(workItemLinkPageSchema, body).pageId,
      requestMeta(req),
    );
  }
}
