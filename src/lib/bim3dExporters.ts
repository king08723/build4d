import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function isObjectChainVisible(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

/**
 * Clones visible meshes inside exportGroup without LineSegments ink edges
 * so GLB/OBJ exports contain pure watertight solid geometry.
 */
function buildCleanMeshExportClone(sourceRoot: THREE.Group): THREE.Group {
  sourceRoot.updateMatrixWorld(true);
  const cleanRoot = new THREE.Group();
  cleanRoot.name = sourceRoot.name || 'BIM_MODEL';

  const layerBuckets = new Map<string, THREE.Group>();
  sourceRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData?.isEdgeLine) return;
    if (!isObjectChainVisible(obj)) return;

    const layerName = String(obj.userData?.bimLayer || '00_BIM_MISC');
    let bucket = layerBuckets.get(layerName);
    if (!bucket) {
      bucket = new THREE.Group();
      bucket.name = layerName;
      layerBuckets.set(layerName, bucket);
      cleanRoot.add(bucket);
    }

    const cloned = new THREE.Mesh(obj.geometry, obj.material);
    cloned.name = obj.name || layerName;
    cloned.applyMatrix4(obj.matrixWorld);
    bucket.add(cloned);
  });

  return cleanRoot;
}

export async function exportBim3dToGlb(exportGroup: THREE.Group, baseName: string): Promise<void> {
  const cleanGroup = buildCleanMeshExportClone(exportGroup);
  const exporter = new GLTFExporter();
  const result = await exporter.parseAsync(cleanGroup, {
    binary: true,
    onlyVisible: true,
  });
  if (result instanceof ArrayBuffer) {
    triggerDownload(new Blob([result], { type: 'model/gltf-binary' }), `${baseName}.glb`);
  } else {
    triggerDownload(
      new Blob([JSON.stringify(result, null, 2)], { type: 'model/gltf+json' }),
      `${baseName}.gltf`
    );
  }
}

