import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireModalScrollLock } from '../src/components/ui/modalScrollLock.js';

test('stacked dialogs release scrolling only after the final dialog closes', () => {
  const priorDocument = globalThis.document;
  const mock = { body: { style: { overflow: 'auto' } } };
  globalThis.document = mock;
  try {
    const closeManage = acquireModalScrollLock();
    const closeManualTime = acquireModalScrollLock();
    assert.equal(mock.body.style.overflow, 'hidden');
    closeManage();
    assert.equal(mock.body.style.overflow, 'hidden');
    closeManualTime();
    closeManualTime();
    assert.equal(mock.body.style.overflow, 'auto');
    const closeNext = acquireModalScrollLock();
    closeNext();
    assert.equal(mock.body.style.overflow, 'auto');
  } finally {
    globalThis.document = priorDocument;
  }
});
