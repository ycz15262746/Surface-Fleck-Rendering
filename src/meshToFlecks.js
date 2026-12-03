import * as THREE from 'three';
import { createGpuSkinnedFleckMaterial } from './shaders.js';

// Precomputed exact sRGB [0..255] -> Linear [0..1] lookup table for fast linear-space area averaging
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? (c / 12.92) : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Read a Three.js texture into CPU pixel bytes once during conversion so we can sample crisp colors at any UV
function extractTexturePixels(tex) {
  if (!tex || !tex.image) return null;
  const img = tex.image;
  const w = img.width || img.naturalWidth;
  const h = img.height || img.naturalHeight;
  if (!w || !h) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return { data, w, h, flipY: tex.flipY !== false };
  } catch {
    return null;
  }
}

// Physical UV-footprint linear-space texture sampling with 4 modes:
//   'point'   : single center texel (baseline, best for crisp eye/lash details)
//   'mean'    : linear-space average across the fleck's actual UV coverage disk
//   'trimmed' : linear-space trimmed mean dropping darkest 25% outlier pixels (removes 1-2px black anime ink lines!)
//   'median'  : luminance-sorted median sample across the fleck's UV coverage disk
const _sampleBufR = new Float32Array(25);
const _sampleBufG = new Float32Array(25);
const _sampleBufB = new Float32Array(25);
const _sampleBufL = new Float32Array(25);
const _sampleOrder = new Int32Array(25);

function sampleTextureColor(texInfo, u, v, targetColor, mode = 'point', radiusTexels = 0) {
  if (!texInfo) return false;
  const { data, w, h, flipY } = texInfo;
  const fu = ((u % 1) + 1) % 1;
  const fv = ((v % 1) + 1) % 1;
  const cx = Math.min(w - 1, Math.floor(fu * w));
  const cy = Math.min(h - 1, Math.floor((flipY ? (1 - fv) : fv) * h));
  const cIdx = (cy * w + cx) * 4;
  if (data[cIdx + 3] < 128) return false; // transparent pixel -> skip

  if (mode === 'point' || radiusTexels < 0.85) {
    targetColor.setRGB(
      SRGB_TO_LINEAR[data[cIdx]],
      SRGB_TO_LINEAR[data[cIdx + 1]],
      SRGB_TO_LINEAR[data[cIdx + 2]]
    );
    return true;
  }

  const gridHalf = radiusTexels >= 2.2 ? 2 : 1;
  const step = radiusTexels / gridHalf;
  let count = 0;

  for (let dy = -gridHalf; dy <= gridHalf; dy++) {
    for (let dx = -gridHalf; dx <= gridHalf; dx++) {
      if (gridHalf === 2 && (dx * dx + dy * dy) > 5) continue;
      const px = Math.max(0, Math.min(w - 1, Math.round(cx + dx * step)));
      const py = Math.max(0, Math.min(h - 1, Math.round(cy + dy * step)));
      const idx = (py * w + px) * 4;
      if (data[idx + 3] < 128) continue;
      const lr = SRGB_TO_LINEAR[data[idx]];
      const lg = SRGB_TO_LINEAR[data[idx + 1]];
      const lb = SRGB_TO_LINEAR[data[idx + 2]];
      _sampleBufR[count] = lr;
      _sampleBufG[count] = lg;
      _sampleBufB[count] = lb;
      _sampleBufL[count] = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      _sampleOrder[count] = count;
      count++;
    }
  }

  if (count === 0) return false;

  if (mode === 'mean' || count < 3) {
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < count; i++) { sr += _sampleBufR[i]; sg += _sampleBufG[i]; sb += _sampleBufB[i]; }
    targetColor.setRGB(sr / count, sg / count, sb / count);
    return true;
  }

  for (let i = 1; i < count; i++) {
    const key = _sampleOrder[i];
    const kl = _sampleBufL[key];
    let j = i - 1;
    while (j >= 0 && _sampleBufL[_sampleOrder[j]] > kl) {
      _sampleOrder[j + 1] = _sampleOrder[j];
      j--;
    }
    _sampleOrder[j + 1] = key;
  }

  if (mode === 'median') {
    const mid = count >> 1;
    if (count >= 5) {
      const i0 = _sampleOrder[mid - 1], i1 = _sampleOrder[mid], i2 = _sampleOrder[mid + 1];
      targetColor.setRGB(
        (_sampleBufR[i0] + _sampleBufR[i1] + _sampleBufR[i2]) / 3,
        (_sampleBufG[i0] + _sampleBufG[i1] + _sampleBufG[i2]) / 3,
        (_sampleBufB[i0] + _sampleBufB[i1] + _sampleBufB[i2]) / 3
      );
    } else {
      const m = _sampleOrder[mid];
      targetColor.setRGB(_sampleBufR[m], _sampleBufG[m], _sampleBufB[m]);
    }
    return true;
  }

  const dropDark = Math.max(1, Math.floor(count * 0.25));
  let sr = 0, sg = 0, sb = 0, kept = 0;
  for (let i = dropDark; i < count; i++) {
    const idx = _sampleOrder[i];
    sr += _sampleBufR[idx];
    sg += _sampleBufG[idx];
    sb += _sampleBufB[idx];
    kept++;
  }
  targetColor.setRGB(sr / kept, sg / kept, sb / kept);
  return true;
}

export function getDefaultPartColorMode(partName) {
  if (/face|eye|mouth|expr|pupil|blush/i.test(partName)) return 'point';
  if (/hair|bang|pony/i.test(partName)) return 'mean';
  return 'trimmed';
}

