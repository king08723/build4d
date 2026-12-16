import { getBlockDefinition } from '../shared/cadBlocks';
import type { ClearanceEnvelopeSpec } from '../shared/bimSchema';

export type Block3DPartRole =
  | 'body'
  | 'counter'
  | 'upper_cabinet'
  | 'mirror_cabinet'
  | 'faucet'
  | 'glass'
  | 'screen'
  | 'accent';

export interface Block3DSubPart {
  /** Normalized center X offset relative to block width [-0.5, 0.5] */
  offsetXRatio: number;
  /** Normalized center Y offset relative to block depth [-0.5, 0.5] (back is -0.5, front is +0.5) */
  offsetYRatio: number;
  /** Ratio of block width */
  widthRatio: number;
  /** Ratio of block depth */
  depthRatio: number;
  /** Elevation from finished floor (mm) */
  baseZMm: number;
  /** Part vertical height (mm) */
  heightMm: number;
  role: Block3DPartRole;
}

export interface Block3DSpec {
  blockName: string;
  label: string;
  totalHeightMm: number;
  parts: Block3DSubPart[];
}

export const VANITY_FAUCET_TOP_MM = 1130;
export const VANITY_MIRROR_DEFAULT_BOTTOM_MM = 1220;
export const VANITY_MIRROR_HEIGHT_MM = 730;
export const BATH_COUNTER_TOP_MM = 850;
export const KITCHEN_UPPER_BOTTOM_MM = 1550;

function singleBoxSpec(
  blockName: string,
  label: string,
  heightMm: number,
  role: Block3DPartRole = 'body',
  baseZMm = 0
): Block3DSpec {
  return {
    blockName,
    label,
    totalHeightMm: baseZMm + heightMm,
    parts: [
      {
        offsetXRatio: 0,
        offsetYRatio: 0,
        widthRatio: 1,
        depthRatio: 1,
        baseZMm,
        heightMm,
        role,
      },
    ],
  };
}

/**
 * Resolves multi-part 3D vertical geometry specification for any CAD furniture/fixture block.
 * Ensures realistic architectural proportions and accurate vertical clash checks.
 */
