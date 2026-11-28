import 'reflect-metadata';
import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { createApp } from './bootstrap.js';
import { migrate } from './persistence/migrate.js';
import { startCollab } from './collab/bootstrap.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.persistence === 'postgres' && config.databaseUrl) {
    const applied = await migrate(config.databaseUrl);
    if (applied.length) console.log(`[colla] 已应用迁移：${applied.join(', ')}`);
  }

  const container = createContainer(config);
  const app = await createApp(container);
  await app.listen(config.port, '0.0.0.0');
  const collab = startCollab(app.getHttpServer(), container);
  console.log(`[colla] API 已启动：${config.apiBaseUrl}（persistence=${config.persistence}）`);

  const shutdown = async (signal: string) => {
    console.log(`[colla] 收到 ${signal}，正在关闭`);
    await collab.close();
    await app.close();
    await container.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('[colla] 启动失败', error);
  process.exit(1);
});
