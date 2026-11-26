import { Catalog } from './catalog.js';
import { loadConfig } from './config.js';
import { Logger } from './log.js';
import { createApp, listen } from './server.js';

const logger = new Logger();

async function main(): Promise<void> {
  const config = loadConfig();
  const catalog = Catalog.fromFile(config.toolsPath);
  const { app, close } = createApp({ config, catalog, logger });
  const http = await listen(app, config.port);
  if (catalog.skipped.length) logger.warn('tools_skipped', { tools: catalog.skipped });
  if (catalog.warnings.length) logger.warn('catalog_warnings', { warnings: catalog.warnings });
  logger.info('started', { port: config.port, api: config.apiBase, tools: catalog.tools.length, catalog: catalog.version, enabled: config.enabled });

  const stop = async () => {
    logger.info('stopping');
    await close();
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((error: unknown) => {
  logger.error('start_failed', { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
