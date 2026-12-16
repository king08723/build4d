import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createTestBimDocument } from './fixtures/testBimDocument';
import { exportBimToDxf, DEFAULT_DXF_OPTIONS } from '../dxfExporter';
import { buildVectorConstructionPdf } from '../pdfSheetExporter';
import { runUnifiedAudit } from '../rules/unifiedAuditEngine';
import { applyPhase4dVisibility, CONSTRUCTION_PHASE_STEPS } from '../phase4dEngine';

async function main() {
  console.log('\nRunning Milestone 3 Delivery (DXF Stamp, Vector PDF & 4D Timeline) Tests...\n');

  const doc = createTestBimDocument();
  const proposal = doc.design_proposals[0];
  const audit = runUnifiedAudit(doc, proposal, { mode: 'proposal', wardrobeHeightMm: 2400 });

  // Test 1: DXF title block stamps estimated vs measured mode + audit counts
  {
    const estDoc = {
      ...doc,
      meta: { ...doc.meta, measurement_mode: 'estimated' as const },
    };
    const estDxf = exportBimToDxf(estDoc, proposal, {
      ...DEFAULT_DXF_OPTIONS,
      sheets: ['original', 'layout'],
      auditSummary: { redCount: 2, yellowActiveCount: 3, yellowWaivedCount: 1 },
    });
    assert.ok(estDxf.includes('[估算草案 - 严禁直接用于施工]'));
    assert.ok(estDxf.includes('红灯:2 已豁免黄灯:1'));

    const measDoc = {
      ...doc,
      meta: { ...doc.meta, measurement_mode: 'measured' as const },
    };
    const measDxf = exportBimToDxf(measDoc, proposal, {
      ...DEFAULT_DXF_OPTIONS,
      sheets: ['layout'],
      auditSummary: { redCount: 0, yellowActiveCount: 0, yellowWaivedCount: 2 },
    });
    assert.ok(measDxf.includes('[实测精准施工版]'));
    assert.ok(measDxf.includes('红灯:0 已豁免黄灯:2'));
    console.log('  ✓ 1. DXF title blocks accurately stamp estimated/measured mode & audit risk counts');
  }

  // Test 2: Vector PDF multi-page construction sheet set (Cover + A-01/A-04/A-05 + E-01 + Q-01)
  {
    const pdfRes = await buildVectorConstructionPdf(doc, proposal, audit, {
      sheets: ['original', 'layout', 'mep'],
      includeElevation: true,
      includeAuditChecklist: true,
    });
    // Cover (1) + 3 floorplans (3) + Elevation E-01 (1) + Audit Checklist Q-01 (1) = 6 pages
    assert.equal(pdfRes.pageCount, 6);
    assert.equal(pdfRes.modeStamp, '[估算草案 - 严禁直接用于施工]');
    console.log('  ✓ 2. Vector PDF generates 6-page A3 landscape set (Cover + 3 Sheets + E-01 + Q-01)');
  }

  // Test 3: 4D Construction Phase visibility switcher (zero geometry rebuild)
  {
    assert.equal(CONSTRUCTION_PHASE_STEPS.length, 7);
    const root = new THREE.Group();
    const mDemo = new THREE.Mesh();
    mDemo.userData.phase = 'demolition';
    const mMep = new THREE.Mesh();
    mMep.userData.phase = 'mep_rough';
    const mInstall = new THREE.Mesh();
    mInstall.userData.phase = 'installation';
    root.add(mDemo, mMep, mInstall);

    applyPhase4dVisibility(root, 'mep_rough', false);
    assert.equal(mDemo.visible, true);
    assert.equal(mMep.visible, true);
    assert.equal(mInstall.visible, false);

    applyPhase4dVisibility(root, 'mep_rough', true);
    assert.equal(mDemo.visible, false);
    assert.equal(mMep.visible, true);
    assert.equal(mInstall.visible, false);

    applyPhase4dVisibility(root, null, false);
    assert.equal(mDemo.visible, true);
    assert.equal(mMep.visible, true);
    assert.equal(mInstall.visible, true);
    console.log('  ✓ 3. 4D 7-phase timeline switches cumulative & incremental visibility cleanly');
  }

  console.log('\nALL MILESTONE 3 DELIVERY TESTS PASSED (3/3)\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
