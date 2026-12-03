/**
 * Offline Pixel-Fleck GLB Baker (Node.js — Zero Browser Needed)
 *
 * Implements the Surface Fleck Rendering meshToFlecks algorithm:
 *  - UV-footprint linear-space area color sampling (point / mean / trimmed)
 *  - Layered same-surface Poisson repulsion (part / normal / plane separation)
 *  - Deterministic per-triangle saturation sweep
 *  - 2-pass mesh-constrained tangent surface relaxation
 *  - Zero-inflation local density-adaptive scale (centered on meanGap, [0.95, 1.24])
 *  - Same-part bilateral normal smoothing (zero back-face dot<0.15 pollution)
 *
 * Emits a 100% standard glTF 2.0 GLB where each fleck is 4 micro-offset vertices
 * (2 triangles) carrying:
 *  - POSITION, NORMAL (smoothed bind normal)
 *  - COLOR_0 (linear RGB anchor color)
 *  - TEXCOORD_0 (quad corner offset -0.5..+0.5)
 *  - TEXCOORD_1 (worldFleckSize, per-fleck seed)
 *  - JOINTS_0 (u16x4) + WEIGHTS_0 (f32x4) for native GPU skinning
 *  - All original Morph Targets (BlendShapes) interpolated to every fleck!
 *  - All original Skins, Skeleton Nodes, and Animations preserved byte-for-byte!
 *
 * Usage:
 *   node converter/bake_flecks_glb.mjs <input.glb> <output.glb> [--spacing=0.008] [--face-mult=1.5] [--smooth=2.4]
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as THREE from 'three';

// =============================================================================
// 1. PURE-NODE PNG DECODER (8-bit RGB/RGBA/Grayscale/GrayAlpha, non-interlaced)
// =============================================================================
function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a valid PNG');
  }
  let off = 8;
  let w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idatChunks = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}`);
  }
  const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp) throw new Error(`Unsupported PNG colorType=${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = w * bpp;
  const recon = new Uint8Array(h * stride);

  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const fval = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[prevRow + x - bpp] : 0;
      let val = fval;
      if (filter === 1) val = (fval + a) & 0xff;
      else if (filter === 2) val = (fval + b) & 0xff;
      else if (filter === 3) val = (fval + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (fval + paethPredictor(a, b, c)) & 0xff;
      recon[dstRow + x] = val;
    }
  }

  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (colorType === 2) {
      rgba[i * 4] = recon[i * 3];
      rgba[i * 4 + 1] = recon[i * 3 + 1];
      rgba[i * 4 + 2] = recon[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    } else if (colorType === 6) {
      rgba[i * 4] = recon[i * 4];
      rgba[i * 4 + 1] = recon[i * 4 + 1];
      rgba[i * 4 + 2] = recon[i * 4 + 2];
      rgba[i * 4 + 3] = recon[i * 4 + 3];
    } else if (colorType === 0) {
      const g = recon[i];
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = 255;
    } else if (colorType === 4) {
      const g = recon[i * 2];
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = recon[i * 2 + 1];
    }
  }
  return { data: rgba, w, h, flipY: false };
}

// =============================================================================
// 2. GLB ACCESSOR READERS
// =============================================================================
const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function readComp(bin, off, compType, norm) {
  let v = 0;
  if (compType === 5126) v = bin.readFloatLE(off);
  else if (compType === 5123) v = bin.readUInt16LE(off);
  else if (compType === 5125) v = bin.readUInt32LE(off);
  else if (compType === 5121) v = bin.readUInt8(off);
  else if (compType === 5122) v = bin.readInt16LE(off);
  else if (compType === 5120) v = bin.readInt8(off);
  if (norm) {
    if (compType === 5121) v /= 255.0;
    else if (compType === 5123) v /= 65535.0;
  }
  return v;
}

function readAccessor(gltf, bin, accIdx) {
  const acc = gltf.accessors[accIdx];
  const nComp = TYPE_COMPONENTS[acc.type];
  const cBytes = COMP_BYTES[acc.componentType];
  const out = acc.componentType === 5126 ? new Float32Array(acc.count * nComp) : new Uint32Array(acc.count * nComp);
  const norm = Boolean(acc.normalized);

  if (acc.bufferView !== undefined) {
    const bv = gltf.bufferViews[acc.bufferView];
    const stride = bv.byteStride || (nComp * cBytes);
    const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    for (let i = 0; i < acc.count; i++) {
      const rowOff = base + i * stride;
      for (let c = 0; c < nComp; c++) {
        out[i * nComp + c] = readComp(bin, rowOff + c * cBytes, acc.componentType, norm);
      }
    }
  }

  // Support glTF 2.0 sparse accessors (used by Blender Morph Targets!)
  if (acc.sparse) {
    const sp = acc.sparse;
    const idxBv = gltf.bufferViews[sp.indices.bufferView];
    const idxBytes = COMP_BYTES[sp.indices.componentType];
    const idxStride = idxBv.byteStride || idxBytes;
    const idxBase = (idxBv.byteOffset || 0) + (sp.indices.byteOffset || 0);

    const valBv = gltf.bufferViews[sp.values.bufferView];
    const valStride = valBv.byteStride || (nComp * cBytes);
    const valBase = (valBv.byteOffset || 0) + (sp.values.byteOffset || 0);

    for (let k = 0; k < sp.count; k++) {
      const dstIdx = readComp(bin, idxBase + k * idxStride, sp.indices.componentType, false);
      const valOff = valBase + k * valStride;
      for (let c = 0; c < nComp; c++) {
        out[dstIdx * nComp + c] = readComp(bin, valOff + c * cBytes, acc.componentType, norm);
      }
    }
  }
  return { data: out, count: acc.count, itemSize: nComp };
}

// =============================================================================
// 3. SURFACE POISSON SAMPLER + UV COLOR & BILATERAL NORMAL PIPELINE
// =============================================================================
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? (c / 12.92) : Math.pow((c + 0.055) / 1.055, 2.4);
}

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
  if (data[cIdx + 3] < 128) return false;

  if (mode === 'point' || radiusTexels < 0.85) {
    targetColor.setRGB(SRGB_TO_LINEAR[data[cIdx]], SRGB_TO_LINEAR[data[cIdx + 1]], SRGB_TO_LINEAR[data[cIdx + 2]]);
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
    while (j >= 0 && _sampleBufL[_sampleOrder[j]] > kl) { _sampleOrder[j + 1] = _sampleOrder[j]; j--; }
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
    sr += _sampleBufR[idx]; sg += _sampleBufG[idx]; sb += _sampleBufB[idx]; kept++;
  }
  targetColor.setRGB(sr / kept, sg / kept, sb / kept);
  return true;
}

function getDefaultPartColorMode(partName) {
  if (/face|eye|mouth|expr|pupil|blush/i.test(partName)) return 'point';
  if (/hair|bang|pony/i.test(partName)) return 'mean';
  return 'trimmed';
}

const _ab = new THREE.Vector3(), _ac = new THREE.Vector3(), _ap = new THREE.Vector3();
const _bp = new THREE.Vector3(), _cp = new THREE.Vector3();
function closestPointOnTriangle(p, a, b, c, outPt, outBary) {
  _ab.subVectors(b, a);
  _ac.subVectors(c, a);
  _ap.subVectors(p, a);
  const d1 = _ab.dot(_ap), d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) { outPt.copy(a); outBary[0] = 1; outBary[1] = 0; outBary[2] = 0; return p.distanceToSquared(a); }
  _bp.subVectors(p, b);
  const d3 = _ab.dot(_bp), d4 = _ac.dot(_bp);
  if (d3 >= 0 && d4 <= d3) { outPt.copy(b); outBary[0] = 0; outBary[1] = 1; outBary[2] = 0; return p.distanceToSquared(b); }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    outPt.copy(a).addScaledVector(_ab, v);
    outBary[0] = 1 - v; outBary[1] = v; outBary[2] = 0;
    return p.distanceToSquared(outPt);
  }
  _cp.subVectors(p, c);
  const d5 = _ab.dot(_cp), d6 = _ac.dot(_cp);
  if (d6 >= 0 && d5 <= d6) { outPt.copy(c); outBary[0] = 0; outBary[1] = 0; outBary[2] = 1; return p.distanceToSquared(c); }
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
  const v = vb * denom, w = vc * denom;
  outPt.copy(a).addScaledVector(_ab, v).addScaledVector(_ac, w);
  outBary[0] = 1 - v - w; outBary[1] = v; outBary[2] = w;
  return p.distanceToSquared(outPt);
}

// =============================================================================
// 4. MAIN BAKE PIPELINE
// =============================================================================
const args = process.argv.slice(2);
if (args.length < 2 || args.includes('--help') || args.includes('-h')) {
  console.log(`
Surface Fleck Offline GLB Converter (v0.1.0 — Experimental Prototype)

Usage:
  node converter/bake_flecks_glb.mjs <input.glb> <output.glb> [options]

Options:
  --spacing=0.006          Target world-space Poisson spacing in meters (default: 0.006)
  --face-mult=1.5          Local density multiplier for Face/Head meshes (default: 1.5)
  --smooth=2.4             Same-part bilateral normal smoothing radius multiplier (default: 2.4)
  --color-mode=recommended Color sampling mode: recommended | point | mean | trimmed | median
  --skip-inner=1           Skip inner-lining meshes (1 = skip, 0 = keep)

Example:
  node converter/bake_flecks_glb.mjs my_character.glb my_character_flecks.glb --spacing=0.006 --face-mult=1.5
`);
  process.exit(args.includes('--help') || args.includes('-h') ? 0 : 1);
}
const inGlbPath = args[0];
const outGlbPath = args[1];
const getOpt = (name, def) => {
  const f = args.find((a) => a.startsWith(`--${name}=`));
  return f ? Number(f.split('=')[1]) : def;
};
const getStrOpt = (name, def) => {
  const f = args.find((a) => a.startsWith(`--${name}=`));
  return f ? f.split('=')[1] : def;
};
const SPACING = getOpt('spacing', 0.006);
const FACE_MULT = getOpt('face-mult', 1.5);
const SMOOTH_MULT = getOpt('smooth', 2.4);
const COLOR_PRESET = getStrOpt('color-mode', 'recommended'); // recommended | point | mean | trimmed | median
const SKIP_INNER = getOpt('skip-inner', 1) !== 0;
const MAX_FLECKS = 240000;

const t0 = performance.now();
const inBuf = fs.readFileSync(inGlbPath);
const jsonLen = inBuf.readUInt32LE(12);
const gltf = JSON.parse(inBuf.subarray(20, 20 + jsonLen).toString('utf8'));
const binLen = inBuf.readUInt32LE(20 + jsonLen);
const origBin = inBuf.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + binLen);

// Decode all embedded PNGs once
const decodedImages = (gltf.images || []).map((im) => {
  const bv = gltf.bufferViews[im.bufferView];
  const pngBytes = origBin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  return decodePng(pngBytes);
});

// Build mesh entries for outer meshes (skipping *_InnerLining just like Node A)
const meshEntries = [];
const skippedMeshIndices = new Set();

for (let mi = 0; mi < gltf.meshes.length; mi++) {
  const m = gltf.meshes[mi];
  const partName = m.name || `Part_${mi}`;
  if (SKIP_INNER && /_InnerLining$/i.test(partName)) {
    skippedMeshIndices.add(mi);
    continue;
  }
  const prim = m.primitives[0];
  const pos = readAccessor(gltf, origBin, prim.attributes.POSITION);
  const norm = readAccessor(gltf, origBin, prim.attributes.NORMAL);
  const uv = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(gltf, origBin, prim.attributes.TEXCOORD_0) : null;
  const joints = prim.attributes.JOINTS_0 !== undefined ? readAccessor(gltf, origBin, prim.attributes.JOINTS_0) : null;
  const weights = prim.attributes.WEIGHTS_0 !== undefined ? readAccessor(gltf, origBin, prim.attributes.WEIGHTS_0) : null;
  const indices = prim.indices !== undefined ? readAccessor(gltf, origBin, prim.indices) : null;

  const targets = (prim.targets || []).map((tgt) => readAccessor(gltf, origBin, tgt.POSITION));

  const mat = prim.material !== undefined ? gltf.materials[prim.material] : null;
  const baseFactor = mat?.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1, 1];
  const texIdx = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
  const imgIdx = texIdx !== undefined ? gltf.textures[texIdx].source : -1;
  const texInfo = imgIdx >= 0 ? decodedImages[imgIdx] : null;

  const partColorMode = COLOR_PRESET === 'recommended' ? getDefaultPartColorMode(partName) : COLOR_PRESET;

  meshEntries.push({
    meshIndex: mi,
    name: partName,
    isFacePart: /face|eye|mouth/i.test(partName),
    colorMode: partColorMode,
    pos: pos.data,
    norm: norm.data,
    uv: uv ? uv.data : null,
    joints: joints ? joints.data : null,
    weights: weights ? weights.data : null,
    indices: indices ? indices.data : null,
    vertCount: pos.count,
    triCount: indices ? Math.floor(indices.count / 3) : Math.floor(pos.count / 3),
    targets,
    targetNames: m.extras?.targetNames || null,
    matColor: new THREE.Color(baseFactor[0], baseFactor[1], baseFactor[2]),
    texInfo,
    bakedPoints: [],
  });
}

// Deterministic PRNG matching meshToFlecks.js
let rng = 2718281;
const rand = () => {
  rng = (rng * 16807) % 2147483647;
  return (rng - 1) / 2147483646;
};

const accepted = [];
const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), cr = new THREE.Vector3();
const n0 = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3();
const pRoot = new THREE.Vector3(), nRoot = new THREE.Vector3();
const tmpCol = new THREE.Color();

const smoothInvCell = 1.0 / SPACING;
const globalHash = new Map();
const keyOf = (ix, iy, iz) => ((ix + 512) * 1048576) + ((iy + 512) * 1024) + (iz + 512);

function samplePass(entriesSubset, passSpacing, fleckScale, passMaxFlecks) {
  if (entriesSubset.length === 0) return;
  const triTable = [];
  let totalArea = 0;

  for (const entry of entriesSubset) {
    const texScale = entry.texInfo ? Math.sqrt(entry.texInfo.w * entry.texInfo.h) : 0;
    for (let t = 0; t < entry.triCount; t++) {
      const i0 = entry.indices ? entry.indices[t * 3] : t * 3;
      const i1 = entry.indices ? entry.indices[t * 3 + 1] : t * 3 + 1;
      const i2 = entry.indices ? entry.indices[t * 3 + 2] : t * 3 + 2;
      v0.set(entry.pos[i0 * 3], entry.pos[i0 * 3 + 1], entry.pos[i0 * 3 + 2]);
      v1.set(entry.pos[i1 * 3], entry.pos[i1 * 3 + 1], entry.pos[i1 * 3 + 2]);
      v2.set(entry.pos[i2 * 3], entry.pos[i2 * 3 + 1], entry.pos[i2 * 3 + 2]);
      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      const area = cr.crossVectors(e1, e2).length() * 0.5;
      if (area > 1e-8) {
        let radTexels = 0;
        if (entry.uv && texScale > 0) {
          const du1 = entry.uv[i1 * 2] - entry.uv[i0 * 2], dv1 = entry.uv[i1 * 2 + 1] - entry.uv[i0 * 2 + 1];
          const du2 = entry.uv[i2 * 2] - entry.uv[i0 * 2], dv2 = entry.uv[i2 * 2 + 1] - entry.uv[i0 * 2 + 1];
          const uvArea = 0.5 * Math.abs(du1 * dv2 - dv1 * du2);
          radTexels = Math.min(14.0, 0.5 * passSpacing * Math.sqrt(uvArea / area) * texScale);
        }
        totalArea += area;
        const fn = cr.clone().normalize();
        const maxEdge = Math.max(e1.length(), e2.length(), v1.distanceTo(v2));
        triTable.push({
          entry, i0, i1, i2, radTexels, cdf: totalArea,
          v0r: v0.clone(), v1r: v1.clone(), v2r: v2.clone(),
          fnx: fn.x, fny: fn.y, fnz: fn.z, maxEdge,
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
  const invCell = 1.0 / passSpacing;
  const minDistSq = passSpacing * passSpacing;
  const hashGrid = new Map();
  const sameBoneLayerThresh = passSpacing * 0.24;
  const diffBoneLayerThresh = passSpacing * 0.16;

  function isSameLayerConflict(px, py, pz, entry, nx, ny, nz, domBone, p, distSqLimit) {
    if (p.entry !== entry) return false;
    const ex = px - p.rootPos.x, ey = py - p.rootPos.y, ez = pz - p.rootPos.z;
    if (ex * ex + ey * ey + ez * ez >= distSqLimit) return false;
    if (nx * p.rootNorm.x + ny * p.rootNorm.y + nz * p.rootNorm.z < 0.35) return false;
    const anx = nx + p.rootNorm.x, any = ny + p.rootNorm.y, anz = nz + p.rootNorm.z;
    const alen = Math.hypot(anx, any, anz);
    if (alen > 1e-5) {
      const normSep = Math.abs((ex * anx + ey * any + ez * anz) / alen);
      const layerThresh = (p.domBone === domBone) ? sameBoneLayerThresh : diffBoneLayerThresh;
      if (normSep > layerThresh) return false;
    }
    return true;
  }

  function isFarEnough(px, py, pz, entry, nx, ny, nz, domBone) {
    const cx = Math.floor(px * invCell), cy = Math.floor(py * invCell), cz = Math.floor(pz * invCell);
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
    pRoot.set(
      entry.pos[i0 * 3] * w0 + entry.pos[i1 * 3] * w1 + entry.pos[i2 * 3] * w2,
      entry.pos[i0 * 3 + 1] * w0 + entry.pos[i1 * 3 + 1] * w1 + entry.pos[i2 * 3 + 1] * w2,
      entry.pos[i0 * 3 + 2] * w0 + entry.pos[i1 * 3 + 2] * w1 + entry.pos[i2 * 3 + 2] * w2
    );
    nRoot.set(
      entry.norm[i0 * 3] * w0 + entry.norm[i1 * 3] * w1 + entry.norm[i2 * 3] * w2,
      entry.norm[i0 * 3 + 1] * w0 + entry.norm[i1 * 3 + 1] * w1 + entry.norm[i2 * 3 + 1] * w2,
      entry.norm[i0 * 3 + 2] * w0 + entry.norm[i1 * 3 + 2] * w1 + entry.norm[i2 * 3 + 2] * w2
    ).normalize();

    let domBone = 0;
    if (entry.joints) {
      const bestVi = (w0 >= w1 && w0 >= w2) ? i0 : (w1 >= w2 ? i1 : i2);
      domBone = entry.joints[bestVi * 4];
    }

    if (!targetPt && !isFarEnough(pRoot.x, pRoot.y, pRoot.z, entry, nRoot.x, nRoot.y, nRoot.z, domBone)) return null;

    tmpCol.copy(entry.matColor);
    if (entry.uv && entry.texInfo) {
      const u = entry.uv[i0 * 2] * w0 + entry.uv[i1 * 2] * w1 + entry.uv[i2 * 2] * w2;
      const v = entry.uv[i0 * 2 + 1] * w0 + entry.uv[i1 * 2 + 1] * w1 + entry.uv[i2 * 2 + 1] * w2;
      if (!sampleTextureColor(entry.texInfo, u, v, texCol, entry.colorMode, radTexels)) return null;
      tmpCol.multiply(texCol);
    }

    const sIdx = [0, 0, 0, 0];
    const sWgt = [1, 0, 0, 0];
    if (entry.joints && entry.weights) {
      const boneMap = new Map();
      const verts = [i0, i1, i2], bws = [w0, w1, w2];
      for (let k = 0; k < 3; k++) {
        const vi = verts[k], bw = bws[k];
        if (bw < 1e-5) continue;
        for (let j = 0; j < 4; j++) {
          const wj = entry.weights[vi * 4 + j] * bw;
          if (wj <= 1e-5) continue;
          const bSlot = entry.joints[vi * 4 + j];
          boneMap.set(bSlot, (boneMap.get(bSlot) || 0) + wj);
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
      }
    }

    if (targetPt) {
      targetPt.domBone = sIdx[0];
      targetPt.i0 = i0; targetPt.i1 = i1; targetPt.i2 = i2;
      targetPt.w0 = w0; targetPt.w1 = w1; targetPt.w2 = w2;
      targetPt.rootPos.copy(pRoot);
      targetPt.rootNorm.copy(nRoot);
      targetPt.smoothRootNorm.copy(nRoot);
      targetPt.color.copy(tmpCol);
      targetPt.skinIndex = sIdx;
      targetPt.skinWeight = sWgt;
      return targetPt;
    }

    return {
      entry, domBone: sIdx[0],
      i0, i1, i2, w0, w1, w2,
      rootPos: pRoot.clone(),
      rootNorm: nRoot.clone(),
      smoothRootNorm: nRoot.clone(),
      color: tmpCol.clone(),
      skinIndex: sIdx,
      skinWeight: sWgt,
      worldSize: passSpacing,
      seed: rand(),
    };
  }

  function insertIntoPassGrid(pt) {
    const pKey = keyOf(Math.floor(pt.rootPos.x * invCell), Math.floor(pt.rootPos.y * invCell), Math.floor(pt.rootPos.z * invCell));
    let bucket = hashGrid.get(pKey);
    if (!bucket) { bucket = []; hashGrid.set(pKey, bucket); }
    bucket.push(pt);
  }

  function tryAddCandidate(tri, w0, w1, w2) {
    if (passPoints.length >= passMaxFlecks || (accepted.length + passPoints.length) >= MAX_FLECKS) return false;
    const pt = buildPointOnTriangle(tri, w0, w1, w2, null);
    if (!pt) return false;
    passPoints.push(pt);
    insertIntoPassGrid(pt);
    return true;
  }

  // Stage 1: Blue-noise dart throwing
  for (let c = 0; c < candidateCount && passPoints.length < passMaxFlecks && (accepted.length + passPoints.length) < MAX_FLECKS; c++) {
    const tri = pickTri(rand());
    const r1 = Math.sqrt(rand()), r2 = rand();
    tryAddCandidate(tri, 1 - r1, r1 * (1 - r2), r1 * r2);
  }

  // Stage 2A: Deterministic saturation sweep
  function saturateSweep() {
    const invSubStep = 1.0 / (passSpacing * 0.62);
    for (let t = 0; t < triTable.length; t++) {
      if (passPoints.length >= passMaxFlecks || (accepted.length + passPoints.length) >= MAX_FLECKS) break;
      const tri = triTable[t];
      const nSub = Math.min(18, Math.max(1, Math.ceil(tri.maxEdge * invSubStep)));
      if (nSub === 1) {
        tryAddCandidate(tri, 1 / 3, 1 / 3, 1 / 3);
      } else {
        const invN = 1.0 / nSub;
        for (let a = 0; a < nSub; a++) {
          for (let b = 0; b < nSub - a; b++) {
            const j1 = (rand() - 0.5) * 0.22, j2 = (rand() - 0.5) * 0.22;
            let u = (a + 1 / 3 + j1) * invN, v = (b + 1 / 3 + j2) * invN;
            if (u < 0) u = 0;
            if (v < 0) v = 0;
            if (u + v > 1) { u = (a + 1 / 3) * invN; v = (b + 1 / 3) * invN; }
            tryAddCandidate(tri, 1 - u - v, u, v);
            if (a + b + 1 < nSub) {
              const u2 = (a + 2 / 3) * invN, v2 = (b + 2 / 3) * invN;
              if (u2 + v2 <= 1) tryAddCandidate(tri, 1 - u2 - v2, u2, v2);
            }
          }
        }
      }
    }
  }
  saturateSweep();

  // Stage 3: 2-pass mesh-constrained surface relaxation
  const invTriCell = 1.0 / (passSpacing * 1.35);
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
          let b = grid.get(k);
          if (!b) { b = []; grid.set(k, b); }
          b.push(tri);
        }
      }
    }
  }

  const eqDist = passSpacing * 1.14;
  const eqDistSq = eqDist * eqDist;
  const maxStep = passSpacing * 0.26;
  const maxProjDistSq = (passSpacing * 0.42) * (passSpacing * 0.42);
  const candPos = new THREE.Vector3(), projPt = new THREE.Vector3(), bestPt = new THREE.Vector3();
  const tmpBary = [0, 0, 0], bestBary = [0, 0, 0];
  const relaxX = new Float32Array(passPoints.length);
  const relaxY = new Float32Array(passPoints.length);
  const relaxZ = new Float32Array(passPoints.length);

  for (let iter = 0; iter < 2; iter++) {
    hashGrid.clear();
    for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);
    for (let i = 0; i < passPoints.length; i++) {
      const p = passPoints[i];
      const px = p.rootPos.x, py = p.rootPos.y, pz = p.rootPos.z;
      const nx = p.rootNorm.x, ny = p.rootNorm.y, nz = p.rootNorm.z;
      const cx = Math.floor(px * invCell), cy = Math.floor(py * invCell), cz = Math.floor(pz * invCell);
      let fx = 0, fy = 0, fz = 0, wSum = 0;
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
              const ex = px - q.rootPos.x, ey = py - q.rootPos.y, ez = pz - q.rootPos.z;
              const d = Math.hypot(ex, ey, ez);
              if (d < 1e-6) continue;
              const push = (eqDist - d) / eqDist;
              const w = push * push;
              fx += (ex / d) * w; fy += (ey / d) * w; fz += (ez / d) * w; wSum += w;
            }
          }
        }
      }
      if (wSum > 1e-5) {
        const fn = fx * nx + fy * ny + fz * nz;
        fx -= nx * fn; fy -= ny * fn; fz -= nz * fn;
        const flen = Math.hypot(fx, fy, fz);
        if (flen > 1e-6) {
          const stepLen = Math.min(maxStep, (flen / (wSum + 0.5)) * passSpacing * 0.45);
          relaxX[i] = (fx / flen) * stepLen; relaxY[i] = (fy / flen) * stepLen; relaxZ[i] = (fz / flen) * stepLen;
        } else { relaxX[i] = relaxY[i] = relaxZ[i] = 0; }
      } else { relaxX[i] = relaxY[i] = relaxZ[i] = 0; }
    }

    for (let i = 0; i < passPoints.length; i++) {
      const ox = relaxX[i], oy = relaxY[i], oz = relaxZ[i];
      if (ox * ox + oy * oy + oz * oz < 1e-12) continue;
      const p = passPoints[i];
      candPos.set(p.rootPos.x + ox, p.rootPos.y + oy, p.rootPos.z + oz);
      const grid = triGridByEntry.get(p.entry);
      if (!grid) continue;
      const tx = Math.floor(candPos.x * invTriCell), ty = Math.floor(candPos.y * invTriCell), tz = Math.floor(candPos.z * invTriCell);
      let bestTri = null, bestDistSq = maxProjDistSq;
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
                bestDistSq = dSq; bestTri = tri; bestPt.copy(projPt);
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

  // Stage 2B: Post-relaxation saturation sweep
  hashGrid.clear();
  for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);
  saturateSweep();

  // Stage 4: Zero-inflation local density-adaptive scale centered on actual meanGap
  hashGrid.clear();
  for (let i = 0; i < passPoints.length; i++) insertIntoPassGrid(passPoints[i]);
  const nnMaxDistSq = (passSpacing * 1.95) * (passSpacing * 1.95);
  const localGaps = new Float32Array(passPoints.length);
  let gapSum = 0, gapCnt = 0;
  for (let i = 0; i < passPoints.length; i++) {
    const p = passPoints[i];
    const px = p.rootPos.x, py = p.rootPos.y, pz = p.rootPos.z;
    const nx = p.rootNorm.x, ny = p.rootNorm.y, nz = p.rootNorm.z;
    const cx = Math.floor(px * invCell), cy = Math.floor(py * invCell), cz = Math.floor(pz * invCell);
    let d1 = 1e9, d2 = 1e9, d3 = 1e9, d4 = 1e9, nFound = 0;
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
            const ex = px - q.rootPos.x, ey = py - q.rootPos.y, ez = pz - q.rootPos.z;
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
    if (nFound >= 4) { const g = 0.5 * (Math.sqrt(d3) + Math.sqrt(d4)); localGaps[i] = g; gapSum += g; gapCnt++; }
    else if (nFound >= 2) { localGaps[i] = Math.sqrt(nFound === 3 ? d3 : d2); }
    else { localGaps[i] = -1; }
  }
  const meanGap = gapCnt > 0 ? (gapSum / gapCnt) : (passSpacing * 1.28);
  for (let i = 0; i < passPoints.length; i++) {
    const p = passPoints[i];
    const g = localGaps[i];
    let localMult = 1.06;
    if (g > 0) localMult = Math.max(0.95, Math.min(1.24, 1.0 + (g / meanGap - 1.0) * 0.90));
    p.localMult = localMult;
    p.worldSize = passSpacing * localMult;
    accepted.push(p);
    p.entry.bakedPoints.push(p);

    const gKey = keyOf(Math.floor(p.rootPos.x * smoothInvCell), Math.floor(p.rootPos.y * smoothInvCell), Math.floor(p.rootPos.z * smoothInvCell));
    let gBucket = globalHash.get(gKey);
    if (!gBucket) { gBucket = []; globalHash.set(gKey, gBucket); }
    gBucket.push(p);
  }
}

if (FACE_MULT > 1.05) {
  samplePass(meshEntries.filter((e) => !e.isFacePart), SPACING, 1.0, Math.floor(MAX_FLECKS * 0.82));
  samplePass(meshEntries.filter((e) => e.isFacePart), SPACING / FACE_MULT, 1.0 / FACE_MULT, MAX_FLECKS - accepted.length);
} else {
  samplePass(meshEntries, SPACING, 1.0, MAX_FLECKS);
}

// Bilateral same-part normal smoothing (zero back-face pollution, full slider span)
if (SMOOTH_MULT > 0.05 && accepted.length > 0) {
  const smoothR = SPACING * SMOOTH_MULT;
  const smoothRSq = smoothR * smoothR;
  const span = Math.min(8, Math.ceil(smoothR * smoothInvCell));
  const accN = new THREE.Vector3();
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
            accN.addScaledVector(q.rootNorm, (1.0 - Math.sqrt(dSq) / smoothR) * (dotN * dotN));
          }
        }
      }
    }
    if (accN.lengthSq() > 1e-5) p.smoothRootNorm.copy(accN).normalize();
  }
}

// =============================================================================
// 5. EMIT CLEAN STANDARD GLB (PRESERVING ALL NODES, SKINS, ANIMATIONS & MORPHS!)
// =============================================================================
const newBinChunks = [];
let binCursor = 0;

function pad4(n) { return (n + 3) & ~3; }
function appendBufferView(typedArr, target) {
  const bytes = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
  const byteOffset = binCursor;
  const padded = pad4(bytes.length);
  newBinChunks.push(bytes);
  if (padded > bytes.length) newBinChunks.push(Buffer.alloc(padded - bytes.length));
  binCursor += padded;
  const bv = { buffer: 0, byteOffset, byteLength: bytes.length };
  if (target) bv.target = target;
  newGltf.bufferViews.push(bv);
  return newGltf.bufferViews.length - 1;
}

function appendAccessor(typedArr, componentType, type, target, computeMinMax = false) {
  const bvIdx = appendBufferView(typedArr, target);
  const nComp = TYPE_COMPONENTS[type];
  const count = typedArr.length / nComp;
  const acc = { bufferView: bvIdx, componentType, count, type };
  if (computeMinMax && count > 0) {
    const mn = new Array(nComp).fill(Infinity);
    const mx = new Array(nComp).fill(-Infinity);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < nComp; c++) {
        const val = typedArr[i * nComp + c];
        if (val < mn[c]) mn[c] = val;
        if (val > mx[c]) mx[c] = val;
      }
    }
    acc.min = mn;
    acc.max = mx;
  }
  newGltf.accessors.push(acc);
  return newGltf.accessors.length - 1;
}

// Copy ONLY the accessors used by skins & animations from origBin so file stays clean & compact!
const newGltf = {
  asset: { version: '2.0', generator: 'Surface Fleck Rendering Offline Baker v0.1.0' },
  scene: gltf.scene ?? 0,
  scenes: structuredClone(gltf.scenes),
  nodes: structuredClone(gltf.nodes),
  materials: [
    {
      name: 'PixelFleckMat',
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.0, roughnessFactor: 1.0 },
    },
  ],
  meshes: [],
  skins: structuredClone(gltf.skins || []),
  animations: structuredClone(gltf.animations || []),
  accessors: [],
  bufferViews: [],
  buffers: [{ byteLength: 0 }],
};

// Remap skin & animation accessors cleanly
const origAccRemap = new Map();
function copyOrigAccessor(oldIdx) {
  if (origAccRemap.has(oldIdx)) return origAccRemap.get(oldIdx);
  const oldAcc = gltf.accessors[oldIdx];
  const oldBv = gltf.bufferViews[oldAcc.bufferView];
  const nComp = TYPE_COMPONENTS[oldAcc.type];
  const cBytes = COMP_BYTES[oldAcc.componentType];
  const rawLen = oldAcc.count * nComp * cBytes;
  const stride = oldBv.byteStride || (nComp * cBytes);
  const srcBase = (oldBv.byteOffset || 0) + (oldAcc.byteOffset || 0);
  const packed = Buffer.allocUnsafe(rawLen);
  if (stride === nComp * cBytes) {
    origBin.copy(packed, 0, srcBase, srcBase + rawLen);
  } else {
    for (let i = 0; i < oldAcc.count; i++) {
      origBin.copy(packed, i * nComp * cBytes, srcBase + i * stride, srcBase + i * stride + nComp * cBytes);
    }
  }
  const byteOffset = binCursor;
  const padded = pad4(packed.length);
  newBinChunks.push(packed);
  if (padded > packed.length) newBinChunks.push(Buffer.alloc(padded - packed.length));
  binCursor += padded;
  const newBvIdx = newGltf.bufferViews.length;
  newGltf.bufferViews.push({ buffer: 0, byteOffset, byteLength: packed.length });
  const newAcc = {
    bufferView: newBvIdx,
    componentType: oldAcc.componentType,
    count: oldAcc.count,
    type: oldAcc.type,
  };
  if (oldAcc.min) newAcc.min = oldAcc.min;
  if (oldAcc.max) newAcc.max = oldAcc.max;
  if (oldAcc.normalized) newAcc.normalized = true;
  const newIdx = newGltf.accessors.length;
  newGltf.accessors.push(newAcc);
  origAccRemap.set(oldIdx, newIdx);
  return newIdx;
}

for (const sk of newGltf.skins) {
  if (sk.inverseBindMatrices !== undefined) sk.inverseBindMatrices = copyOrigAccessor(sk.inverseBindMatrices);
}
for (const anim of newGltf.animations) {
  for (const smp of anim.samplers) {
    smp.input = copyOrigAccessor(smp.input);
    smp.output = copyOrigAccessor(smp.output);
  }
}

// Build baked 4-vertex-per-fleck meshes (with tiny 0.1mm micro-quad so Godot never strips degenerate tris!)
const CORNERS = [
  [-0.5, -0.5],
  [+0.5, -0.5],
  [+0.5, +0.5],
  [-0.5, +0.5],
];
const MICRO_EPS = 0.0001; // 0.1 mm non-degenerate micro-triangle
const tAxis = new THREE.Vector3(), bAxis = new THREE.Vector3(), upRef = new THREE.Vector3();

const entryByMeshIdx = new Map(meshEntries.map((e) => [e.meshIndex, e]));
const newMeshIndexByOld = new Map();

for (let mi = 0; mi < gltf.meshes.length; mi++) {
  const entry = entryByMeshIdx.get(mi);
  if (!entry || entry.bakedPoints.length === 0) continue;

  const pts = entry.bakedPoints;
  const nF = pts.length;
  const nV = nF * 4;
  const nI = nF * 6;

  const posArr = new Float32Array(nV * 3);
  const normArr = new Float32Array(nV * 3);
  const colArr = new Float32Array(nV * 4);
  const uv0Arr = new Float32Array(nV * 2);
  const uv1Arr = new Float32Array(nV * 2);
  const jntArr = new Uint16Array(nV * 4);
  const wgtArr = new Float32Array(nV * 4);
  const idxArr = new Uint32Array(nI);

  const nTargets = entry.targets.length;
  const targetArrs = Array.from({ length: nTargets }, () => new Float32Array(nV * 3));

  for (let f = 0; f < nF; f++) {
    const p = pts[f];
    const N = p.smoothRootNorm;
    if (Math.abs(N.y) < 0.9) upRef.set(0, 1, 0);
    else upRef.set(1, 0, 0);
    tAxis.crossVectors(upRef, N).normalize();
    bAxis.crossVectors(N, tAxis).normalize();

    // Interpolate all Morph Targets once per fleck
    const mDx = new Float32Array(nTargets);
    const mDy = new Float32Array(nTargets);
    const mDz = new Float32Array(nTargets);
    for (let m = 0; m < nTargets; m++) {
      const td = entry.targets[m].data;
      mDx[m] = td[p.i0 * 3] * p.w0 + td[p.i1 * 3] * p.w1 + td[p.i2 * 3] * p.w2;
      mDy[m] = td[p.i0 * 3 + 1] * p.w0 + td[p.i1 * 3 + 1] * p.w1 + td[p.i2 * 3 + 1] * p.w2;
      mDz[m] = td[p.i0 * 3 + 2] * p.w0 + td[p.i1 * 3 + 2] * p.w1 + td[p.i2 * 3 + 2] * p.w2;
    }

    const vBase = f * 4;
    for (let c = 0; c < 4; c++) {
      const vi = vBase + c;
      const cx = CORNERS[c][0], cy = CORNERS[c][1];
      posArr[vi * 3]     = p.rootPos.x + (tAxis.x * cx + bAxis.x * cy) * MICRO_EPS;
      posArr[vi * 3 + 1] = p.rootPos.y + (tAxis.y * cx + bAxis.y * cy) * MICRO_EPS;
      posArr[vi * 3 + 2] = p.rootPos.z + (tAxis.z * cx + bAxis.z * cy) * MICRO_EPS;

      normArr[vi * 3]     = N.x;
      normArr[vi * 3 + 1] = N.y;
      normArr[vi * 3 + 2] = N.z;

      colArr[vi * 4]     = p.color.r;
      colArr[vi * 4 + 1] = p.color.g;
      colArr[vi * 4 + 2] = p.color.b;
      colArr[vi * 4 + 3] = 1.0;

      uv0Arr[vi * 2]     = cx;
      uv0Arr[vi * 2 + 1] = cy;

      uv1Arr[vi * 2]     = p.worldSize;
      uv1Arr[vi * 2 + 1] = p.seed;

      jntArr[vi * 4]     = p.skinIndex[0];
      jntArr[vi * 4 + 1] = p.skinIndex[1];
      jntArr[vi * 4 + 2] = p.skinIndex[2];
      jntArr[vi * 4 + 3] = p.skinIndex[3];

      wgtArr[vi * 4]     = p.skinWeight[0];
      wgtArr[vi * 4 + 1] = p.skinWeight[1];
      wgtArr[vi * 4 + 2] = p.skinWeight[2];
      wgtArr[vi * 4 + 3] = p.skinWeight[3];

      for (let m = 0; m < nTargets; m++) {
        targetArrs[m][vi * 3]     = mDx[m];
        targetArrs[m][vi * 3 + 1] = mDy[m];
        targetArrs[m][vi * 3 + 2] = mDz[m];
      }
    }

    const iBase = f * 6;
    idxArr[iBase]     = vBase;
    idxArr[iBase + 1] = vBase + 1;
    idxArr[iBase + 2] = vBase + 2;
    idxArr[iBase + 3] = vBase;
    idxArr[iBase + 4] = vBase + 2;
    idxArr[iBase + 5] = vBase + 3;
  }

  const prim = {
    attributes: {
      POSITION:   appendAccessor(posArr,  5126, 'VEC3', 34962, true),
      NORMAL:     appendAccessor(normArr, 5126, 'VEC3', 34962, false),
      COLOR_0:    appendAccessor(colArr,  5126, 'VEC4', 34962, false),
      TEXCOORD_0: appendAccessor(uv0Arr,  5126, 'VEC2', 34962, false),
      TEXCOORD_1: appendAccessor(uv1Arr,  5126, 'VEC2', 34962, false),
      JOINTS_0:   appendAccessor(jntArr,  5123, 'VEC4', 34962, false),
      WEIGHTS_0:  appendAccessor(wgtArr,  5126, 'VEC4', 34962, false),
    },
    indices: appendAccessor(idxArr, 5125, 'SCALAR', 34963, false),
    material: 0,
  };

  if (nTargets > 0) {
    prim.targets = targetArrs.map((arr) => ({
      POSITION: appendAccessor(arr, 5126, 'VEC3', 34962, true),
    }));
  }

  const meshDef = { name: entry.name, primitives: [prim] };
  if (nTargets > 0) {
    meshDef.weights = new Array(nTargets).fill(0.0);
    if (entry.targetNames) meshDef.extras = { targetNames: entry.targetNames };
  }
  const newMi = newGltf.meshes.length;
  newGltf.meshes.push(meshDef);
  newMeshIndexByOld.set(mi, newMi);
}

// Update node mesh indices without renumbering nodes (preserves all skin joints & animation targets!)
for (const node of newGltf.nodes) {
  if (node.mesh !== undefined) {
    if (newMeshIndexByOld.has(node.mesh)) {
      node.mesh = newMeshIndexByOld.get(node.mesh);
    } else {
      delete node.mesh;
      delete node.skin;
    }
  }
}

newGltf.buffers[0].byteLength = binCursor;
const jsonStr = JSON.stringify(newGltf);
const jsonBytes = Buffer.from(jsonStr, 'utf8');
const jsonPad = pad4(jsonBytes.length);
const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad - jsonBytes.length, 0x20)]);
const binChunk = Buffer.concat(newBinChunks);
const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;

const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); // 'glTF'
header.writeUInt32LE(2, 4);
header.writeUInt32LE(totalLen, 8);

const jHdr = Buffer.alloc(8);
jHdr.writeUInt32LE(jsonChunk.length, 0);
jHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

const bHdr = Buffer.alloc(8);
bHdr.writeUInt32LE(binChunk.length, 0);
bHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

fs.mkdirSync(path.dirname(outGlbPath), { recursive: true });
fs.writeFileSync(outGlbPath, Buffer.concat([header, jHdr, jsonChunk, bHdr, binChunk]));

const ms = (performance.now() - t0).toFixed(1);
let sMin = 1e9, sMax = 0, sSum = 0;
for (const p of accepted) { if (p.localMult < sMin) sMin = p.localMult; if (p.localMult > sMax) sMax = p.localMult; sSum += p.localMult; }
console.log(`BAKED FLECKS GLB OK: ${outGlbPath} (${(totalLen / 1048576).toFixed(2)} MB) in ${ms}ms`);
console.log(`Total flecks: ${accepted.length} (verts=${accepted.length * 4}, tris=${accepted.length * 2}) | localScale min=${sMin.toFixed(3)} avg=${(sSum / accepted.length).toFixed(3)} max=${sMax.toFixed(3)}`);
for (const e of meshEntries) {
  console.log(`  - ${e.name}: ${e.bakedPoints.length} flecks, targets=${e.targets.length}`);
}
