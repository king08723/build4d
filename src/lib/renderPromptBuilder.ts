import type { BimDocument, DesignProposal } from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import type { FixedRenderSlotId, FixedSpaceSlot } from './renderCameraSolver';

export type RenderStyleId =
  | 'modern_minimal'
  | 'french_cream'
  | 'wabi_sabi'
  | 'new_chinese'
  | 'italian_luxury'
  | 'nordic_wood';

export type RenderAspectRatio = '16:9';
export type RenderResolution = '2K';

export interface RenderStylePreset {
  id: RenderStyleId;
  label: string;
  enName: string;
  subtitle: string;
  materialSpec: string;
  swatch: [string, string, string];
  promptZh: string;
  promptEn: string;
  floorplan2dPaletteEn: string;
  ceilingPromptZh: string;
  featureWallZh: string;
}

export interface GeneratedRenderItem {
  id: string;
  proposalId: string;
  proposalName: string;
  slotId: FixedRenderSlotId | string;
  slotLabel: string;
  roomId: string;
  roomLabel: string;
  styleId: RenderStyleId;
  styleLabel: string;
  lightingLabel: string;
  aspectRatio: RenderAspectRatio;
  resolution: RenderResolution;
  imageDataUrl: string;
  clayDataUrl: string | null;
  isStyleAnchor: boolean;
  usedStyleAnchor: boolean;
  usedHiddenWall: boolean;
  createdAt: number;
  modelNotes?: string;
  /** Optional parent render id when produced by localized inpainting. */
  parentRenderId?: string;
  /** User instruction used during localized inpainting. */
  editInstruction?: string;
  /** Marks whether this render is a localized inpaint revision. */
  isInpaintEdit?: boolean;
  /** True when produced from a locked 3D free-camera perspective. */
  isCustomCamera?: boolean;
  /** Optional 3D free camera metadata for PDF / gallery annotation. */
  cameraMeta?: {
    positionMm: [number, number, number];
    targetMm: [number, number, number];
    fovDeg: number;
  };
}

export interface InpaintQuickTag {
  id: string;
  label: string;
  template: string;
}

export const INPAINT_QUICK_TAGS: InpaintQuickTag[] = [
  { id: 'material', label: '换材质', template: '将选区材质更换为浅暖灰哑光微水泥质感' },
  { id: 'furniture', label: '换家具', template: '将选区家具更换为极简低饱和度亚麻布艺款式' },
  { id: 'lighting', label: '换灯具', template: '将选区灯具更换为极简线性吊灯，3000K 柔和暖光' },
  { id: 'curtain', label: '换窗帘', template: '将选区窗帘更换为透光暖白亚麻纱帘，自然垂坠' },
  { id: 'cleanup', label: '清理杂物', template: '移除选区内的杂物与穿帮物件，自然补全背景墙面与地面' },
  { id: 'atmosphere', label: '调氛围', template: '优化选区光影与质感层次，增强柔和自然漫反射' },
];

