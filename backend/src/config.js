'use strict';

const fs = require('node:fs');

/**
 * Configuration comes from environment variables. On EC2, set SSM_PARAMETER_PREFIX
 * (e.g. /food-rescue/prod/api/) and the service loads its secrets from AWS Systems
 * Manager Parameter Store at startup, so they are never written to disk or Git.
 * Parameter names under the prefix map to env var names, e.g.
 *   /food-rescue/prod/api/DATABASE_URL  ->  DATABASE_URL
 * Values already in the environment win over Parameter Store.
 */
async function loadFromParameterStore(prefix, region) {
  const { SSMClient, GetParametersByPathCommand } = require('@aws-sdk/client-ssm');
  const client = new SSMClient({ region });
  const loaded = [];
  let NextToken;
  do {
    const page = await client.send(new GetParametersByPathCommand({
      Path: prefix, WithDecryption: true, Recursive: false, NextToken,
    }));
    for (const p of page.Parameters ?? []) {
      const key = p.Name.slice(prefix.length);
      if (/^[A-Z][A-Z0-9_]*$/.test(key) && process.env[key] === undefined) {
        process.env[key] = p.Value;
        loaded.push(key);
      }
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return loaded; // names only, never values
}

function buildConfig(env = process.env) {
  const sslMode = (env.DB_SSL ?? 'false').toLowerCase();
  let ssl = false;
  if (sslMode === 'true' || sslMode === 'require') {
    ssl = { rejectUnauthorized: true };
    if (env.DB_SSL_CA_PATH) ssl.ca = fs.readFileSync(env.DB_SSL_CA_PATH, 'utf8');
  }

  const db = env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL }
    : {
        host: env.PGHOST ?? 'localhost',
        port: Number(env.PGPORT ?? 5433),
        user: env.PGUSER ?? 'postgres',
        password: env.PGPASSWORD,
        database: env.PGDATABASE ?? 'food_rescue',
      };

  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    nodeEnv: env.NODE_ENV ?? 'development',
    // Comma-separated origins allowed to call the API from a browser (the S3 site URL).
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173')
      .split(',').map((s) => s.trim()).filter(Boolean),
    db: { ...db, ssl, max: Number(env.DB_POOL_MAX ?? 10) },
    // Public base URL for listing photos, e.g. https://<bucket>.s3.<region>.amazonaws.com/
    imageBaseUrl: env.IMAGE_BASE_URL ?? null,
    snsTopicArn: env.SNS_TOPIC_ARN || null,
    awsRegion: env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? 'us-east-1',
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

async function loadConfig() {
  let loadedParams = [];
  const prefix = process.env.SSM_PARAMETER_PREFIX;
  if (prefix) {
    const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    loadedParams = await loadFromParameterStore(prefix.endsWith('/') ? prefix : `${prefix}/`, region);
  }
  return { config: buildConfig(), loadedParams };
}

module.exports = { buildConfig, loadConfig };
