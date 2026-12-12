import assert from 'node:assert/strict';
import { buildSample88BimDocument } from '../../dev/sampleFloorplan88';
import { enrichProposalWithConstructionPlans } from '../constructionSync';
import {
  buildClipboardPayload,
  canCopyEntity,
  executeClipboardPaste,
  type EntityClipboardState,
} from '../entityClipboard';
import type { BimDocument } from '../../shared/bimSchema';

function cloneSampleDoc(): BimDocument {
  const raw: BimDocument = buildSample88BimDocument(true);
  raw.meta.baseline_locked = false;
  raw.design_proposals = raw.design_proposals.map(
    (p) =>
      enrichProposalWithConstructionPlans(raw.meta, raw.base_structure, p, {
        preserveManualMep: true,
        targetSheet: 'all',
      }).proposal
  );
  return raw;
}

function runEntityClipboardTests(): void {
  const doc = cloneSampleDoc();
  const proposalA = doc.design_proposals[0];
  assert.ok(proposalA, 'Sample document should have at least one proposal');

  // 1. Excluded room-derived zones cannot be geometrically copied
  assert.equal(
    canCopyEntity(doc, proposalA, 'design', { kind: 'ceiling_zone', index: 0 }),
    false
  );
  assert.equal(
    canCopyEntity(doc, proposalA, 'design', { kind: 'paving_zone', index: 0 }),
    false
  );
  assert.equal(
    canCopyEntity(doc, proposalA, 'design', { kind: 'threshold', index: 0 }),
    false
  );

  // 2. Furniture step-offset paste (+250mm * N) & right-click cursor paste
  const furnCopy = buildClipboardPayload(doc, proposalA, 'design', {
    kind: 'furniture',
    index: 0,
  });
  assert.ok(furnCopy.ok);
  const origFurnPt = proposalA.furniture_blocks[0].insert_point;
  let clip: EntityClipboardState = { payload: furnCopy.payload, pasteCount: 0 };

  const paste1 = executeClipboardPaste({
    clipboard: clip,
    doc,
    activeProposal: proposalA,
    stage: 'design',
    designSheet: 'mep', // Test auto sheet switch to 'layout'
    selectedEntity: null,
  });
  assert.ok(paste1.ok && paste1.domain === 'design');
  assert.equal(paste1.targetSheet, 'layout');
  assert.equal(paste1.nextPasteCount, 1);
  const p1Furn =
    paste1.nextProposal.furniture_blocks[paste1.nextProposal.furniture_blocks.length - 1];
  assert.deepEqual(p1Furn.insert_point, [origFurnPt[0] + 250, origFurnPt[1] + 250]);

  clip = { ...clip, pasteCount: paste1.nextPasteCount };
  const paste2 = executeClipboardPaste({
    clipboard: clip,
    doc,
    activeProposal: paste1.nextProposal,
    stage: 'design',
    designSheet: 'layout',
    selectedEntity: null,
  });
  assert.ok(paste2.ok && paste2.domain === 'design');
  assert.equal(paste2.targetSheet, undefined);
  assert.equal(paste2.nextPasteCount, 2);
  const p2Furn =
    paste2.nextProposal.furniture_blocks[paste2.nextProposal.furniture_blocks.length - 1];
  assert.deepEqual(p2Furn.insert_point, [origFurnPt[0] + 500, origFurnPt[1] + 500]);

  clip = { ...clip, pasteCount: paste2.nextPasteCount };

  // Right-click paste at targetWorldPt does not disturb step pasteCount
  const pasteHere = executeClipboardPaste({
    clipboard: clip,
    doc,
    activeProposal: paste2.nextProposal,
    stage: 'design',
    designSheet: 'layout',
    selectedEntity: null,
    targetWorldPt: [3123, 4188],
  });
  assert.ok(pasteHere.ok && pasteHere.domain === 'design');
  assert.equal(pasteHere.nextPasteCount, 2);
  const hereFurn =
    pasteHere.nextProposal.furniture_blocks[pasteHere.nextProposal.furniture_blocks.length - 1];
  assert.deepEqual(hereFurn.insert_point, [3100, 4200]);

  // 3. Stage boundary check: design element cannot paste in base stage, and vice versa
  const wrongStageDesign = executeClipboardPaste({
    clipboard: clip,
    doc,
    activeProposal: proposalA,
    stage: 'base',
    designSheet: 'layout',
    selectedEntity: null,
  });
  assert.equal(wrongStageDesign.ok, false);

  const wallCopy = buildClipboardPayload(doc, null, 'base', {
    kind: 'wall',
    id: doc.base_structure.walls[0].id,
  });
  assert.ok(wallCopy.ok);
  const wallClip: EntityClipboardState = { payload: wallCopy.payload, pasteCount: 0 };
  const wrongStageBase = executeClipboardPaste({
    clipboard: wallClip,
    doc,
    activeProposal: proposalA,
    stage: 'design',
    designSheet: 'layout',
    selectedEntity: null,
  });
  assert.equal(wrongStageBase.ok, false);

  // 4. Base wall & room copy-paste when unlocked, blocked when baseline_locked
  const lockedDoc: BimDocument = {
    ...doc,
    meta: { ...doc.meta, baseline_locked: true },
  };
  assert.equal(
    canCopyEntity(lockedDoc, null, 'base', { kind: 'wall', id: doc.base_structure.walls[0].id }),
    false
  );
  const lockedPaste = executeClipboardPaste({
    clipboard: wallClip,
    doc: lockedDoc,
    activeProposal: null,
    stage: 'base',
    designSheet: 'layout',
    selectedEntity: null,
  });
  assert.equal(lockedPaste.ok, false);

  const okWallPaste = executeClipboardPaste({
    clipboard: wallClip,
    doc,
    activeProposal: null,
    stage: 'base',
    designSheet: 'layout',
    selectedEntity: null,
  });
  assert.ok(okWallPaste.ok && okWallPaste.domain === 'base');
  assert.equal(
    okWallPaste.nextDoc.base_structure.walls.length,
    doc.base_structure.walls.length + 1
  );

  // 5. Intelligent opening host-wall matching (selected target wall + load-bearing redline)
  const baseOpening = doc.base_structure.openings[0];
  assert.ok(baseOpening);
  const opCopy = buildClipboardPayload(doc, null, 'base', {
    kind: 'opening',
    id: baseOpening.id,
  });
  assert.ok(opCopy.ok);
  const targetWallDoc: BimDocument = {
    ...doc,
    base_structure: {
      ...doc.base_structure,
      walls: [
        ...doc.base_structure.walls,
        {
          id: 'w_target_empty',
          start: [0, -1200],
          end: [4000, -1200],
          thickness: 200,
          is_load_bearing: false,
          demolishable: true,
        },
      ],
    },
  };
  const pasteOpToSelectedWall = executeClipboardPaste({
    clipboard: { payload: opCopy.payload, pasteCount: 0 },
    doc: targetWallDoc,
    activeProposal: null,
    stage: 'base',
    designSheet: 'layout',
    selectedEntity: { kind: 'wall', id: 'w_target_empty' },
  });
  assert.ok(pasteOpToSelectedWall.ok && pasteOpToSelectedWall.domain === 'base');
  const addedBaseOp =
    pasteOpToSelectedWall.nextDoc.base_structure.openings[
      pasteOpToSelectedWall.nextDoc.base_structure.openings.length - 1
    ];
  assert.equal(addedBaseOp.wall_id, 'w_target_empty');

  // Load-bearing redline check for Stage 2 new_opening
  const proposalWithDoor: typeof proposalA = {
    ...proposalA,
    new_walls: [
      ...proposalA.new_walls,
      {
        id: 'nw_test',
        start: [1000, 1000],
        end: [4200, 1000],
        thickness: 120,
        material: 'light_brick',
      },
    ],
    new_openings: [
      ...proposalA.new_openings,
      {
        id: 'nd_test',
        wall_id: 'nw_test',
        type: 'door',
        offset_from_start: 400,
        width: 850,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_in',
      },
    ],
  };
  const newDoorIdx = proposalWithDoor.new_openings.length - 1;
  const newDoorCopy = buildClipboardPayload(doc, proposalWithDoor, 'design', {
    kind: 'new_opening',
    index: newDoorIdx,
  });
  assert.ok(newDoorCopy.ok);

  const loadBearingWall = doc.base_structure.walls.find((w) => w.is_load_bearing);
  assert.ok(loadBearingWall);
  const pasteDoorOnLoadBearing = executeClipboardPaste({
    clipboard: { payload: newDoorCopy.payload, pasteCount: 0 },
    doc,
    activeProposal: proposalWithDoor,
    stage: 'design',
    designSheet: 'construction',
    selectedEntity: { kind: 'wall', id: loadBearingWall.id },
  });
  assert.equal(
    pasteDoorOnLoadBearing.ok,
    false,
    'Must reject pasting new_opening onto a load-bearing wall'
  );

  // Same-wall shift on non-load-bearing new_wall succeeds without overlap
  const pasteDoorSameWall = executeClipboardPaste({
    clipboard: { payload: newDoorCopy.payload, pasteCount: 0 },
    doc,
    activeProposal: proposalWithDoor,
    stage: 'design',
    designSheet: 'construction',
    selectedEntity: { kind: 'new_opening', index: newDoorIdx },
  });
  assert.ok(pasteDoorSameWall.ok && pasteDoorSameWall.domain === 'design');
  const addedNewDoor =
    pasteDoorSameWall.nextProposal.new_openings[
      pasteDoorSameWall.nextProposal.new_openings.length - 1
    ];
  assert.equal(addedNewDoor.wall_id, 'nw_test');
  assert.ok(addedNewDoor.offset_from_start >= 400 + 850 + 40);

  // 6. Luminaire paste across proposals rebuilds lighting circuits cleanly
  if (proposalA.ceiling_plan && proposalA.ceiling_plan.luminaires.length > 0) {
    const lumCopy = buildClipboardPayload(doc, proposalA, 'design', {
      kind: 'luminaire',
      index: 0,
    });
    assert.ok(lumCopy.ok);
    const proposalB = doc.design_proposals[1] || proposalA;
    const lumPaste = executeClipboardPaste({
      clipboard: { payload: lumCopy.payload, pasteCount: 0 },
      doc,
      activeProposal: proposalB,
      stage: 'design',
      designSheet: 'layout',
      selectedEntity: null,
    });
    assert.ok(lumPaste.ok && lumPaste.domain === 'design');
    assert.equal(lumPaste.targetSheet, 'lighting');
    const pastedLum =
      lumPaste.nextProposal.ceiling_plan!.luminaires[
        lumPaste.nextProposal.ceiling_plan!.luminaires.length - 1
      ];
    assert.ok(
      lumPaste.nextProposal.ceiling_plan!.circuits.some((c) =>
        c.luminaire_ids.includes(pastedLum.id)
      )
    );
  }

  console.log('entityClipboard.test.ts: ALL PASSED');
}

runEntityClipboardTests();
