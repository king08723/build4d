import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import type { ImageProviderCapabilities } from '../../shared/providerCapabilities';
import { RENDER_STYLE_PRESETS, type RenderStyleId } from '../../lib/renderPromptBuilder';

export interface CompileFloorplanPromptInput {
  document: BimDocument;
  proposal: DesignProposal;
  styleId: RenderStyleId | string;
  clientBrief?: string;
  capabilities: ImageProviderCapabilities;
  hasMoodboardImage: boolean;
  moodboardPaletteEn?: string;
  /** Correction directives injected automatically on QA retry attempts */
  qaCorrectionDirectivesEn?: string[];
  pixelDriftHintEn?: string;
}

/**
 * 0-Token deterministic Prompt Compiler for Module B (Scheme B 2D Colored Floorplan).
 * Maps calibrated BIM rooms, furniture blocks, selected style palette, and capability-aware
 * reference image indices into a strict 90-degree orthographic English rendering prompt.
 */
export function compileFloorplanRenderPrompt(input: CompileFloorplanPromptInput): string {
  const {
    document,
    proposal,
    styleId,
    clientBrief,
    capabilities,
    hasMoodboardImage,
    moodboardPaletteEn,
    qaCorrectionDirectivesEn,
    pixelDriftHintEn,
  } = input;

  const style =
    RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];

  const isMultiRef = capabilities.supportsMultiRef && capabilities.maxReferenceImages >= 2;
  const canUseMoodboardImg = isMultiRef && capabilities.supportsStyleMoodboard && hasMoodboardImage;

  const roomList = (proposal.post_rooms?.length ? proposal.post_rooms : document.base_structure.rooms || [])
    .map((r) => ('label' in r ? r.label : r.original_label))
    .filter(Boolean)
    .join(', ');

  const lines: string[] = [];

  if (qaCorrectionDirectivesEn?.length || pixelDriftHintEn) {
    lines.push('CRITICAL FIXES REQUIRED FROM PREVIOUS ATTEMPT (MUST RESOLVE ALL):');
    if (pixelDriftHintEn) {
      lines.push(`- GEOMETRY ALIGNMENT: ${pixelDriftHintEn}`);
    }
    for (const d of qaCorrectionDirectivesEn || []) {
      lines.push(`- ${d}`);
    }
    lines.push('');
  }

  lines.push(
    'Render a photorealistic architectural presentation 2D colored floor plan (Strict 90-degree top-down orthographic 2D architectural floor plan, completely flat, zero perspective distortion, no 2.5D tilt, no isometric projection, no vanishing point).'
  );
  lines.push('');

  if (isMultiRef) {
    lines.push('INPUT REFERENCE IMAGE ROLES:');
    lines.push(
      '- Image 1 (structure_base): Absolute structural ground truth on pure white background. Dark charcoal (#222222) walls, window glazing, door swing arcs, and plumbing shafts MUST remain 100% locked at their exact pixel coordinates.'
    );
    lines.push(
      '- Image 2 (zoning_guide): Spatial layout blueprint with translucent colored rectangles and English tags indicating exact furniture footprints, proportions, and front orientations (bold edge line).'
    );
    if (canUseMoodboardImg) {
      lines.push(
        '- Image 3 (moodboard): Color, flooring texture, wood species, and upholstery material palette reference only — transfer its materials and color mood without copying its camera angle or room shape.'
      );
    }
  } else {
    lines.push('INPUT REFERENCE IMAGE ROLE:');
    lines.push(
      '- Image 1 (composite_guide): Combined structural walls/doors/windows and translucent colored furniture zoning rectangles with English tags. Keep every dark wall, window, door, and shaft 100% locked at exact pixel coordinates.'
    );
  }

  lines.push('');
  lines.push('STRICT GEOMETRIC & CLEANLINESS RULES:');
  lines.push(
    '1. 100% ORTHOGRAPHIC 90-DEGREE TOP-DOWN VIEW: Every wall edge and furniture silhouette must be viewed straight from above, parallel to the image frame. Zero perspective height, zero 3D wall extrusion.'
  );
  lines.push(
    '2. ZERO STRUCTURAL DRIFT: Never move, delete, bend, or seal any dark wall, exterior window, entry door, or plumbing shaft from Image 1.'
  );
  lines.push(
    '3. EXACT FURNITURE REPLACEMENT: Replace every colored zoning rectangle in the guide with realistic, correctly scaled top-down furniture/fixtures matching its exact position, bounding size, and front orientation. Leave clear walking aisles unobstructed.'
  );
  lines.push(
    '4. COMPLETE ARTIFACT REMOVAL: Completely erase and paint over ALL translucent guide rectangles, colored borders, orientation bars, and ALL English label text (e.g., SOFA, KING BED, TOILET, KITCHEN). The final image must contain ZERO text, ZERO dimension lines, ZERO arrows, ZERO watermarks, and ZERO UI boxes.'
  );

  lines.push('');
  lines.push(`STYLE & MATERIAL SPECIFICATION (${style.enName}):`);
  lines.push(`- Palette & Finishes: ${style.floorplan2dPaletteEn}.`);
  if (moodboardPaletteEn) {
    lines.push(`- Custom Moodboard Palette: ${moodboardPaletteEn}.`);
  }
  if (roomList) {
    lines.push(`- Rooms Included: ${roomList}.`);
  }
  if (clientBrief?.trim()) {
    lines.push(`- Client Functional Context: ${clientBrief.trim().slice(0, 160)}`);
  }
  lines.push(
    '- Presentation Quality: Studio-grade architectural colored plan on crisp pure white outer margin, solid dark charcoal #222222 cut walls, realistic wood grain and porcelain tile grout textures, crisp top-down bedding folds, ceramic sanitary ware, and subtle soft ambient drop shadows under furniture for depth while staying strictly flat 2D.'
  );

  return lines.join('\n');
}