export const RENDER_STYLE_PRESETS: RenderStylePreset[] = [
  {
    id: 'modern_minimal',
    label: '现代简约',
    enName: 'MODERN MINIMAL',
    subtitle: '哑光微水泥 · 浅橡木 · 无主灯线性光',
    materialSpec: '浅暖灰乳胶漆 / 柔光大地砖 / 浅白橡木通顶柜 / 哑光枪灰五金',
    swatch: ['#E8E5DF', '#8E8A82', '#2E2D2B'],
    promptZh:
      '现代简约商业级精装风格，利落克制的建筑体块线条，浅暖灰哑光艺术漆与天然白橡木饰面，极简低饱和度质感软装，哑光枪灰/拉丝黑五金',
    promptEn:
      'Commercial modern minimalist luxury residential interior, warm greige matte plaster walls, natural white oak millwork, matte gunmetal hardware',
    floorplan2dPaletteEn:
      'Warm light-greige matte porcelain tile flooring in living/dining/corridor, natural pale white-oak wood plank flooring in bedrooms, soft charcoal-gray and oatmeal linen upholstery, matte white and pale oak built-in wardrobes, clean light-gray stone bathroom tiles, soft subtle ambient contact shadows',
    ceilingPromptZh:
      '分层双眼皮边吊与中央空调叠级悬浮吊顶，四周暗藏 3000K 暖白反光灯槽明显亮起洗墙光带，顶面均匀排布点亮的嵌入式防眩深杯射灯（在墙面洗出柔和光弧）与极窄黑色嵌入式磁吸线性轨道灯，边吊嵌入极窄黑框加长空调出风口',
    featureWallZh:
      '大规格暖灰哑光岩板/微水泥背景板拼接天然浅橡木竖向格栅护墙，内嵌 3000K 竖向暖光灯槽，搭配悬空极简地台柜与通顶免拉手定制收纳柜',
  },
  {
    id: 'french_cream',
    label: '法式奶油',
    enName: 'FRENCH CREAM',
    subtitle: '温润奶白 · 细腻石膏线 · 人字拼橡木',
    materialSpec: '奶杏色哑光漆 / 浅橡木地板 / 暖白平板护墙与定制柜 / 香槟拉丝铜',
    swatch: ['#F6EFE6', '#DFCBB7', '#B9987B'],
    promptZh:
      '法式奶油商业级精装风，温润奶白与燕麦色哑光乳胶漆，精致法式石膏线与柔弧建筑细节，羊羔绒/亚麻圆润家具，浅暖橡木人字拼地板，拉丝香槟金五金点缀',
    promptEn:
      'Commercial French cream luxury interior, warm ivory matte plaster walls, refined cornice molding, curved boucle and linen seating, light oak herringbone wood flooring, brushed champagne brass accents',
    floorplan2dPaletteEn:
      'Warm light-oak herringbone parquet flooring in living/bedrooms, cream travertine stone tile in dining/entry, soft ivory boucle and warm beige linen furniture upholstery, cream-white shaker cabinetry with subtle champagne brass accents',
    ceilingPromptZh:
      '精致双层法式石膏叠级边吊与微弧吊顶转角，暗藏 3000K 暖白发光灯槽，中央垂落一盏精致法式设计师造型艺术吊灯并搭配点亮的嵌入式防眩筒灯与洗墙射灯，边吊嵌入白色极窄线性空调出风口',
    featureWallZh:
      '温润奶白法式极细石膏线框造型背景墙与微弧门洞收口，搭配壁炉感造型悬空地台或精致拉丝铜边护墙，内置柔和暖光灯带',
  },
  {
    id: 'wabi_sabi',
    label: '日式侘寂',
    enName: 'WABI-SABI',
    subtitle: '微水泥肌理 · 原木藤编 · 克制留白',
    materialSpec: '手工灰泥艺术漆 / 哑光微水泥地 / 原木胡桃定制柜 / 哑光黑铁艺',
    swatch: ['#DDD4C5', '#A99984', '#5A4D3E'],
    promptZh:
      '日式侘寂商业级精装风格，手工微水泥与莱姆石艺术漆自然肌理，温润胡桃木与原木定制柜体，亚麻透光窗纱与棉麻织物，自然陶艺与枯枝禅意',
    promptEn:
      'Commercial Japanese Wabi-Sabi luxury interior, hand-troweled limewash and travertine plaster textures, warm aged timber millwork, sheer linen drapery, organic ceramic decor',
    floorplan2dPaletteEn:
      'Matte warm travertine microcement flooring in common areas, natural warm aged timber planks in bedrooms, unbleached linen and earthy taupe seating, walnut wood millwork, serene organic beige-sand color palette',
    ceilingPromptZh:
      '微弧过渡叠级悬浮吊顶，内嵌柔和亮起的 3000K 暖白洗墙反光灯槽，搭配点亮的深杯防眩射灯与一盏手工宣纸/布艺侘寂造型主吊灯，边吊暗藏极窄线性空调风口',
    featureWallZh:
      '手工批刮莱姆石/微水泥肌理背景墙拼接温润原木饰面板，嵌入柔和暗藏竖向暖光灯槽与低矮实木悬空地台',
  },
  {
    id: 'new_chinese',
    label: '东方新中式',
    enName: 'NEW CHINESE ZEN',
    subtitle: '温润黑胡桃 · 禅意格栅 · 留白水墨',
    materialSpec: '宣纸米白墙漆 / 暖灰柔光砖 / 黑胡桃木饰面定制柜 / 哑光古铜五金',
    swatch: ['#E9E2D4', '#7C5D44', '#2F2620'],
    promptZh:
      '当代东方新中式商业精装风格，温润黑胡桃木格栅与通顶定制护墙，宣纸暖白墙面与低饱和度青灰棉麻布艺，拉丝古铜金属细节与水墨东方意境',
    promptEn:
      'Commercial contemporary New Chinese luxury interior, black walnut wood slats and bespoke millwork, warm off-white walls, muted celadon linen textiles, matte antique bronze trim',
    floorplan2dPaletteEn:
      'Warm light-cream polished stone tile in living/dining, rich dark walnut wood flooring in bedrooms, muted celadon and warm gray linen seating, black walnut wood dining table and cabinetry, subtle zen courtyard stone accents',
    ceilingPromptZh:
      '规整叠级直线吊顶镶嵌极细哑光古铜与黑胡桃木装饰线条，暗藏 3000K 暖白反光灯槽明显亮起，中央搭配当代东方禅意金属/宣纸造型吊灯，四周点亮防眩洗墙射灯与极窄空调出风口',
    featureWallZh:
      '淡雅水墨纹理天然奢石岩板居中，两侧对称拼接黑胡桃木竖向格栅与古铜嵌条，内藏 3000K 暖光灯带，下方配低矮黑胡桃实木悬空电视柜',
  },
  {
    id: 'italian_luxury',
    label: '意式轻奢',
    enName: 'ITALIAN QUIET LUXURY',
    subtitle: '奢石肌理 · 烟熏木饰面 · 拉丝古铜',
    materialSpec: '暖灰艺术漆 / 大规格柔光石纹砖 / 烟熏橡木与长虹玻璃柜 / 拉丝古铜',
    swatch: ['#DDD8D0', '#6E5A4B', '#23201E'],
    promptZh:
      '意式现代轻奢商业豪宅风格，天然纹理大理石/岩板背景墙，深邃烟熏橡木护墙板与铝框玻璃展示柜，意式头层真皮与绒面家具，拉丝古铜金属线条点缀',
    promptEn:
      'Commercial Italian quiet luxury residence interior, natural vein sintered stone feature wall, smoked oak paneling, bronze-framed glass display cabinetry, supple Italian leather seating',
    floorplan2dPaletteEn:
      'Large-format warm gray veined marble tile in living/dining/kitchen, smoked dark-oak wood planks in bedrooms, cognac and charcoal Italian leather seating, dark bronze-tinted stone countertops and smoked oak millwork',
    ceilingPromptZh:
      '层次分明的悬浮叠级吊顶嵌极细拉丝古铜金属收边，四周暗藏 3000K 暖白灯带明显亮起，搭配意式极简设计师造型吊灯、点亮的嵌入式深杯洗墙射灯（墙面呈清晰光弧）与极窄黑框空调出风口',
    featureWallZh:
      '大规格天然纹理奢石岩板背景墙拼接烟熏橡木护墙板与内置暖光层板灯的茶色玻璃展示柜，嵌入竖向 3000K 灯带与大理石悬空地台',
  },
  {
    id: 'nordic_wood',
    label: '北欧原木',
    enName: 'NORDIC WARM WOOD',
    subtitle: '明亮通透 · 樱桃木白橡 · 治愈绿植',
    materialSpec: '暖白乳胶漆 / 浅原木地板 / 白橡与樱桃木定制柜 / 哑光白与原木拉手',
    swatch: ['#F3EFE8', '#C9A47A', '#6A7B64'],
    promptZh:
      '北欧原木治愈商业精装风，干净暖白墙面搭配温润白橡木/樱桃木家具，通透亚麻窗帘、质感编织地毯与生机绿植点缀，明亮松弛的高级居住氛围',
    promptEn:
      'Commercial Scandinavian warm wood residential interior, crisp warm-white walls paired with natural white oak and cherry wood furniture, tactile wool rug, airy linen curtains, lush indoor greenery',
    floorplan2dPaletteEn:
      'Bright natural white-oak wood flooring throughout living and bedrooms, light matte gray hexagonal/square tiles in kitchen and bath, warm oatmeal fabric sofa, woven cream rugs, natural cherry and oak dining furniture, fresh indoor potted greenery accents',
    ceilingPromptZh:
      '简洁利落的双眼皮边吊与叠级空调边吊，内藏柔和亮起的 3000K 暖白反光灯槽，顶面清晰点缀一盏温馨北欧设计师造型吊灯与成排嵌入式防眩筒灯，边吊嵌入白色极窄空调出风口',
    featureWallZh:
      '干净暖白墙面拼接浅原木竖向半高护墙与悬浮实木地台柜，一侧衔接原木与暖白拼色通顶收纳书柜（开放格内置暖光灯带）',
  },
];

