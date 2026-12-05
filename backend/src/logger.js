'use strict';

/**
 * Minimal structured logger: one JSON object per line on stdout/stderr.
 * On EC2, systemd appends this to /var/log/food-rescue/api.log, which the
 * CloudWatch agent ships to the API log group.
 *
 * Never pass request bodies, Authorization headers, tokens or passwords here.
 * Identify users by numeric ID only.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger(level = 'info') {
  const min = LEVELS[level] ?? LEVELS.info;
  const write = (lvl, msg, fields = {}) => {
    if (LEVELS[lvl] < min) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...fields });
    (LEVELS[lvl] >= LEVELS.warn ? process.stderr : process.stdout).write(`${line}\n`);
  };
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

module.exports = { createLogger };
