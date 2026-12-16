import type { SidecarSourceType } from './cvSidecarClient';

export interface FloorplanPromptProfile {
  sourceType: SidecarSourceType;
  label: string;
  promptDelta: string;
}

/**
 * Conservative per-source-type prompt deltas appended to the frozen CORE_5COLOR_CONTRACT.
 * Keep each delta short (3-5 rules) and isolated to visual characteristics of that category.
 */
export const FLOORPLAN_PROMPT_PROFILES: Record<SidecarSourceType, FloorplanPromptProfile> = {
  cad: {
    sourceType: 'cad',
    label: 'CAD / 电子线稿',
    promptDelta: `Source-Specific Rules (CAD / Digital Line Drawing):
- ONLY walls that are SOLID BLACK / heavily hatched in the original CAD should be Pure Black (#000000); ALL hollow double-line walls (exterior or interior) MUST be Pure Blue (#0000FF).
- If the drawing uses uniform solid-black walls throughout (e.g. brokerage app screenshots), treat thick exterior/structural walls as Pure Black (#000000) and thinner interior partitions as Pure Blue (#0000FF) when clearly distinguishable; otherwise keep walls solid Pure Black (#000000).
- Bridge bare-shell interior doorway gaps (including dashed beam lines like LK/LG) with solid Pure Red (#FF0000) blocks matching adjacent wall thickness (except open archways > 2.0m).
- Completely erase ALL exterior dimension chains, witness/extension lines, CAD title blocks, drawing border frames, large compass/north arrows, scale bars, and semi-transparent centered platform watermarks—NEVER turn exterior dimension lines into protruding rooms or balconies.`,
  },
  marketing_color: {
    sourceType: 'marketing_color',
    label: '营销彩平图',
    promptDelta: `Source-Specific Rules (Colored / Shaded Marketing Floorplan):
- Aggressively strip ALL floor wood/tile patterns, carpet textures, furniture silhouettes, drop shadows, ambient occlusion gradients, plants, and corner watermarks so rooms become flat pure white (#FFFFFF).
- Trace ONLY architectural walls, doors, windows, and visible shafts; never mistake cabinets, beds, sofas, rugs, or kitchen counters for walls.
- Where load-bearing vs. partition walls are not explicitly hatched, encode thick perimeter/structural walls as Pure Black (#000000) and thinner interior partitions as Pure Blue (#0000FF).`,
  },
  photo: {
    sourceType: 'photo',
    label: '手机拍照图',
    promptDelta: `Source-Specific Rules (Photographed Printed Floorplan):
- Ignore ALL out-of-plan background clutter (desks, clipboards, pens, foliage, fingers), paper creases, uneven lighting gradients, and camera shadows; output a flat pure white (#FFFFFF) canvas.
- IMPORTANT: Rotate and rectify any camera tilt or perspective skew so the main orthogonal building walls are strictly horizontal (0°) and vertical (90°) on the pure white canvas—do NOT preserve the tilted camera angle of the photographed paper.
- Ignore overlaid callout pins, numbered route dots, legend tables, and color swatches outside or inside the plan.`,
  },
  sketch: {
    sourceType: 'sketch',
    label: '手绘草稿图',
    promptDelta: `Source-Specific Rules (Hand-Drawn Sketch):
- Straighten wobbly hand-drawn ink/pencil wall strokes into crisp, uniform-thickness solid structural bars while faithfully preserving curved or angled walls where intentionally drawn.
- Erase ALL handwritten Chinese/English room labels, dimension notes, furniture doodles, compasses, paper shadows, and social-media watermarks.
- Close small unintentional pen gaps at wall corners and bridge doorway gaps with solid Pure Red (#FF0000) blocks.`,
  },
};

export function getFloorplanPromptProfile(sourceType?: SidecarSourceType): FloorplanPromptProfile {
  if (sourceType && sourceType in FLOORPLAN_PROMPT_PROFILES) {
    return FLOORPLAN_PROMPT_PROFILES[sourceType];
  }
  return FLOORPLAN_PROMPT_PROFILES.cad;
}