export function getBlock3DSpec(
  blockName: string,
  wardrobeHeightMm = 2400,
  netCeilingHeightMm = 2800
): Block3DSpec {
  const def = getBlockDefinition(blockName);
  const canonical = def.block_name;
  const tallHeight = Math.max(2000, Math.min(wardrobeHeightMm, netCeilingHeightMm - 10));

  switch (canonical) {
    case 'SOFA_3SEAT_2400':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 820,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0.08, widthRatio: 0.84, depthRatio: 0.78, baseZMm: 80, heightMm: 340, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: -0.38, widthRatio: 1, depthRatio: 0.24, baseZMm: 80, heightMm: 740, role: 'accent' },
          { offsetXRatio: -0.45, offsetYRatio: 0.06, widthRatio: 0.1, depthRatio: 0.86, baseZMm: 80, heightMm: 520, role: 'accent' },
          { offsetXRatio: 0.45, offsetYRatio: 0.06, widthRatio: 0.1, depthRatio: 0.86, baseZMm: 80, heightMm: 520, role: 'accent' },
        ],
      };

    case 'SOFA_L_2800':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 820,
        parts: [
          { offsetXRatio: 0, offsetYRatio: -0.21, widthRatio: 1, depthRatio: 0.58, baseZMm: 80, heightMm: 340, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: -0.42, widthRatio: 1, depthRatio: 0.16, baseZMm: 80, heightMm: 740, role: 'accent' },
          { offsetXRatio: 0.33, offsetYRatio: 0.29, widthRatio: 0.34, depthRatio: 0.42, baseZMm: 80, heightMm: 340, role: 'body' },
        ],
      };

    case 'COFFEE_TABLE_1200':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 420,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 0.86, depthRatio: 0.82, baseZMm: 0, heightMm: 360, role: 'accent' },
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 360, heightMm: 60, role: 'counter' },
        ],
      };

    case 'TV_CONSOLE_2200':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 1500,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 120, heightMm: 380, role: 'body' },
          // Slim wall-mounted flat-screen OLED TV panel mounted flush against the back wall
          { offsetXRatio: 0, offsetYRatio: -0.44, widthRatio: 0.72, depthRatio: 0.05, baseZMm: 660, heightMm: 840, role: 'screen' },
        ],
      };

    case 'DINING_TABLE_6P':
    case 'DINING_TABLE_4P':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 780,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 0.64, baseZMm: 710, heightMm: 45, role: 'counter' },
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 0.72, depthRatio: 0.44, baseZMm: 0, heightMm: 710, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: -0.42, widthRatio: 0.8, depthRatio: 0.14, baseZMm: 0, heightMm: 780, role: 'accent' },
          { offsetXRatio: 0, offsetYRatio: 0.42, widthRatio: 0.8, depthRatio: 0.14, baseZMm: 0, heightMm: 780, role: 'accent' },
        ],
      };

    case 'ISLAND_1800':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 900,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 0.96, depthRatio: 0.9, baseZMm: 0, heightMm: 855, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 855, heightMm: 45, role: 'counter' },
        ],
      };

    case 'BED_1800x2000':
    case 'BED_1500x2000':
    case 'BED_1200x2000':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 1080,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0.04, widthRatio: 1, depthRatio: 0.92, baseZMm: 0, heightMm: 300, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: 0.04, widthRatio: 0.94, depthRatio: 0.86, baseZMm: 300, heightMm: 220, role: 'counter' },
          { offsetXRatio: 0, offsetYRatio: -0.45, widthRatio: 1, depthRatio: 0.1, baseZMm: 0, heightMm: 1080, role: 'accent' },
        ],
      };

    case 'NIGHTSTAND_500':
      return singleBoxSpec(canonical, def.label, 520, 'body');

    case 'WARDROBE_2400':
    case 'WARDROBE_1800':
    case 'SHOE_CABINET_1600':
    case 'SIDEBOARD_1800':
    case 'BOOKSHELF_2000':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: tallHeight,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 0, heightMm: Math.max(1800, tallHeight - 60), role: 'body' },
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: Math.max(1800, tallHeight - 60), heightMm: 60, role: 'accent' },
        ],
      };

    case 'DESK_1400':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 780,
        parts: [
          { offsetXRatio: 0, offsetYRatio: -0.18, widthRatio: 1, depthRatio: 0.62, baseZMm: 710, heightMm: 40, role: 'counter' },
          { offsetXRatio: -0.44, offsetYRatio: -0.18, widthRatio: 0.08, depthRatio: 0.56, baseZMm: 0, heightMm: 710, role: 'body' },
          { offsetXRatio: 0.44, offsetYRatio: -0.18, widthRatio: 0.08, depthRatio: 0.56, baseZMm: 0, heightMm: 710, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: 0.32, widthRatio: 0.34, depthRatio: 0.34, baseZMm: 0, heightMm: 780, role: 'accent' },
        ],
      };

    case 'TOILET_STD':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 780,
        parts: [
          { offsetXRatio: 0, offsetYRatio: -0.34, widthRatio: 0.9, depthRatio: 0.28, baseZMm: 0, heightMm: 780, role: 'accent' },
          { offsetXRatio: 0, offsetYRatio: 0.14, widthRatio: 0.84, depthRatio: 0.68, baseZMm: 0, heightMm: 410, role: 'counter' },
        ],
      };

    case 'VANITY_1000':
    case 'VANITY_DOUBLE_1500': {
      const mirrorTop = Math.min(netCeilingHeightMm - 40, VANITY_MIRROR_DEFAULT_BOTTOM_MM + VANITY_MIRROR_HEIGHT_MM);
      const mirrorBottom = Math.max(VANITY_MIRROR_DEFAULT_BOTTOM_MM, mirrorTop - VANITY_MIRROR_HEIGHT_MM);
      const isDouble = canonical === 'VANITY_DOUBLE_1500';
      const parts: Block3DSubPart[] = [
        // Wall-hung vanity cabinet (150mm ~ 800mm)
        { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 0.96, baseZMm: 150, heightMm: 650, role: 'body' },
        // Countertop & basin (800mm ~ 850mm)
        { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 800, heightMm: 50, role: 'counter' },
        // Mirror cabinet against back wall (1220mm ~ 1950mm)
        {
          offsetXRatio: 0,
          offsetYRatio: -0.34,
          widthRatio: 0.96,
          depthRatio: 0.3,
          baseZMm: mirrorBottom,
          heightMm: Math.max(450, mirrorTop - mirrorBottom),
          role: 'mirror_cabinet',
        },
      ];
      if (isDouble) {
        parts.push(
          { offsetXRatio: -0.26, offsetYRatio: -0.22, widthRatio: 0.05, depthRatio: 0.18, baseZMm: BATH_COUNTER_TOP_MM, heightMm: VANITY_FAUCET_TOP_MM - BATH_COUNTER_TOP_MM, role: 'faucet' },
          { offsetXRatio: 0.26, offsetYRatio: -0.22, widthRatio: 0.05, depthRatio: 0.18, baseZMm: BATH_COUNTER_TOP_MM, heightMm: VANITY_FAUCET_TOP_MM - BATH_COUNTER_TOP_MM, role: 'faucet' }
        );
      } else {
        parts.push({
          offsetXRatio: 0,
          offsetYRatio: -0.22,
          widthRatio: 0.07,
          depthRatio: 0.18,
          baseZMm: BATH_COUNTER_TOP_MM,
          heightMm: VANITY_FAUCET_TOP_MM - BATH_COUNTER_TOP_MM,
          role: 'faucet',
        });
      }
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: mirrorTop,
        parts,
      };
    }

    case 'SHOWER_900x900':
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: 2050,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 0, heightMm: 50, role: 'counter' },
          { offsetXRatio: 0, offsetYRatio: 0.48, widthRatio: 1, depthRatio: 0.03, baseZMm: 50, heightMm: 1980, role: 'glass' },
          { offsetXRatio: 0.48, offsetYRatio: 0, widthRatio: 0.03, depthRatio: 1, baseZMm: 50, heightMm: 1980, role: 'glass' },
        ],
      };

    case 'KITCHEN_COUNTER_2400':
    case 'KITCHEN_COUNTER_1600': {
      const upperTop = Math.min(netCeilingHeightMm - 20, 2280);
      return {
        blockName: canonical,
        label: def.label,
        totalHeightMm: upperTop,
        parts: [
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 0.98, depthRatio: 0.94, baseZMm: 0, heightMm: 810, role: 'body' },
          { offsetXRatio: 0, offsetYRatio: 0, widthRatio: 1, depthRatio: 1, baseZMm: 810, heightMm: 45, role: 'counter' },
          {
            offsetXRatio: 0,
            offsetYRatio: -0.22,
            widthRatio: 1,
            depthRatio: 0.56,
            baseZMm: KITCHEN_UPPER_BOTTOM_MM,
            heightMm: Math.max(500, upperTop - KITCHEN_UPPER_BOTTOM_MM),
            role: 'upper_cabinet',
          },
        ],
      };
    }

    case 'FRIDGE_900':
      return singleBoxSpec(canonical, def.label, 1900, 'accent');

    case 'APPLIANCE_TOWER_600':
      return singleBoxSpec(canonical, def.label, Math.min(2200, tallHeight), 'body');

    case 'DISHWASHER_600':
    case 'WASHER_600':
      return singleBoxSpec(canonical, def.label, 850, 'body');

    case 'WASHER_DRYER_600':
      return singleBoxSpec(canonical, def.label, 1740, 'body');

    case 'AC_UNIT_900':
      return singleBoxSpec(canonical, def.label, 300, 'accent', 2100);

    default:
      return singleBoxSpec(canonical, def.label, 750, 'body');
  }
}

