'use strict';

const fs = require('node:fs');

/**
 * Configuration comes from environment variables. The database variables are
 * the same ones db/dbtool.py uses (docs/integration-notes.md section 1):
 *   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD,
 *   DB_SSL = disable | require | verify,  DB_SSL_CA = CA bundle path for verify
 *
 * On EC2, leave DB_PASSWORD unset and set DB_PASSWORD_SSM_PARAM (e.g.
 * /frn/db/app-password). The API reads that SecureString from SSM Parameter
 * Store at startup, so the password is never written to disk or Git.
 */
async function loadDbPasswordFromSsm(name, region) {
  const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
  const client = new SSMClient({ region });
  const out = await client.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
  return out.Parameter.Value;
}

function sslOptions(env) {
  const mode = (env.DB_SSL ?? 'disable').toLowerCase();
  if (mode === 'disable') return false;
  // Encrypted, certificate not checked (same meaning as in dbtool.py).
  if (mode === 'require') return { rejectUnauthorized: false };
  if (mode === 'verify') {
    if (!env.DB_SSL_CA) throw new Error('DB_SSL=verify needs DB_SSL_CA (path to the RDS CA bundle)');
    return { rejectUnauthorized: true, ca: fs.readFileSync(env.DB_SSL_CA, 'utf8') };
  }
  throw new Error(`DB_SSL must be disable, require or verify (got "${mode}")`);
}

function buildConfig(env = process.env) {
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    nodeEnv: env.NODE_ENV ?? 'development',
    // Comma-separated browser origins allowed to call the API (the S3 site, the Vite dev server).
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173')
      .split(',').map((s) => s.trim()).filter(Boolean),
    db: {
      host: env.DB_HOST ?? 'localhost',
      port: Number(env.DB_PORT ?? 5432),
      database: env.DB_NAME ?? 'foodrescue',
      user: env.DB_USER ?? 'foodrescue',
      password: env.DB_PASSWORD,
      ssl: sslOptions(env),
      max: Number(env.DB_POOL_MAX ?? 10),
      application_name: 'frn-api',
    },
    // Base URL of the photo bucket. imageUrl = IMAGE_BASE_URL + listings.image_key.
    imageBaseUrl: env.IMAGE_BASE_URL ? env.IMAGE_BASE_URL.replace(/\/*$/, '/') : null,
    snsTopicArn: env.SNS_TOPIC_ARN || null,
    awsRegion: env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? 'us-east-1',
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

async function loadConfig() {
  const param = process.env.DB_PASSWORD_SSM_PARAM;
  let passwordSource = process.env.DB_PASSWORD ? 'env' : 'none';
  if (param && !process.env.DB_PASSWORD) {
    const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    process.env.DB_PASSWORD = await loadDbPasswordFromSsm(param, region);
    passwordSource = 'ssm';
  }
  return { config: buildConfig(), passwordSource };
}

module.exports = { buildConfig, loadConfig };