// Exact analytic closest point on 3D triangle (a, b, c) -> writes barycentric (w0, w1, w2) and point outPt, returns distSq
const _ab = new THREE.Vector3(), _ac = new THREE.Vector3(), _ap = new THREE.Vector3();
const _bp = new THREE.Vector3(), _cp = new THREE.Vector3();
function closestPointOnTriangle(p, a, b, c, outPt, outBary) {
  _ab.subVectors(b, a);
  _ac.subVectors(c, a);
  _ap.subVectors(p, a);
  const d1 = _ab.dot(_ap);
  const d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) {
    outPt.copy(a);
    outBary[0] = 1; outBary[1] = 0; outBary[2] = 0;
    return p.distanceToSquared(a);
  }
  _bp.subVectors(p, b);
  const d3 = _ab.dot(_bp);
  const d4 = _ac.dot(_bp);
  if (d3 >= 0 && d4 <= d3) {
    outPt.copy(b);
    outBary[0] = 0; outBary[1] = 1; outBary[2] = 0;
    return p.distanceToSquared(b);
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    outPt.copy(a).addScaledVector(_ab, v);
    outBary[0] = 1 - v; outBary[1] = v; outBary[2] = 0;
    return p.distanceToSquared(outPt);
  }
  _cp.subVectors(p, c);
  const d5 = _ab.dot(_cp);
  const d6 = _ac.dot(_cp);
  if (d6 >= 0 && d5 <= d6) {
    outPt.copy(c);
    outBary[0] = 0; outBary[1] = 0; outBary[2] = 1;
    return p.distanceToSquared(c);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    outPt.copy(a).addScaledVector(_ac, w);
    outBary[0] = 1 - w; outBary[1] = 0; outBary[2] = w;
    return p.distanceToSquared(outPt);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    outPt.copy(b).addScaledVector(_cp.subVectors(c, b), w);
    outBary[0] = 0; outBary[1] = 1 - w; outBary[2] = w;
    return p.distanceToSquared(outPt);
  }
  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  outPt.copy(a).addScaledVector(_ab, v).addScaledVector(_ac, w);
  outBary[0] = 1 - v - w; outBary[1] = v; outBary[2] = w;
  return p.distanceToSquared(outPt);
}

