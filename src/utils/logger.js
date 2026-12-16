/**
 * @module logger
 * @description Winston logger with structured output format.
 * Format: [HH:mm:ss] LEVEL  » STAGE      message
 */

const winston = require('winston');
const path = require('path');

const LOG_DIR = process.env.LOG_DIR || './logs';

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.printf(({ timestamp, level, message, stack }) => {
      const base = `[${timestamp}] ${level.toUpperCase().padEnd(5)} ${message}`;
      return stack ? `${base}\n${stack}` : base;
    })
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'error.log'),
      level: 'error',
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'combined.log'),
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
  ],
});

/**
 * Structured log helper with stage prefix
 * @param {string} stage - Module/stage name (e.g. 'AUTH', 'CRON', 'POOL')
 * @param {string} msg - Log message
 */
function logStep(stage, msg) {
  logger.info(`» ${stage.padEnd(10)} ${msg}`);
}

module.exports = { logger, logStep };