/**
 * Default dynamic clearance safety envelopes (door swing / fridge opening / drawer pull)
 * rendered in the 3D 'envelopes' layer.
 */
export function getDefaultClearanceEnvelope(blockName: string): ClearanceEnvelopeSpec | null {
  const canonical = getBlockDefinition(blockName).block_name;
  switch (canonical) {
    case 'FRIDGE_900':
      return { kind: 'fridge_door', front_depth_mm: 650, side_gap_mm: 50, open_angle_deg: 110 };
    case 'WASHER_600':
    case 'WASHER_DRYER_600':
    case 'DISHWASHER_600':
      return { kind: 'washer_door', front_depth_mm: 600, open_angle_deg: 105 };
    case 'WARDROBE_2000':
    case 'WARDROBE_1500':
    case 'SHOE_CABINET_1200':
      return { kind: 'cabinet_door', front_depth_mm: 550, open_angle_deg: 100 };
    case 'KITCHEN_COUNTER_2400':
    case 'KITCHEN_COUNTER_1800':
    case 'BATH_VANITY_900':
    case 'BATH_VANITY_1200':
      return { kind: 'drawer_pull', front_depth_mm: 500 };
    case 'TOILET_STD':
      return { kind: 'drawer_pull', front_depth_mm: 550 };
    default:
      return null;
  }
}