// NODE A CLEAN CONVERTER: Universal 3D Model -> Uniform Poisson-Disk GPU-Skinned Pixel Flecks
export function convertModelToFleckSystem(rootObject, options = {}) {
  const tStart = performance.now();
  const spacing = Math.max(0.005, options.spacing ?? 0.008);
  const faceDensityMult = Math.max(1.0, Math.min(3.0, options.faceDensityMult ?? 1.0));
  const smoothRadiusMult = options.smoothRadiusMult ?? 2.4;
  const excludedNames = options.excludedNames ?? new Set();
  const partColorModes = options.partColorModes ?? new Map();
  const skipInnerLining = options.skipInnerLining !== false;
  const sharedUniforms = options.sharedUniforms;
  // Auto-scalable safety ceiling so fine spacing (e.g. 0.005) never truncates body sampling prematurely
  const maxFlecks = options.maxFlecks ?? 240000;

  rootObject.updateMatrixWorld(true);

  const rootInv = new THREE.Matrix4().copy(rootObject.matrixWorld).invert();

  const boneSlots = [];
  const skinnedSlotBase = new Map();
  const meshEntries = [];
  const partList = [];

  let partAutoIdx = 0;
  let skippedInnerLiningTris = 0;
  rootObject.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const partName = obj.name || `Part_${++partAutoIdx}`;
    const isInnerLining = /_InnerLining$/i.test(partName);
    if (isInnerLining && skipInnerLining) {
      obj.visible = false;
      const g = obj.geometry;
      skippedInnerLiningTris += g.index ? Math.floor(g.index.count / 3) : Math.floor((g.attributes.position?.count || 0) / 3);
      return;
    }

    const autoExcluded = /face|eye|mouth|expr|pupil|blush/i.test(partName);
    const colorMode = partColorModes.get(partName) || getDefaultPartColorMode(partName);
    partList.push({ name: partName, mesh: obj, autoExcluded, isInnerLining, colorMode });

    if (excludedNames.has(partName)) {
      obj.visible = true;
      return;
    }

    obj.visible = false;

    const geo = obj.geometry;
    const posAttr = geo.attributes.position;
    if (!posAttr || posAttr.count < 3) return;
    if (!geo.attributes.normal) geo.computeVertexNormals();

    let slotStart = 0;
    let isSkinned = false;
    if (obj.isSkinnedMesh && obj.skeleton && obj.skeleton.bones.length > 0 && geo.attributes.skinIndex && geo.attributes.skinWeight) {
      isSkinned = true;
      slotStart = boneSlots.length;
      skinnedSlotBase.set(obj, slotStart);
      const skel = obj.skeleton;
      for (let b = 0; b < skel.bones.length; b++) {
        boneSlots.push({
          type: 'skinned',
          mesh: obj,
          bone: skel.bones[b],
          inverse: skel.boneInverses[b],
        });
      }
    } else {
      slotStart = boneSlots.length;
      boneSlots.push({ type: 'rigid', mesh: obj });
    }

    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const texInfo = mat && mat.map ? extractTexturePixels(mat.map) : null;
    const matColor = (mat && mat.color) ? mat.color.clone() : new THREE.Color(0xcccccc);
    if (mat && mat.uniforms && mat.uniforms.uBaseColor && mat.uniforms.uBaseColor.value) {
      matColor.copy(mat.uniforms.uBaseColor.value);
    }

    const localToRoot = new THREE.Matrix4().multiplyMatrices(rootInv, obj.matrixWorld);
    const normToRoot = new THREE.Matrix3().getNormalMatrix(localToRoot);
    const hasMorphs = Boolean(
      geo.morphAttributes &&
      geo.morphAttributes.position &&
      geo.morphAttributes.position.length > 0 &&
      obj.morphTargetInfluences &&
      obj.morphTargetInfluences.length > 0
    );
    const isFacePart = /face|eye|mouth/i.test(partName);
    const isHairPart = /hair|bang|pony/i.test(partName);

    meshEntries.push({
      mesh: obj,
      name: partName,
      geo,
      isSkinned,
      hasMorphs,
      isFacePart,
      isHairPart,
      isInnerLining,
      colorMode,
      slotStart,
      texInfo,
      matColor,
      patternTag: obj.userData.patternTag || null,
      localToRoot,
      normToRoot,
    });
  });

  let rng = 2718281;
  const rand = () => {
    rng = (rng * 16807) % 2147483647;
    return (rng - 1) / 2147483646;
  };

  const accepted = [];
  const pLocal = new THREE.Vector3(), nLocal = new THREE.Vector3();
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), cr = new THREE.Vector3();
  const n0 = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3();
  const pRoot = new THREE.Vector3(), nRoot = new THREE.Vector3();
  const tmpCol = new THREE.Color();
  const bindNormMat = new THREE.Matrix3();

  const smoothCellSize = spacing;
  const smoothInvCell = 1.0 / smoothCellSize;
  const globalHash = new Map();
  const keyOf = (ix, iy, iz) => ((ix + 512) * 1048576) + ((iy + 512) * 1024) + (iz + 512);

  function samplePass(entriesSubset, passSpacing, fleckScale, passMaxFlecks) {
    if (entriesSubset.length === 0) return;

    const triTable = [];
    let totalArea = 0;
    for (const entry of entriesSubset) {
      const pos = entry.geo.attributes.position;
      const uv = entry.geo.attributes.uv;
      const idx = entry.geo.index;
      const texScale = entry.texInfo ? Math.sqrt(entry.texInfo.w * entry.texInfo.h) : 0;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        v0.fromBufferAttribute(pos, i0).applyMatrix4(entry.localToRoot);
        v1.fromBufferAttribute(pos, i1).applyMatrix4(entry.localToRoot);
        v2.fromBufferAttribute(pos, i2).applyMatrix4(entry.localToRoot);
        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        const area = cr.crossVectors(e1, e2).length() * 0.5;
        if (area > 1e-8) {
          let radTexels = 0;
          if (uv && texScale > 0) {
            const du1 = uv.getX(i1) - uv.getX(i0), dv1 = uv.getY(i1) - uv.getY(i0);
            const du2 = uv.getX(i2) - uv.getX(i0), dv2 = uv.getY(i2) - uv.getY(i0);
            const uvArea = 0.5 * Math.abs(du1 * dv2 - dv1 * du2);
            const uvPerMeter = Math.sqrt(uvArea / area);
            radTexels = Math.min(14.0, 0.5 * passSpacing * uvPerMeter * texScale);
          }
          totalArea += area;
          const fn = cr.clone().normalize();
          const maxEdge = Math.max(e1.length(), e2.length(), v1.distanceTo(v2));
          triTable.push({
            entry, i0, i1, i2, radTexels, cdf: totalArea,
            v0r: v0.clone(), v1r: v1.clone(), v2r: v2.clone(),
            fnx: fn.x, fny: fn.y, fnz: fn.z,
            maxEdge,
          });
        }
      }
    }
    if (triTable.length === 0 || totalArea <= 0) return;

    function pickTri(u) {
      const target = u * totalArea;
      let lo = 0, hi = triTable.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (triTable[mid].cdf < target) lo = mid + 1;
        else hi = mid;
      }
      return triTable[lo];
    }

    const expectedCount = Math.min(passMaxFlecks, Math.max(80, Math.ceil(totalArea / (passSpacing * passSpacing * 0.65))));
    const candidateCount = Math.min(expectedCount * 14, 720000);

    const cellSize = passSpacing;
    const invCell = 1.0 / cellSize;
    const minDistSq = passSpacing * passSpacing;
    const hashGrid = new Map();
    const sameBoneLayerThresh = passSpacing * 0.24;
    const diffBoneLayerThresh = passSpacing * 0.16;

    function isSameLayerConflict(px, py, pz, entry, nx, ny, nz, domBone, p, distSqLimit) {
      if (p.entry !== entry) return false;
      const ex = px - p.rootPos.x;
      const ey = py - p.rootPos.y;
      const ez = pz - p.rootPos.z;
      const dSq = ex * ex + ey * ey + ez * ez;
      if (dSq >= distSqLimit) return false;
      const dotN = nx * p.rootNorm.x + ny * p.rootNorm.y + nz * p.rootNorm.z;
      if (dotN < 0.35) return false;
      const anx = nx + p.rootNorm.x;
      const any = ny + p.rootNorm.y;
      const anz = nz + p.rootNorm.z;
      const alen = Math.hypot(anx, any, anz);
      if (alen > 1e-5) {
        const normSep = Math.abs((ex * anx + ey * any + ez * anz) / alen);
        const layerThresh = (p.domBone === domBone) ? sameBoneLayerThresh : diffBoneLayerThresh;
        if (normSep > layerThresh) return false;
      }
      return true;
    }

    function isFarEnough(px, py, pz, entry, nx, ny, nz, domBone) {
      const cx = Math.floor(px * invCell);
      const cy = Math.floor(py * invCell);
      const cz = Math.floor(pz * invCell);
      for (let dx = -1; dx <= 1; dx++) {
        const kx = (cx + dx + 512) * 1048576;
        for (let dy = -1; dy <= 1; dy++) {
          const kxy = kx + (cy + dy + 512) * 1024;
          for (let dz = -1; dz <= 1; dz++) {
            const list = hashGrid.get(kxy + (cz + dz + 512));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              if (isSameLayerConflict(px, py, pz, entry, nx, ny, nz, domBone, list[k], minDistSq)) return false;
            }
          }
        }
      }
      return true;
    }

    const passPoints = [];
    const texCol = new THREE.Color();

    function buildPointOnTriangle(tri, w0, w1, w2, targetPt = null) {
      const { entry, i0, i1, i2, radTexels } = tri;
      const posAttr = entry.geo.attributes.position;
      const normAttr = entry.geo.attributes.normal;
      const uvAttr = entry.geo.attributes.uv;
      const colAttr = entry.geo.attributes.color;

      v0.fromBufferAttribute(posAttr, i0);
      v1.fromBufferAttribute(posAttr, i1);
      v2.fromBufferAttribute(posAttr, i2);
      pLocal.set(0, 0, 0).addScaledVector(v0, w0).addScaledVector(v1, w1).addScaledVector(v2, w2);

      n0.fromBufferAttribute(normAttr, i0);
      n1.fromBufferAttribute(normAttr, i1);
      n2.fromBufferAttribute(normAttr, i2);
      nLocal.set(0, 0, 0).addScaledVector(n0, w0).addScaledVector(n1, w1).addScaledVector(n2, w2).normalize();
      nRoot.copy(nLocal).applyMatrix3(entry.normToRoot).normalize();

      let domBone = entry.slotStart;
      if (entry.isSkinned) {
        const bestVi = (w0 >= w1 && w0 >= w2) ? i0 : (w1 >= w2 ? i1 : i2);
        domBone = entry.slotStart + entry.geo.attributes.skinIndex.getX(bestVi);
      }

      pRoot.copy(pLocal).applyMatrix4(entry.localToRoot);
      if (!targetPt && !isFarEnough(pRoot.x, pRoot.y, pRoot.z, entry, nRoot.x, nRoot.y, nRoot.z, domBone)) return null;

      tmpCol.copy(entry.matColor);
      if (uvAttr && entry.texInfo) {
        const u = uvAttr.getX(i0) * w0 + uvAttr.getX(i1) * w1 + uvAttr.getX(i2) * w2;
        const v = uvAttr.getY(i0) * w0 + uvAttr.getY(i1) * w1 + uvAttr.getY(i2) * w2;
        if (!sampleTextureColor(entry.texInfo, u, v, texCol, entry.colorMode, radTexels)) return null;
        tmpCol.multiply(texCol);
      }
      if (colAttr) {
        const crVal = colAttr.getX(i0) * w0 + colAttr.getX(i1) * w1 + colAttr.getX(i2) * w2;
        const cgVal = colAttr.getY(i0) * w0 + colAttr.getY(i1) * w1 + colAttr.getY(i2) * w2;
        const cbVal = colAttr.getZ(i0) * w0 + colAttr.getZ(i1) * w1 + colAttr.getZ(i2) * w2;
        tmpCol.r *= crVal;
        tmpCol.g *= cgVal;
        tmpCol.b *= cbVal;
      }

      const bindPos = pLocal.clone();
      const bindNorm = nLocal.clone();
      const sIdx = [entry.slotStart, 0, 0, 0];
      const sWgt = [1, 0, 0, 0];

      if (entry.isSkinned) {
        const siAttr = entry.geo.attributes.skinIndex;
        const swAttr = entry.geo.attributes.skinWeight;
        const boneMap = new Map();
        const verts = [i0, i1, i2];
        const bws = [w0, w1, w2];
        for (let k = 0; k < 3; k++) {
          const vi = verts[k];
          const bw = bws[k];
          if (bw < 1e-5) continue;
          const idxs = [siAttr.getX(vi), siAttr.getY(vi), siAttr.getZ(vi), siAttr.getW(vi)];
          const wgts = [swAttr.getX(vi), swAttr.getY(vi), swAttr.getZ(vi), swAttr.getW(vi)];
          for (let j = 0; j < 4; j++) {
            const wj = wgts[j] * bw;
            if (wj <= 1e-5) continue;
            const slot = entry.slotStart + idxs[j];
            boneMap.set(slot, (boneMap.get(slot) || 0) + wj);
          }
        }
        const sorted = Array.from(boneMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
        let wSum = 0;
        for (let j = 0; j < sorted.length; j++) wSum += sorted[j][1];
        if (wSum > 1e-5) {
          for (let j = 0; j < 4; j++) {
            sIdx[j] = j < sorted.length ? sorted[j][0] : sorted[0][0];
            sWgt[j] = j < sorted.length ? (sorted[j][1] / wSum) : 0;
          }
        } else {
          sIdx[0] = entry.slotStart; sWgt[0] = 1;
          sIdx[1] = sIdx[2] = sIdx[3] = entry.slotStart; sWgt[1] = sWgt[2] = sWgt[3] = 0;
        }
        bindPos.applyMatrix4(entry.mesh.bindMatrix);
        bindNormMat.getNormalMatrix(entry.mesh.bindMatrix);
        bindNorm.applyMatrix3(bindNormMat).normalize();
      }

      if (targetPt) {
        targetPt.domBone = sIdx[0];
        targetPt.i0 = i0; targetPt.i1 = i1; targetPt.i2 = i2;
        targetPt.w0 = w0; targetPt.w1 = w1; targetPt.w2 = w2;
        targetPt.baseLocalX = pLocal.x; targetPt.baseLocalY = pLocal.y; targetPt.baseLocalZ = pLocal.z;
        targetPt.rootPos.copy(pRoot);
        targetPt.rootNorm.copy(nRoot);
        targetPt.smoothRootNorm.copy(nRoot);
        targetPt.bindPos.copy(bindPos);
        targetPt.bindNorm.copy(bindNorm);
        targetPt.color.copy(tmpCol);
        targetPt.skinIndex = sIdx;
        targetPt.skinWeight = sWgt;
        return targetPt;
      }

      return {
        entry,
        domBone: sIdx[0],
        i0, i1, i2, w0, w1, w2,
        baseLocalX: pLocal.x,
        baseLocalY: pLocal.y,
        baseLocalZ: pLocal.z,
        rootPos: pRoot.clone(),
        rootNorm: nRoot.clone(),
        smoothRootNorm: nRoot.clone(),
        bindPos,
        bindNorm,
        color: tmpCol.clone(),
        skinIndex: sIdx,
        skinWeight: sWgt,
        fleckScale,
      };
    }

    function insertIntoPassGrid(pt) {
      const pKey = keyOf(Math.floor(pt.rootPos.x * invCell), Math.floor(pt.rootPos.y * invCell), Math.floor(pt.rootPos.z * invCell));
      let pBucket = hashGrid.get(pKey);
      if (!pBucket) { pBucket = []; hashGrid.set(pKey, pBucket); }
      pBucket.push(pt);
    }

    function tryAddCandidate(tri, w0, w1, w2) {
      if (passPoints.length >= passMaxFlecks || (accepted.length + passPoints.length) >= maxFlecks) return false;
      const pt = buildPointOnTriangle(tri, w0, w1, w2, null);
      if (!pt) return false;
      passPoints.push(pt);
      insertIntoPassGrid(pt);
      return true;
    }

    // Stage 1: Blue-noise random dart throwing
    for (let c = 0; c < candidateCount && passPoints.length < passMaxFlecks && (accepted.length + passPoints.length) < maxFlecks; c++) {
      const tri = pickTri(rand());
      const r1 = Math.sqrt(rand());
      const r2 = rand();
      tryAddCandidate(tri, 1 - r1, r1 * (1 - r2), r1 * r2);
    }

    // Stage 2A: Deterministic per-triangle saturation sweep (guarantees maximal Poisson coverage across straps/edges/gaps)
    function saturateSweep() {
      const invSubStep = 1.0 / (passSpacing * 0.62);
      for (let t = 0; t < triTable.length; t++) {
        if (passPoints.length >= passMaxFlecks || (accepted.length + passPoints.length) >= maxFlecks) break;
        const tri = triTable[t];
        const nSub = Math.min(18, Math.max(1, Math.ceil(tri.maxEdge * invSubStep)));
        if (nSub === 1) {
          tryAddCandidate(tri, 1 / 3, 1 / 3, 1 / 3);
        } else {
          const invN = 1.0 / nSub;
          for (let a = 0; a < nSub; a++) {
            for (let b = 0; b < nSub - a; b++) {
              // Upper sub-triangle centroid + tiny deterministic jitter to prevent regular grid alignment
              const j1 = (rand() - 0.5) * 0.22;
              const j2 = (rand() - 0.5) * 0.22;
              let u = (a + 1 / 3 + j1) * invN;
              let v = (b + 1 / 3 + j2) * invN;
              if (u < 0) u = 0;
              if (v < 0) v = 0;
              if (u + v > 1) { u = (a + 1 / 3) * invN; v = (b + 1 / 3) * invN; }
              tryAddCandidate(tri, 1 - u - v, u, v);
              if (a + b + 1 < nSub) {
                const u2 = (a + 2 / 3) * invN;
                const v2 = (b + 2 / 3) * invN;
                if (u2 + v2 <= 1) tryAddCandidate(tri, 1 - u2 - v2, u2, v2);
              }
            }
          }
        }
      }
    }
    saturateSweep();

    // Stage 3: Mesh-constrained surface relaxation (2 iterations -> pushes covering radius down toward hexagonal packing!)
    const triCellSize = passSpacing * 1.35;
    const invTriCell = 1.0 / triCellSize;
    const triGridByEntry = new Map();
    for (let t = 0; t < triTable.length; t++) {
      const tri = triTable[t];
      let grid = triGridByEntry.get(tri.entry);
      if (!grid) { grid = new Map(); triGridByEntry.set(tri.entry, grid); }
      const minX = Math.floor(Math.min(tri.v0r.x, tri.v1r.x, tri.v2r.x) * invTriCell);
      const maxX = Math.floor(Math.max(tri.v0r.x, tri.v1r.x, tri.v2r.x) * invTriCell);
      const minY = Math.floor(Math.min(tri.v0r.y, tri.v1r.y, tri.v2r.y) * invTriCell);
      const maxY = Math.floor(Math.max(tri.v0r.y, tri.v1r.y, tri.v2r.y) * invTriCell);
      const minZ = Math.floor(Math.min(tri.v0r.z, tri.v1r.z, tri.v2r.z) * invTriCell);
      const maxZ = Math.floor(Math.max(tri.v0r.z, tri.v1r.z, tri.v2r.z) * invTriCell);
      for (let ix = minX; ix <= maxX; ix++) {
        for (let iy = minY; iy <= maxY; iy++) {
          for (let iz = minZ; iz <= maxZ; iz++) {
            const k = keyOf(ix, iy, iz);
            let bucket = grid.get(k);
            if (!bucket) { bucket = []; grid.set(k, bucket); }
            bucket.push(tri);
          }
        }
      }
    }

    const eqDist = passSpacing * 1.14;
    const eqDistSq = eqDist * eqDist;
    const maxStep = passSpacing * 0.26;
    const maxProjDistSq = (passSpacing * 0.42) * (passSpacing * 0.42);
    const candPos = new THREE.Vector3();
    const projPt = new THREE.Vector3();
    const bestPt = new THREE.Vector3();
    const tmpBary = [0, 0, 0];
    const bestBary = [0, 0, 0];
    const relaxOffsetsX = new Float32Array(passPoints.length);
    const relaxOffsetsY = new Float32Array(passPoints.length);
    const relaxOffsetsZ = new Float32Array(passPoints.length);

    for (let iter = 0; iter < 2; iter++) {
      // Rebuild spatial hash of current passPoints
      hashGrid.clear();
      for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);

      // Compute tangent-plane repulsive force for every point
      for (let i = 0; i < passPoints.length; i++) {
        const p = passPoints[i];
        const px = p.rootPos.x, py = p.rootPos.y, pz = p.rootPos.z;
        const nx = p.rootNorm.x, ny = p.rootNorm.y, nz = p.rootNorm.z;
        const cx = Math.floor(px * invCell);
        const cy = Math.floor(py * invCell);
        const cz = Math.floor(pz * invCell);
        let fx = 0, fy = 0, fz = 0;
        let wSum = 0;
        for (let dx = -1; dx <= 1; dx++) {
          const kx = (cx + dx + 512) * 1048576;
          for (let dy = -1; dy <= 1; dy++) {
            const kxy = kx + (cy + dy + 512) * 1024;
            for (let dz = -1; dz <= 1; dz++) {
              const list = hashGrid.get(kxy + (cz + dz + 512));
              if (!list) continue;
              for (let k = 0; k < list.length; k++) {
                const q = list[k];
                if (q === p) continue;
                if (!isSameLayerConflict(px, py, pz, p.entry, nx, ny, nz, p.domBone, q, eqDistSq)) continue;
                const ex = px - q.rootPos.x;
                const ey = py - q.rootPos.y;
                const ez = pz - q.rootPos.z;
                const d = Math.hypot(ex, ey, ez);
                if (d < 1e-6) continue;
                const push = (eqDist - d) / eqDist;
                const w = push * push;
                fx += (ex / d) * w;
                fy += (ey / d) * w;
                fz += (ez / d) * w;
                wSum += w;
              }
            }
          }
        }
        if (wSum > 1e-5) {
          // Project force onto local tangent plane
          const fn = fx * nx + fy * ny + fz * nz;
          fx -= nx * fn; fy -= ny * fn; fz -= nz * fn;
          const flen = Math.hypot(fx, fy, fz);
          if (flen > 1e-6) {
            const stepLen = Math.min(maxStep, (flen / (wSum + 0.5)) * passSpacing * 0.45);
            relaxOffsetsX[i] = (fx / flen) * stepLen;
            relaxOffsetsY[i] = (fy / flen) * stepLen;
            relaxOffsetsZ[i] = (fz / flen) * stepLen;
          } else {
            relaxOffsetsX[i] = relaxOffsetsY[i] = relaxOffsetsZ[i] = 0;
          }
        } else {
          relaxOffsetsX[i] = relaxOffsetsY[i] = relaxOffsetsZ[i] = 0;
        }
      }

      // Project displaced points back onto exact nearest same-layer triangle!
      for (let i = 0; i < passPoints.length; i++) {
        const ox = relaxOffsetsX[i], oy = relaxOffsetsY[i], oz = relaxOffsetsZ[i];
        if (ox * ox + oy * oy + oz * oz < 1e-12) continue;
        const p = passPoints[i];
        candPos.set(p.rootPos.x + ox, p.rootPos.y + oy, p.rootPos.z + oz);
        const grid = triGridByEntry.get(p.entry);
        if (!grid) continue;
        const tx = Math.floor(candPos.x * invTriCell);
        const ty = Math.floor(candPos.y * invTriCell);
        const tz = Math.floor(candPos.z * invTriCell);
        let bestTri = null;
        let bestDistSq = maxProjDistSq;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              const bucket = grid.get(keyOf(tx + dx, ty + dy, tz + dz));
              if (!bucket) continue;
              for (let b = 0; b < bucket.length; b++) {
                const tri = bucket[b];
                if (tri.fnx * p.rootNorm.x + tri.fny * p.rootNorm.y + tri.fnz * p.rootNorm.z < 0.45) continue;
                const dSq = closestPointOnTriangle(candPos, tri.v0r, tri.v1r, tri.v2r, projPt, tmpBary);
                if (dSq < bestDistSq) {
                  bestDistSq = dSq;
                  bestTri = tri;
                  bestPt.copy(projPt);
                  bestBary[0] = tmpBary[0]; bestBary[1] = tmpBary[1]; bestBary[2] = tmpBary[2];
                }
              }
            }
          }
        }
        if (bestTri && bestPt.distanceToSquared(p.rootPos) <= maxProjDistSq) {
          buildPointOnTriangle(bestTri, bestBary[0], bestBary[1], bestBary[2], p);
        }
      }
    }

    // Rebuild hashGrid after relaxation and run 1 fast post-relaxation sweep to seal any border gap opened by relaxation!
    hashGrid.clear();
    for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);
    saturateSweep();

    // Stage 4: True zero-inflation local density-adaptive aFleckScale (centered on actual mean gap, bounded [0.95, 1.24] -> max/min = 1.30x)
    hashGrid.clear();
    for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);
    const nnMaxDistSq = (passSpacing * 1.95) * (passSpacing * 1.95);
    const localGaps = new Float32Array(passPoints.length);
    let gapSum = 0;
    let gapCnt = 0;
    for (let i = 0; i < passPoints.length; i++) {
      const p = passPoints[i];
      const px = p.rootPos.x, py = p.rootPos.y, pz = p.rootPos.z;
      const nx = p.rootNorm.x, ny = p.rootNorm.y, nz = p.rootNorm.z;
      const cx = Math.floor(px * invCell);
      const cy = Math.floor(py * invCell);
      const cz = Math.floor(pz * invCell);
      let d1 = 1e9, d2 = 1e9, d3 = 1e9, d4 = 1e9;
      let nFound = 0;
      for (let dx = -2; dx <= 2; dx++) {
        const kx = (cx + dx + 512) * 1048576;
        for (let dy = -2; dy <= 2; dy++) {
          const kxy = kx + (cy + dy + 512) * 1024;
          for (let dz = -2; dz <= 2; dz++) {
            const list = hashGrid.get(kxy + (cz + dz + 512));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const q = list[k];
              if (q === p) continue;
              if (!isSameLayerConflict(px, py, pz, p.entry, nx, ny, nz, p.domBone, q, nnMaxDistSq)) continue;
              const ex = px - q.rootPos.x;
              const ey = py - q.rootPos.y;
              const ez = pz - q.rootPos.z;
              const dSq = ex * ex + ey * ey + ez * ez;
              if (dSq < 1e-12) continue;
              nFound++;
              if (dSq < d1) { d4 = d3; d3 = d2; d2 = d1; d1 = dSq; }
              else if (dSq < d2) { d4 = d3; d3 = d2; d2 = dSq; }
              else if (dSq < d3) { d4 = d3; d3 = dSq; }
              else if (dSq < d4) { d4 = dSq; }
            }
          }
        }
      }
      if (nFound >= 4) {
        const g = 0.5 * (Math.sqrt(d3) + Math.sqrt(d4));
        localGaps[i] = g;
        gapSum += g;
        gapCnt++;
      } else if (nFound >= 2) {
        localGaps[i] = Math.sqrt(nFound === 3 ? d3 : d2);
      } else {
        localGaps[i] = -1;
      }
    }
    const meanGap = gapCnt > 0 ? (gapSum / gapCnt) : (passSpacing * 1.28);
    for (let i = 0; i < passPoints.length; i++) {
      const p = passPoints[i];
      const g = localGaps[i];
      let localMult = 1.0;
      if (g > 0) {
        const ratio = g / meanGap;
        // Normal density (ratio=1.0) stays at 1.00; only genuinely sparse spots scale up (max 1.24x)
        localMult = Math.max(0.95, Math.min(1.24, 1.0 + (ratio - 1.0) * 0.90));
      } else {
        localMult = 1.06;
      }
      p.localDensityMult = localMult;
      p.fleckScale = fleckScale * localMult;
    }

    // Commit final pass points to accepted[] and globalHash
    for (let i = 0; i < passPoints.length; i++) {
      const pt = passPoints[i];
      accepted.push(pt);
      const gKey = keyOf(Math.floor(pt.rootPos.x * smoothInvCell), Math.floor(pt.rootPos.y * smoothInvCell), Math.floor(pt.rootPos.z * smoothInvCell));
      let gBucket = globalHash.get(gKey);
      if (!gBucket) { gBucket = []; globalHash.set(gKey, gBucket); }
      gBucket.push(pt);
    }
  }

  if (faceDensityMult > 1.05) {
    const faceEntries = meshEntries.filter((e) => e.isFacePart);
    const bodyEntries = meshEntries.filter((e) => !e.isFacePart);
    samplePass(bodyEntries, spacing, 1.0, Math.floor(maxFlecks * 0.82));
    samplePass(faceEntries, spacing / faceDensityMult, 1.0 / faceDensityMult, maxFlecks - accepted.length);
  } else {
    samplePass(meshEntries, spacing, 1.0, maxFlecks);
  }

  // 3. Automatic 3D Bilateral Proxy Normal Smoothing (same-part, zero back-face pollution, full slider span)
  if (smoothRadiusMult > 0.05 && accepted.length > 0) {
    const smoothR = spacing * smoothRadiusMult;
    const smoothRSq = smoothR * smoothR;
    const span = Math.min(8, Math.ceil(smoothR * smoothInvCell));
    const accN = new THREE.Vector3();
    const invNormToRoot = new THREE.Matrix3();
    const invBindNormMat = new THREE.Matrix3();

    for (let i = 0; i < accepted.length; i++) {
      const p = accepted[i];
      accN.copy(p.rootNorm);
      const cx = Math.floor(p.rootPos.x * smoothInvCell);
      const cy = Math.floor(p.rootPos.y * smoothInvCell);
      const cz = Math.floor(p.rootPos.z * smoothInvCell);

      for (let dx = -span; dx <= span; dx++) {
        const kx = (cx + dx + 512) * 1048576;
        for (let dy = -span; dy <= span; dy++) {
          const kxy = kx + (cy + dy + 512) * 1024;
          for (let dz = -span; dz <= span; dz++) {
            const list = globalHash.get(kxy + (cz + dz + 512));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const q = list[k];
              if (q.entry !== p.entry) continue;
              const dSq = p.rootPos.distanceToSquared(q.rootPos);
              if (dSq > smoothRSq) continue;
              const dotN = p.rootNorm.dot(q.rootNorm);
              if (dotN < 0.15) continue;
              const w = (1.0 - Math.sqrt(dSq) / smoothR) * (dotN * dotN);
              accN.addScaledVector(q.rootNorm, w);
            }
          }
        }
      }

      if (accN.lengthSq() > 1e-5) {
        p.smoothRootNorm.copy(accN).normalize();
        invNormToRoot.copy(p.entry.normToRoot).invert();
        p.bindNorm.copy(p.smoothRootNorm).applyMatrix3(invNormToRoot).normalize();
        if (p.entry.isSkinned) {
          invBindNormMat.getNormalMatrix(p.entry.mesh.bindMatrix);
          p.bindNorm.applyMatrix3(invBindNormMat).normalize();
        }
      }
    }
  }

  // 4. Pack GPU Attributes & Unified Bone Matrix DataTexture
  const count = Math.max(1, accepted.length);
  const numBones = Math.max(1, boneSlots.length);
  const boneData = new Float32Array(numBones * 16);
  const boneTex = new THREE.DataTexture(boneData, 4, numBones, THREE.RGBAFormat, THREE.FloatType);
  boneTex.magFilter = THREE.NearestFilter;
  boneTex.minFilter = THREE.NearestFilter;
  boneTex.generateMipmaps = false;
  boneTex.needsUpdate = true;

  const quadGeo = new THREE.PlaneGeometry(1, 1);
  const aBindPos = new Float32Array(count * 3);
  const aBindNorm = new Float32Array(count * 3);
  const aColor = new Float32Array(count * 3);
  const aSkinIndex = new Float32Array(count * 4);
  const aSkinWeight = new Float32Array(count * 4);
  const aFleckScale = new Float32Array(count);

  const morphGroups = new Map();

  for (let i = 0; i < accepted.length; i++) {
    const p = accepted[i];
    aBindPos[i * 3] = p.bindPos.x;
    aBindPos[i * 3 + 1] = p.bindPos.y;
    aBindPos[i * 3 + 2] = p.bindPos.z;
    aBindNorm[i * 3] = p.bindNorm.x;
    aBindNorm[i * 3 + 1] = p.bindNorm.y;
    aBindNorm[i * 3 + 2] = p.bindNorm.z;
    aColor[i * 3] = p.color.r;
    aColor[i * 3 + 1] = p.color.g;
    aColor[i * 3 + 2] = p.color.b;
    aSkinIndex[i * 4] = p.skinIndex[0];
    aSkinIndex[i * 4 + 1] = p.skinIndex[1];
    aSkinIndex[i * 4 + 2] = p.skinIndex[2];
    aSkinIndex[i * 4 + 3] = p.skinIndex[3];
    aSkinWeight[i * 4] = p.skinWeight[0];
    aSkinWeight[i * 4 + 1] = p.skinWeight[1];
    aSkinWeight[i * 4 + 2] = p.skinWeight[2];
    aSkinWeight[i * 4 + 3] = p.skinWeight[3];
    aFleckScale[i] = p.fleckScale;

    if (p.entry.hasMorphs) {
      let mg = morphGroups.get(p.entry);
      if (!mg) {
        mg = {
          entry: p.entry,
          lastInfl: new Float32Array(p.entry.mesh.morphTargetInfluences.length),
          items: [],
        };
        morphGroups.set(p.entry, mg);
      }
      mg.items.push({
        idx: i,
        i0: p.i0, i1: p.i1, i2: p.i2,
        w0: p.w0, w1: p.w1, w2: p.w2,
        bx: p.baseLocalX, by: p.baseLocalY, bz: p.baseLocalZ,
      });
    }
  }

  const aBindPosAttr = new THREE.InstancedBufferAttribute(aBindPos, 3);
  if (morphGroups.size > 0) aBindPosAttr.setUsage(THREE.DynamicDrawUsage);
  quadGeo.setAttribute('aBindPos', aBindPosAttr);
  quadGeo.setAttribute('aBindNorm', new THREE.InstancedBufferAttribute(aBindNorm, 3));
  quadGeo.setAttribute('aAnchorColor', new THREE.InstancedBufferAttribute(aColor, 3));
  quadGeo.setAttribute('aSkinIndex', new THREE.InstancedBufferAttribute(aSkinIndex, 4));
  quadGeo.setAttribute('aSkinWeight', new THREE.InstancedBufferAttribute(aSkinWeight, 4));
  quadGeo.setAttribute('aFleckScale', new THREE.InstancedBufferAttribute(aFleckScale, 1));

  const useDepthCone = Boolean(options.useDepthCone);
  const colorMat = createGpuSkinnedFleckMaterial(sharedUniforms, boneTex, spacing, false, useDepthCone);
  const outlineMat = createGpuSkinnedFleckMaterial(sharedUniforms, boneTex, spacing, true, useDepthCone);

  const colorMesh = new THREE.InstancedMesh(quadGeo, colorMat, accepted.length);
  colorMesh.frustumCulled = false;

  const outlineMesh = new THREE.InstancedMesh(quadGeo, outlineMat, accepted.length);
  outlineMesh.frustumCulled = false;

  const fleckGroup = new THREE.Group();
  fleckGroup.add(colorMesh);
  fleckGroup.add(outlineMesh);

  const morphTmp = new THREE.Vector3();
  function updateMorphTargets() {
    if (morphGroups.size === 0) return;
    let anyChanged = false;
    for (const mg of morphGroups.values()) {
      const { entry, lastInfl, items } = mg;
      const infl = entry.mesh.morphTargetInfluences;
      let dirty = false;
      for (let m = 0; m < infl.length; m++) {
        if (Math.abs(infl[m] - lastInfl[m]) > 1e-4) { dirty = true; break; }
      }
      if (!dirty) continue;
      for (let m = 0; m < infl.length; m++) lastInfl[m] = infl[m];

      const morphPosAttrs = entry.geo.morphAttributes.position;
      const basePosAttr = entry.geo.attributes.position;
      const isRel = entry.geo.morphTargetsRelative;
      const activeMorphs = [];
      for (let m = 0; m < infl.length && m < morphPosAttrs.length; m++) {
        if (Math.abs(infl[m]) > 1e-4) activeMorphs.push([m, infl[m], morphPosAttrs[m]]);
      }

      const bm = entry.isSkinned ? entry.mesh.bindMatrix : null;
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        let x = it.bx, y = it.by, z = it.bz;
        for (let a = 0; a < activeMorphs.length; a++) {
          const w = activeMorphs[a][1];
          const mAttr = activeMorphs[a][2];
          let dx = mAttr.getX(it.i0) * it.w0 + mAttr.getX(it.i1) * it.w1 + mAttr.getX(it.i2) * it.w2;
          let dy = mAttr.getY(it.i0) * it.w0 + mAttr.getY(it.i1) * it.w1 + mAttr.getY(it.i2) * it.w2;
          let dz = mAttr.getZ(it.i0) * it.w0 + mAttr.getZ(it.i1) * it.w1 + mAttr.getZ(it.i2) * it.w2;
          if (!isRel) {
            dx -= (basePosAttr.getX(it.i0) * it.w0 + basePosAttr.getX(it.i1) * it.w1 + basePosAttr.getX(it.i2) * it.w2);
            dy -= (basePosAttr.getY(it.i0) * it.w0 + basePosAttr.getY(it.i1) * it.w1 + basePosAttr.getY(it.i2) * it.w2);
            dz -= (basePosAttr.getZ(it.i0) * it.w0 + basePosAttr.getZ(it.i1) * it.w1 + basePosAttr.getZ(it.i2) * it.w2);
          }
          x += dx * w;
          y += dy * w;
          z += dz * w;
        }
        if (bm) {
          morphTmp.set(x, y, z).applyMatrix4(bm);
          aBindPos[it.idx * 3] = morphTmp.x;
          aBindPos[it.idx * 3 + 1] = morphTmp.y;
          aBindPos[it.idx * 3 + 2] = morphTmp.z;
        } else {
          aBindPos[it.idx * 3] = x;
          aBindPos[it.idx * 3 + 1] = y;
          aBindPos[it.idx * 3 + 2] = z;
        }
      }
      anyChanged = true;
    }
    if (anyChanged) aBindPosAttr.needsUpdate = true;
  }

  const tmpM = new THREE.Matrix4();
  const tmpAttach = new THREE.Matrix4();

  function updateBoneTexture() {
    updateMorphTargets();
    rootObject.updateMatrixWorld(true);
    for (let i = 0; i < boneSlots.length; i++) {
      const slot = boneSlots[i];
      if (slot.type === 'rigid') {
        slot.mesh.matrixWorld.toArray(boneData, i * 16);
      } else {
        tmpM.multiplyMatrices(slot.bone.matrixWorld, slot.inverse);
        tmpAttach.multiplyMatrices(slot.mesh.matrixWorld, slot.mesh.bindMatrixInverse);
        tmpM.premultiply(tmpAttach);
        tmpM.toArray(boneData, i * 16);
      }
    }
    boneTex.needsUpdate = true;
  }

  updateBoneTexture();

  let scaleMin = 1e9, scaleMax = 0, scaleSum = 0;
  for (let i = 0; i < accepted.length; i++) {
    const m = accepted[i].localDensityMult ?? 1.0;
    if (m < scaleMin) scaleMin = m;
    if (m > scaleMax) scaleMax = m;
    scaleSum += m;
  }
  const metrics = {
    totalFlecks: accepted.length,
    skippedInnerLiningTris,
    localScaleMin: accepted.length ? Number(scaleMin.toFixed(3)) : 1,
    localScaleAvg: accepted.length ? Number((scaleSum / accepted.length).toFixed(3)) : 1,
    localScaleMax: accepted.length ? Number(scaleMax.toFixed(3)) : 1,
  };

  const buildMs = Math.round((performance.now() - tStart) * 10) / 10;

  function setShowOutline(visible) {
    outlineMesh.visible = visible;
  }

  function setDepthConeEnabled(enabled) {
    const want = Boolean(enabled);
    const applyDef = (mat) => {
      const has = Boolean(mat.defines && mat.defines.USE_DEPTH_CONE);
      if (has === want) return;
      mat.defines = want ? { USE_DEPTH_CONE: 1 } : {};
      mat.needsUpdate = true;
    };
    applyDef(colorMat);
    applyDef(outlineMat);
  }

  function dispose() {
    quadGeo.dispose();
    colorMat.dispose();
    outlineMat.dispose();
    boneTex.dispose();
  }

  return {
    fleckGroup,
    colorMesh,
    outlineMesh,
    count: accepted.length,
    numBones,
    buildMs,
    partList,
    metrics,
    updateBoneTexture,
    updateMorphTargets,
    setShowOutline,
    setDepthConeEnabled,
    dispose,
  };
}
