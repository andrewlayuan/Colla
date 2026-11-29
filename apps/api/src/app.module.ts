import { Module, type DynamicModule } from '@nestjs/common';
import { CONTAINER, type Container } from './container.js';
import { HealthController } from './http/health.controller.js';
import { AuthController } from './http/auth.controller.js';
import { SpacesController } from './http/spaces.controller.js';
import { PagesController } from './http/pages.controller.js';
import { ReposController } from './http/repos.controller.js';
import { WebhooksController } from './http/webhooks.controller.js';
import { WorkItemsController } from './http/work-items.controller.js';

@Module({})
export class AppModule {
  static register(container: Container): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        SpacesController,
        PagesController,
        ReposController,
        WebhooksController,
        WorkItemsController,
      ],
      providers: [{ provide: CONTAINER, useValue: container }],
    };
  }
}