export function exportBim3dToObj(exportGroup: THREE.Group, baseName: string): void {
  const cleanGroup = buildCleanMeshExportClone(exportGroup);
  const exporter = new OBJExporter();
  const objText = exporter.parse(cleanGroup);
  triggerDownload(new Blob([objText], { type: 'text/plain;charset=utf-8' }), `${baseName}.obj`);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeXmlId(str: string): string {
  return str.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Generates a COLLADA 1.4.1 (.dae) XML string in exact millimeter units and Z_UP axis
 * for zero-error import into SketchUp (File -> Import -> COLLADA).
 * Three.js (X, Y, Z) in meters -> SketchUp (X*1000, -Z*1000, Y*1000) in mm.
 */
export function buildSketchUpDaeString(exportGroup: THREE.Group, projectName = 'TugouBIM'): string {
  exportGroup.updateMatrixWorld(true);

  const buckets = new Map<
    string,
    {
      positions: number[];
      normals: number[];
      indices: number[];
    }
  >();

  const vPos = new THREE.Vector3();
  const vNorm = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  exportGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData?.isEdgeLine) return;
    if (!isObjectChainVisible(obj)) return;

    const geo = obj.geometry as THREE.BufferGeometry;
    const posAttr = geo.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;
    const normAttr = geo.getAttribute('normal');
    const indexAttr = geo.getIndex();

    const layerName = String(obj.userData?.bimLayer || '00_BIM_MISC');
    let bucket = buckets.get(layerName);
    if (!bucket) {
      bucket = { positions: [], normals: [], indices: [] };
      buckets.set(layerName, bucket);
    }

    const baseVertexIndex = bucket.positions.length / 3;
    normalMat.getNormalMatrix(obj.matrixWorld);

    for (let i = 0; i < posAttr.count; i++) {
      vPos.fromBufferAttribute(posAttr, i).applyMatrix4(obj.matrixWorld);
      // Convert meters Y_UP -> millimeters Z_UP (North = +Y in SketchUp -> -Z in Three.js)
      bucket.positions.push(
        Number((vPos.x * 1000).toFixed(2)),
        Number((-vPos.z * 1000).toFixed(2)),
        Number((vPos.y * 1000).toFixed(2))
      );

      if (normAttr) {
        vNorm.fromBufferAttribute(normAttr, i).applyMatrix3(normalMat).normalize();
        bucket.normals.push(
          Number(vNorm.x.toFixed(4)),
          Number((-vNorm.z).toFixed(4)),
          Number(vNorm.y.toFixed(4))
        );
      } else {
        bucket.normals.push(0, 0, 1);
      }
    }

    if (indexAttr) {
      for (let i = 0; i < indexAttr.count; i++) {
        bucket.indices.push(baseVertexIndex + indexAttr.getX(i));
      }
    } else {
      for (let i = 0; i < posAttr.count; i++) {
        bucket.indices.push(baseVertexIndex + i);
      }
    }
  });

  const geometriesXml: string[] = [];
  const nodesXml: string[] = [];
  const materialsXml: string[] = [];
  const effectsXml: string[] = [];

  const layerColorHex: Record<string, string> = {
    '01_WALL_LOAD': '0.92 0.92 0.90 1',
    '02_WALL_ORIG': '0.96 0.96 0.95 1',
    '04_WALL_NEW': '0.95 0.88 0.86 1',
    '05_BEAM_MEP': '0.86 0.84 0.88 1',
    '06_DOOR_WIN': '0.78 0.86 0.82 1',
    '07_FURN_FIXED': '0.88 0.91 0.96 1',
    '08_FURN_MOVE': '0.90 0.92 0.95 1',
    '10_MEP_ELEC': '0.98 0.55 0.20 1',
    '11_MEP_PLUMB': '0.15 0.65 0.92 1',
    '12_CEILING_GEO': '0.99 0.99 0.99 1',
    '14_FLOOR_PAVE': '0.91 0.93 0.95 1',
  };

  for (const [layerName, data] of buckets.entries()) {
    if (data.indices.length < 3) continue;
    const id = sanitizeXmlId(layerName);
    const triCount = Math.floor(data.indices.length / 3);
    const pArray = data.positions.join(' ');
    const nArray = data.normals.join(' ');
    const pIdx: number[] = [];
    for (let i = 0; i < triCount * 3; i++) {
      const idx = data.indices[i];
      pIdx.push(idx, idx);
    }

    const rgba = layerColorHex[layerName] || '0.94 0.94 0.94 1';
    effectsXml.push(`
    <effect id="eff_${id}">
      <profile_COMMON>
        <technique sid="common">
          <lambert>
            <diffuse><color>${rgba}</color></diffuse>
          </lambert>
        </technique>
      </profile_COMMON>
    </effect>`);

    materialsXml.push(`
    <material id="mat_${id}" name="${escapeXml(layerName)}">
      <instance_effect url="#eff_${id}"/>
    </material>`);

    geometriesXml.push(`
    <geometry id="geo_${id}" name="${escapeXml(layerName)}">
      <mesh>
        <source id="pos_${id}">
          <float_array id="pos_arr_${id}" count="${data.positions.length}">${pArray}</float_array>
          <technique_common>
            <accessor source="#pos_arr_${id}" count="${data.positions.length / 3}" stride="3">
              <param name="X" type="float"/>
              <param name="Y" type="float"/>
              <param name="Z" type="float"/>
            </accessor>
          </technique_common>
        </source>
        <source id="norm_${id}">
          <float_array id="norm_arr_${id}" count="${data.normals.length}">${nArray}</float_array>
          <technique_common>
            <accessor source="#norm_arr_${id}" count="${data.normals.length / 3}" stride="3">
              <param name="X" type="float"/>
              <param name="Y" type="float"/>
              <param name="Z" type="float"/>
            </accessor>
          </technique_common>
        </source>
        <vertices id="verts_${id}">
          <input semantic="POSITION" source="#pos_${id}"/>
        </vertices>
        <triangles material="mat_${id}" count="${triCount}">
          <input semantic="VERTEX" source="#verts_${id}" offset="0"/>
          <input semantic="NORMAL" source="#norm_${id}" offset="1"/>
          <p>${pIdx.join(' ')}</p>
        </triangles>
      </mesh>
    </geometry>`);

    nodesXml.push(`
      <node id="node_${id}" name="${escapeXml(layerName)}" type="NODE">
        <instance_geometry url="#geo_${id}">
          <bind_material>
            <technique_common>
              <instance_material symbol="mat_${id}" target="#mat_${id}"/>
            </technique_common>
          </bind_material>
        </instance_geometry>
      </node>`);
  }

  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/08/COLLADASchema" version="1.4.1">
  <asset>
    <contributor>
      <author>Tugou CAD BIM 3D</author>
      <authoring_tool>${escapeXml(projectName)}</authoring_tool>
    </contributor>
    <created>${new Date().toISOString()}</created>
    <modified>${new Date().toISOString()}</modified>
    <unit name="millimeter" meter="0.001"/>
    <up_axis>Z_UP</up_axis>
  </asset>
  <library_effects>${effectsXml.join('')}
  </library_effects>
  <library_materials>${materialsXml.join('')}
  </library_materials>
  <library_geometries>${geometriesXml.join('')}
  </library_geometries>
  <library_visual_scenes>
    <visual_scene id="Scene" name="${escapeXml(projectName)}">${nodesXml.join('')}
    </visual_scene>
  </library_visual_scenes>
  <scene>
    <instance_visual_scene url="#Scene"/>
  </scene>
