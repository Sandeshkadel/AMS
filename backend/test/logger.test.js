const test = require('node:test');
const assert = require('node:assert/strict');
const { logger } = require('../src/utils/logger');

test('logger respects LOG_LEVEL and emits valid JSON when LOG_FORMAT=json', () => {
  const prevLevel = process.env.LOG_LEVEL;
  const prevFormat = process.env.LOG_FORMAT;
  const origLog = console.log;
  const origWarn = console.warn;
  const captured = [];

  console.log = (...args) => captured.push(['log', args]);
  console.warn = (...args) => captured.push(['warn', args]);

  try {
    process.env.LOG_LEVEL = 'warn';
    process.env.LOG_FORMAT = 'json';

    logger.debug('hidden debug');
    logger.info('hidden info');
    logger.warn('visible warning', { code: 'TEST_WARN' });

    assert.equal(captured.length, 1);
    assert.equal(captured[0][0], 'warn');
    const parsed = JSON.parse(captured[0][1][0]);
    assert.equal(parsed.level, 'warn');
    assert.equal(parsed.message, 'visible warning');
    assert.deepEqual(parsed.meta, { code: 'TEST_WARN' });
    assert.ok(parsed.timestamp);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    if (prevLevel === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = prevLevel;
    if (prevFormat === undefined) delete process.env.LOG_FORMAT;
    else process.env.LOG_FORMAT = prevFormat;
  }
});
