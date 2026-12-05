'use strict';

const { loadConfig } = require('./config');
const { createLogger } = require('./logger');
const { createPool } = require('./db');
const { createNotifier } = require('./notifier');
const { createApp } = require('./app');

async function main() {
  const bootLogger = createLogger(process.env.LOG_LEVEL ?? 'info');
  const { config, passwordSource } = await loadConfig();
  const logger = createLogger(config.logLevel);

  const pool = createPool(config.db);
  pool.on('error', (err) => logger.error('db_pool_error', { error: err.message }));
  const notifier = createNotifier({ topicArn: config.snsTopicArn, region: config.awsRegion, logger });
  const app = createApp({ pool, config, logger, notifier });

  const server = app.listen(config.port, config.host, () => {
    logger.info('server_started', {
      port: config.port, env: config.nodeEnv, dbHost: config.db.host, dbPasswordSource: passwordSource,
      sns: Boolean(config.snsTopicArn), images: Boolean(config.imageBaseUrl),
    });
  });

  const shutdown = (signal) => {
    logger.info('server_stopping', { signal });
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('unhandledRejection', (err) => bootLogger.error('unhandled_rejection', { error: String(err) }));
}

main().catch((err) => {
  process.stderr.write(`${JSON.stringify({ level: 'error', msg: 'startup_failed', error: err.message })}\n`);
  process.exit(1);
});