</COLLADA>`;
}

export function exportBim3dToSketchUpDae(exportGroup: THREE.Group, baseName: string): void {
  const xml = buildSketchUpDaeString(exportGroup, baseName);
  triggerDownload(new Blob([xml], { type: 'model/vnd.collada+xml;charset=utf-8' }), `${baseName}_SketchUp.dae`);
}

export function downloadSketchUpHelperRuby(projectName: string): void {
  const rb = `# encoding: UTF-8
# ==============================================================================
# 图构 CAD -> SketchUp 自动建图层(Tag)与标准审图场景脚本
# 使用方法：
#   1. 在 SketchUp 中执行「文件 -> 导入」，选择 *_SketchUp.dae（单位选毫米）
#   2. 打开「窗口 -> Ruby 控制台」，将本文件内容粘贴并回车运行
# ==============================================================================
model = Sketchup.active_model
model.start_operation("图构 CAD BIM 图层整理", true)

layers = model.layers
bim_tags = %w[
  01_WALL_LOAD 02_WALL_ORIG 04_WALL_NEW 05_BEAM_MEP
  06_DOOR_WIN 07_FURN_FIXED 08_FURN_MOVE
  10_MEP_ELEC 11_MEP_PLUMB 12_CEILING_GEO 14_FLOOR_PAVE
]
bim_tags.each { |tag_name| layers.add(tag_name) }

assign_tags = lambda do |entities|
  entities.each do |ent|
    next unless ent.is_a?(Sketchup::Group) || ent.is_a?(Sketchup::ComponentInstance)
    name = ent.respond_to?(:name) && !ent.name.empty? ? ent.name : (ent.respond_to?(:definition) ? ent.definition.name : "")
    matched = bim_tags.find { |t| name.include?(t) }
    ent.layer = layers[matched] if matched
    if ent.respond_to?(:entities)
      assign_tags.call(ent.entities)
    elsif ent.respond_to?(:definition)
      assign_tags.call(ent.definition.entities)
    end
  end
end

assign_tags.call(model.active_entities)

# 设置建筑素白模隐藏线/消隐风格并生成鸟瞰场景
ro = model.rendering_options
ro["RenderMode"] = 2
ro["DrawSilhouettes"] = true
ro["EdgeColorMode"] = 0

pages = model.pages
cam = model.active_view.camera
bb = model.bounds
center = bb.center
diag = [bb.diagonal, 6000.mm].max

views = [
  ["01_透视鸟瞰", Geom::Point3d.new(center.x + diag * 0.65, center.y - diag * 0.65, center.z + diag * 0.55), true],
  ["02_平面俯视", Geom::Point3d.new(center.x, center.y, center.z + diag), false],
  ["03_南向立面", Geom::Point3d.new(center.x, center.y - diag, center.z + 1400.mm), false],
  ["04_北向立面", Geom::Point3d.new(center.x, center.y + diag, center.z + 1400.mm), false]
]

views.each do |title, eye, persp|
  cam.set(eye, center, persp ? Z_AXIS : (eye.z > center.z + 3000.mm ? Y_AXIS : Z_AXIS))
  cam.perspective = persp
  model.active_view.zoom_extents
  pages.add(title)
end

model.commit_operation
UI.messagebox("已完成「${projectName}」BIM 图层归类与审图场景创建！")
`;
  triggerDownload(new Blob([rb], { type: 'text/plain;charset=utf-8' }), `${projectName}_SketchUp_Tags.rb`);
}

export function captureViewportPng(canvas: HTMLCanvasElement, baseName: string): void {
  const dataUrl = canvas.toDataURL('image/png');
  const a = window.document.createElement('a');
  a.href = dataUrl;
  a.download = `${baseName}_3D白模.png`;
  a.click();
}
