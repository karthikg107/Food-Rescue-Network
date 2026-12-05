'use strict';

const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { authenticate } = require('./auth');
const { notFoundHandler, makeErrorHandler } = require('./errors');
const { listingsRouter } = require('./routes/listings');
const {
  healthRouter, locationsRouter, reservationsRouter, meRouter, providerRouter, adminRouter,
} = require('./routes/misc');

function requestLogger(logger) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.set('X-Request-Id', req.id);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      // Log the path only: no query string, body, or headers (tokens live in headers).
      const fields = {
        requestId: req.id,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - start) / 1000000n),
        userId: req.user?.id ?? null,
      };
      if (res.statusCode >= 500) logger.error('request', fields);
      else if (res.statusCode >= 400) logger.warn('request', fields);
      else logger.info('request', fields);
    });
    next();
  };
}

function createApp({ pool, config, logger, notifier }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');

  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(cors({
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Location'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '32kb' }));

  const deps = { pool, config, logger, notifier };
  app.use('/health', healthRouter(deps));
  app.use(authenticate(pool));
  app.use('/locations', locationsRouter(deps));
  app.use('/listings', listingsRouter(deps));
  app.use('/reservations', reservationsRouter(deps));
  app.use('/me', meRouter(deps));
  app.use('/provider', providerRouter(deps));
  app.use('/admin', adminRouter(deps));

  app.use(notFoundHandler);
  app.use(makeErrorHandler(logger));
  return app;
}

module.exports = { createApp };