export interface BuildSlotRenderPromptInput {
  document: BimDocument;
  proposal: DesignProposal;
  slot: FixedSpaceSlot;
  styleId: RenderStyleId;
  hasClayBase: boolean;
  /** True for Stage 2 spaces carrying Stage 1 master anchor render as silent style/material anchor */
  hasLivingStyleAnchor: boolean;
  /** Label of the Stage 1 anchor space (defaults to '客厅', adapts if floorplan has no living room) */
  anchorSlotLabel?: string;
}

function buildRoomStagingCue(
  slotId: FixedRenderSlotId,
  style: RenderStylePreset,
  hasTvUnit: boolean
): string {
  switch (slotId) {
    case 'living':
      return [
        hasTvUnit
          ? `电视背景墙深度精装：${style.featureWallZh}，墙面中央壁挂一台超薄极窄黑框 75 寸 4K OLED 智能电视（玻璃屏幕带微弱真实反光，显示低饱和度艺术风景画屏），下方悬空地台柜配极简条形音响与精致摆件`
          : `客厅主背景墙深度精装：${style.featureWallZh}`,
        '高定软装陈设：饱满蓬松的弧形模块化布艺/真皮沙发带自然坐垫褶皱、多层抱枕与羊绒搭毯，地面铺设大尺寸肌理编织地毯，设计师石材实木组合茶几陈设陶瓷花器、鲜切绿枝与画册，沙发墙挂大幅肌理装饰画，角落点缀大型室内绿植（马醉木或橄榄树）与设计师落地灯',
      ].join('；');
    case 'dining':
      return [
        '餐桌正上方垂落一盏精致的现代设计感线性艺术吊灯并亮起 3000K 暖光，餐边柜升级为免拉手通顶定制柜配开放水吧台、茶色玻璃门与内置 3000K 暖光层板灯，摆放咖啡机与精致器皿',
        '细腻倒角岩板或实木餐桌配人体工学质感餐椅，桌面陈设陶瓷花器、鲜切绿枝与托盘，墙面点缀大幅装饰画与柔和洗墙光晕',
      ].join('；');
    case 'master_bedroom':
      return [
        `床头背景墙精致硬装：${style.featureWallZh}，床头暗藏 3000K 暖光灯带亮起，两侧垂落极简小吊灯或精致台灯`,
        '柔软饱满的高支棉麻浅色系床品、多层枕头与搭毯，通顶免拉手定制衣柜配长拉手与玻璃展示格，地面配床边长绒地毯，窗边配透光白纱帘与垂坠遮光帘',
      ].join('；');
    case 'secondary_bedroom':
      return [
        '通顶免拉手定制衣柜与悬浮书桌严丝合缝，书桌上方开放格内置 3000K 暖光层板灯并配护眼台灯',
        '卧床铺设柔软饱满的高支棉麻床品与搭毯，书桌摆放笔记本、小盆栽与精装书，搭配布艺单椅、床边编织地毯与透光亚麻纱帘',
      ].join('；');
    case 'bathroom':
      return [
        '防水石膏板吊顶内嵌点亮的防雾防眩射灯与暗藏 3500K 暖白灯槽，镜柜升级为自带柔和背光光环的智能防雾镜，淋浴区采用极窄黑框超白玻璃隔断，壁龛内置暖光灯带',
        '墙地通铺大规格哑光柔光石纹砖，悬空岩板一体盆浴室柜配拉丝枪灰龙头与恒温花洒、陶瓷智能马桶，台面点缀香薰、洗手液与纯棉毛巾',
      ].join('；');
    default:
      return `主背景墙精细硬装（${style.featureWallZh}），升级为设计师定制家具，并充分填充窗帘、地毯、灯具、艺术挂画、踢脚线与大型室内绿植等商业软装细节`;
  }
}

