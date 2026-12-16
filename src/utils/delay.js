/**
 * @module delay
 * @description Utility for introducing random delays between operations
 * to mimic human browsing behavior and avoid rate limiting.
 */

/**
 * Returns a Promise that resolves after a random delay
 * within the specified range (inclusive).
 *
 * @param {number} min - Minimum delay in milliseconds
 * @param {number} max - Maximum delay in milliseconds
 * @returns {Promise<number>} Resolves with the actual delay used (ms)
 */
async function randomDelay(min, max) {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => {
    setTimeout(() => resolve(ms), ms);
  });
}

module.exports = { randomDelay };
