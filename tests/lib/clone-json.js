'use strict';

/**
 * Deep-clone JSON-compatible test data cleanly on both Node 16 and newer runtimes.
 * Handles `undefined`, primitives, `Date`, arrays, and plain objects without relying
 * on global `structuredClone` (added in Node 17).
 */
function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneJson);
  const copy = {};
  for (const [key, item] of Object.entries(value)) {
    copy[key] = cloneJson(item);
  }
  return copy;
}

module.exports = { cloneJson };