/**
 * Builds a concise, high-density commercial interior-design rendering prompt calibrated for
 * Qwen-Image-Edit-2509 (~480-680 chars, safely within 512-token high-attention window):
 * locks ONLY spatial boundaries & 2-point perspective while front-loading stepped ceilings,
 * lit luminaires, OLED TV feature wall, and designer soft-furnishing synthesis.
 * Keeps all negative terms exclusively in negative_prompt to avoid concept leakage.
 */
export function buildSlotRenderPrompt(input: BuildSlotRenderPromptInput): string {
  const { slot, styleId, hasClayBase, hasLivingStyleAnchor } = input;
  const anchorLabel = input.anchorSlotLabel || '客厅';
  const style =
    RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];
  const ctx = slot.bimContext;

  const hasTvUnit =
    slot.slotId === 'living' ||
    ctx.furniture.some((fb) => fb.block_name.toUpperCase().includes('TV'));

  // Strip CAD dimension suffixes (e.g., "三人直排沙发 2400" -> "三人直排沙发")
  const stripDimSuffix = (text: string) =>
    text.replace(/\s*\d{3,4}(?:\s*[×xX*]\s*\d{2,4})?\s*/g, ' ').replace(/\s+/g, ' ').trim();

  const furnitureNames = Array.from(
    new Set(
      ctx.furniture.map((fb) => {
        const def = getBlockDefinition(fb.block_name);
        return stripDimSuffix(def?.label || fb.block_name);
      })
    )
  ).slice(0, 6);
  const furnitureList =
    furnitureNames.length > 0 ? furnitureNames.join('、') : `${slot.slotLabel}定制家具`;

  const windowDesc =
    ctx.windows.length > 0
      ? '极窄黑框通透景观窗配暗藏电动窗帘盒、双层自然垂坠透光白纱帘与布帘，窗外柔和树影天光'
      : '通透明亮的室内漫反射光感';

  const pavingLabel = ctx.pavingZone ? stripDimSuffix(ctx.pavingZone.material_label) : '';
  const pavingDesc = pavingLabel
    ? `地面通铺${pavingLabel}并带细腻肌理与柔和微反光`
    : slot.slotId === 'bathroom'
      ? '墙地通铺大规格哑光柔光石纹砖'
      : '地面通铺柔光大规格瓷砖或温润实木地板';

  const stagingCue = buildRoomStagingCue(slot.slotId, style, hasTvUnit);

  const lines: string[] = [
    hasClayBase
      ? `将此室内 3D 空间图渲染为商业室内设计公司竣工级精装效果图（Corona/V-Ray 写实渲染与《安邸 AD》实拍水准，16:9）。【结构与细节分工】仅保留原图房间格局、墙体边界、门窗洞口、水平两点透视与主要家具区域（${slot.slotLabel}，含${furnitureList}）；由你充分深化填充商业精装吊顶、真实点亮的顶面灯具、精致背景墙、设计师曲线家具与高定软装细节。`
      : `生成一张商业室内设计公司竣工级 16:9「${slot.slotLabel}」精装效果图（Corona/V-Ray 与《安邸 AD》实拍水准），含${furnitureList}，水平两点透视，垂直线横平竖直。`,
    `【显性商业级吊顶与点亮的顶面照明】${style.ceilingPromptZh}，所有顶灯与 3000K 灯槽清晰可见并真实点亮，投射温润洗墙光弧。`,
    `【核心立面与高定软装】${stagingCue}。`,
    `【${style.label}材质与光影】${style.label}商业精装主材：${style.materialSpec}；${pavingDesc}；${windowDesc}；补齐极窄隐形踢脚线与门套。${slot.lightingAuto.label}与 3000K 暖色顶灯冷暖交织，全局光照通透，AO 接触阴影细腻，24mm 移轴建筑实拍，8K 物理微纹理反射。`,
  ];

  if (hasLivingStyleAnchor) {
    lines.push(
      `【全屋风格统一】延续附带${anchorLabel}实景图的墙色、地材、木饰面与 3000K 灯光色温，空间格局与家具位置严格服从第一张结构图。`
    );
  }

  return lines.join('\n');
}

