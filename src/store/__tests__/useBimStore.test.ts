import assert from 'node:assert/strict';
import { EMPTY_BIM_DOCUMENT, useBimStore } from '../useBimStore';

function makeDoc(name: string) {
  return {
    ...EMPTY_BIM_DOCUMENT,
    meta: { ...EMPTY_BIM_DOCUMENT.meta, project_name: name },
  };
}

// 1. commitDebounced merges rapid updates in the same group into 1 Undo step
useBimStore.getState().resetDocument(makeDoc('v0'));
useBimStore.getState().commitDebounced('nudge:wall:w1', (d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'v1' },
}), 400);
useBimStore.getState().commitDebounced('nudge:wall:w1', (d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'v2' },
}), 400);
useBimStore.getState().commitDebounced('nudge:wall:w1', (d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'v3' },
}), 400);

assert.equal(useBimStore.getState().doc.meta.project_name, 'v3');
assert.equal(useBimStore.getState().past.length, 1, 'Same-group rapid nudges should produce 1 past entry');

// Switching groupKey starts a new history entry
useBimStore.getState().commitDebounced('nudge:wall:w2', (d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'v4' },
}), 400);
assert.equal(useBimStore.getState().past.length, 2, 'Different groupKey should start a new history entry');

// Undo steps back to v3, then v0
useBimStore.getState().undo();
assert.equal(useBimStore.getState().doc.meta.project_name, 'v3');
useBimStore.getState().undo();
assert.equal(useBimStore.getState().doc.meta.project_name, 'v0');

// 2. cancelDragHistory atomically reverts an active drag and removes the drag snapshot from past
useBimStore.getState().resetDocument(makeDoc('pre-drag'));
useBimStore.getState().beginDragHistory();
useBimStore.getState().updateDocDuringDrag((d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'mid-drag-1' },
}));
useBimStore.getState().updateDocDuringDrag((d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'mid-drag-2' },
}));
assert.equal(useBimStore.getState().doc.meta.project_name, 'mid-drag-2');
assert.equal(useBimStore.getState().past.length, 1);

useBimStore.getState().cancelDragHistory();
assert.equal(useBimStore.getState().doc.meta.project_name, 'pre-drag');
assert.equal(useBimStore.getState().past.length, 0, 'Canceling drag should leave past clean');
assert.equal(useBimStore.getState().dragSnapshotPending, false);
assert.equal(useBimStore.getState().dragCommittedInSession, false);

// 3. Normal drag commit + endDragHistory preserves past entry
useBimStore.getState().beginDragHistory();
useBimStore.getState().updateDocDuringDrag((d) => ({
  ...d,
  meta: { ...d.meta, project_name: 'committed-drag' },
}));
useBimStore.getState().endDragHistory();
assert.equal(useBimStore.getState().doc.meta.project_name, 'committed-drag');
assert.equal(useBimStore.getState().past.length, 1);

// Calling cancelDragHistory after endDragHistory is a no-op
useBimStore.getState().cancelDragHistory();
assert.equal(useBimStore.getState().doc.meta.project_name, 'committed-drag');
assert.equal(useBimStore.getState().past.length, 1);

console.log('useBimStore.test.ts: ALL PASSED');