export interface BuildInpaintPromptParams {
  roomLabel: string;
  styleId: RenderStyleId;
  lightingLabel: string;
  instruction: string;
}

/**
 * Builds a strict localized-inpainting prompt for two-image multimodal editing:
 * - Image 1: Original clean 16:9 interior photograph.
 * - Image 2: Same photograph with a translucent bright-magenta region marking
 *            the ONLY editable area.
 */
export function buildInpaintPrompt({
  roomLabel,
  styleId,
  lightingLabel,
  instruction,
}: BuildInpaintPromptParams): string {
  const style = RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];

  const lines: string[] = [
    '你是一位顶级住宅室内建筑可视化精修大师（Architectural Digest 画册级后期精修水准）。请严格执行【局部重绘（Localized Inpainting）】任务，输出一张 16:9 高精度照片级写实室内实景图。',
    '',
    '【1. 附图角色定义（严格按顺序）】',
    '- 第一张附图：当前空间已定稿的原始 16:9 室内装修效果图（像素与光影锚点）。',
    '- 第二张附图：局部选区标注图。图中被【亮洋红色半透明色块与轮廓线】覆盖的区域，是本次唯一允许修改的目标区域。',
    '',
    '【2. 用户局部修改指令（仅作用于亮洋红色选区内）】',
    `- 目标空间：${roomLabel}（当前风格：${style.label} · 光线：${lightingLabel}）`,
    `- 具体修改要求：${instruction.trim()}`,
    '',
    '【3. 绝对不可违背的 BIM 建筑与像素锁定铁律】',
    '- 【选区外 100% 锁定】：除亮洋红色标注区域及其紧邻的自然接触阴影/反光过渡外，画面中其余所有墙体、门窗、吊顶、地板、未选中家具、相机视角、焦距与整体色温明暗必须与第一张附图保持 100% 完全一致，严禁擅自改动未选中区域。',
    '- 【透视与尺度严谨】：新生成的内容必须严格服从第一张附图的等高两点透视、空间比例与真实物理尺度，建筑垂直线横平竖直，地面与墙体接缝严丝合缝，无悬浮或穿模。',
    '- 【风格与光影融合】：新内容的材质质感（PBR 微反射、木纹/布艺/石材肌理）、色温、主光源方向与环境光遮蔽（AO）必须与第一张附图无缝衔接，严禁出现拼贴感或色差断层。',
    '- 【严禁残留标记】：最终输出必须是一张完全干净、自然的室内实景照片，绝对不允许残留任何洋红色色块、涂抹边缘、虚线框、文字、水印或 UI 元素。',
  ];

  return lines.join('\n');
}

export interface BuildCustomCameraRenderPromptParams {
  roomLabel: string;
  cameraLabel: string;
  styleId: RenderStyleId;
  fovDeg: number;
  hasLivingStyleAnchor: boolean;
  anchorSlotLabel?: string;
}

/**
 * Prompt builder for 3D free-camera locked clay snapshots so AI renders strictly preserve
 * the user's chosen 3D architectural perspective without geometry drift.
 */
export function buildCustomCameraRenderPrompt({
  roomLabel,
  cameraLabel,
  styleId,
  fovDeg,
  hasLivingStyleAnchor,
  anchorSlotLabel = '客厅',
}: BuildCustomCameraRenderPromptParams): string {
  const style = RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];
  const lines: string[] = [
    `将此 3D 自由机位白模底图渲染为商业室内设计公司竣工级 16:9 写实精装效果图（Corona/V-Ray 与《安邸 AD》实拍水准）。`,
    `【绝对不跑偏机位锁定】当前锁定视角：「${cameraLabel}」（所在空间：${roomLabel}，镜头广角 FOV ${Math.round(fovDeg)}°）。100% 严格保留白模中的相机透视角度、所有墙体转角、门窗洞口、结构梁位置、定制柜轮廓与主要家具占位，严禁擅自改动房间结构或位移大件体块。`,
    `【商业级吊顶与真实照明】${style.ceilingPromptZh}，所有嵌入式射灯与 3000K 暗藏灯槽自然点亮，呈现细腻柔和的全局漫反射与真实 AO 接触阴影。`,
    `【${style.label}精装主材与软装深化】${style.promptZh}；主材配置：${style.materialSpec}；在保持原始白模体块比例不变的前提下，赋予真实物理微纹理反射、精致软装织物与隐形踢脚线收口，8K 建筑摄影质感。`,
  ];
  if (hasLivingStyleAnchor) {
    lines.push(
      `【全屋风格串联锁】严格延续附带${anchorSlotLabel}主基准效果图的墙漆色调、木饰面纹理、地材反光与 3000K 暖光氛围，确保全屋多视角风格 100% 统一。`
    );
  }
  return lines.join('\n');
}
