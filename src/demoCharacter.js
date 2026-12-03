/**
 * Built-in 100% Procedural Rigged & Animated Demo Character ("Pixel Traveler")
 * Zero third-party copyrighted assets — constructed cleanly from Three.js geometries,
 * procedural 2D canvas textures, a 13-bone articulated skeleton, and Idle / Walk / Run clips.
 *
 * Designed specifically to showcase every aspect of Surface Fleck Rendering:
 *  - Demo_Face   : triggers local face density boost + crisp single-point eye highlight sampling
 *  - Demo_Hair   : triggers linear area-mean color sampling with layered tips
 *  - Demo_Outfit : triggers linear trimmed-mean sampling (filtering fine dark outfit seam lines!)
 *  - Demo_Cape   : triggers skeletal deformation across torso + shoulders
 */
import * as THREE from 'three';
import { createAnimeReferenceMaterial } from './shaders.js';

function mergeBufferGeometries(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geos) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const skinI = new Uint16Array(totalVerts * 4);
  const skinW = new Float32Array(totalVerts * 4);
  const indices = new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    const si = g.attributes.skinIndex;
    const sw = g.attributes.skinWeight;
    const vc = p.count;

    for (let i = 0; i < vc; i++) {
      pos[(vOff + i) * 3] = p.getX(i);
      pos[(vOff + i) * 3 + 1] = p.getY(i);
      pos[(vOff + i) * 3 + 2] = p.getZ(i);
      norm[(vOff + i) * 3] = n ? n.getX(i) : 0;
      norm[(vOff + i) * 3 + 1] = n ? n.getY(i) : 1;
      norm[(vOff + i) * 3 + 2] = n ? n.getZ(i) : 0;
      uv[(vOff + i) * 2] = u ? u.getX(i) : 0.5;
      uv[(vOff + i) * 2 + 1] = u ? u.getY(i) : 0.5;
      for (let k = 0; k < 4; k++) {
        skinI[(vOff + i) * 4 + k] = si ? si.array[i * 4 + k] : 0;
        skinW[(vOff + i) * 4 + k] = sw ? sw.array[i * 4 + k] : (k === 0 ? 1 : 0);
      }
    }

    if (g.index) {
      for (let i = 0; i < g.index.count; i++) {
        indices[iOff + i] = g.index.getX(i) + vOff;
      }
      iOff += g.index.count;
    } else {
      for (let i = 0; i < vc; i++) {
        indices[iOff + i] = vOff + i;
      }
      iOff += vc;
    }
    vOff += vc;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinI, 4));
  out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinW, 4));
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  return out;
}

function assignSingleBone(geo, boneIdx) {
  const vc = geo.attributes.position.count;
  const si = new Uint16Array(vc * 4);
  const sw = new Float32Array(vc * 4);
  for (let i = 0; i < vc; i++) {
    si[i * 4] = boneIdx;
    sw[i * 4] = 1.0;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  return geo;
}

function assignVerticalBlend(geo, yMin, yMax, boneLow, boneHigh) {
  const pos = geo.attributes.position;
  const vc = pos.count;
  const si = new Uint16Array(vc * 4);
  const sw = new Float32Array(vc * 4);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < vc; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - yMin) / span));
    si[i * 4] = boneLow;
    si[i * 4 + 1] = boneHigh;
    sw[i * 4] = 1.0 - t;
    sw[i * 4 + 1] = t;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  return geo;
}

function makeFaceTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');

  // Warm anime peach-cream skin base
  ctx.fillStyle = '#ffe5d4';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle top hair shadow gradient on forehead
  const gFore = ctx.createLinearGradient(0, 0, 0, 210);
  gFore.addColorStop(0, '#f3c6b2');
  gFore.addColorStop(1, 'rgba(255,229,212,0)');
  ctx.fillStyle = gFore;
  ctx.fillRect(0, 0, 512, 210);

  // Sphere UV: +Z faces u=0.25 on default SphereGeometry (rotated -PI/2 so +Z sits cleanly at u=0.50, x=256!)
  // Soft rosy cheek blush
  for (const cx of [198, 314]) {
    const gb = ctx.createRadialGradient(cx, 304, 4, cx, 304, 28);
    gb.addColorStop(0, 'rgba(255, 132, 146, 0.52)');
    gb.addColorStop(1, 'rgba(255, 132, 146, 0)');
    ctx.fillStyle = gb;
    ctx.beginPath();
    ctx.arc(cx, 304, 28, 0, Math.PI * 2);
    ctx.fill();
  }

  // Expressive anime eyes (cyan-indigo gradient irises + crisp white specular highlights + dark upper lashes)
  for (const side of [-1, 1]) {
    const ex = 256 + side * 48;
    const ey = 266;

    // Eyebrow
    ctx.strokeStyle = '#6c4f63';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - 19, ey - 33);
    ctx.quadraticCurveTo(ex, ey - 40, ex + 19, ey - 32);
    ctx.stroke();

    // Sclera
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(ex, ey, 22, 23, 0, 0, Math.PI * 2);
    ctx.fill();

    // Iris gradient (deep sapphire top -> vivid aqua bottom)
    const gi = ctx.createLinearGradient(ex, ey - 20, ex, ey + 20);
    gi.addColorStop(0, '#273b8a');
    gi.addColorStop(0.5, '#3b82d8');
    gi.addColorStop(1, '#6ef2ec');
    ctx.fillStyle = gi;
    ctx.beginPath();
    ctx.ellipse(ex, ey + 1, 15, 19, 0, 0, Math.PI * 2);
    ctx.fill();

    // Dark pupil
    ctx.fillStyle = '#182148';
    ctx.beginPath();
    ctx.ellipse(ex, ey + 1, 7, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp specular catchlights
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex - 6, ey - 8, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex + 6, ey + 7, 2.8, 0, Math.PI * 2);
    ctx.fill();

    // Bold upper eyelash arc
    ctx.strokeStyle = '#251a2a';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(ex - 23, ey - 4);
    ctx.quadraticCurveTo(ex, ey - 27, ex + 24, ey - 3);
    ctx.stroke();
  }

  // Gentle nose dot & friendly smile
  ctx.fillStyle = '#d99f8c';
  ctx.beginPath();
  ctx.arc(256, 304, 2.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#b26868';
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(243, 330);
  ctx.quadraticCurveTo(256, 340, 269, 330);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeHairTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  // Luminous silver-lavender crown fading to rose-pink hair tips
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, '#f7eef5');
  g.addColorStop(0.55, '#ebd6e8');
  g.addColorStop(0.85, '#e89bb8');
  g.addColorStop(1.0, '#d8789f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  // Soft vertical hair strand highlights
  for (let x = 0; x < 256; x += 12) {
    ctx.fillStyle = x % 24 === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(130,90,140,0.10)';
    ctx.fillRect(x, 0, 5, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeOutfitTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  // Crisp anime white tunic top + rich royal-blue skirt + gold trim + thin dark seam lines (tests trimmed-mean!)
  ctx.fillStyle = '#f8f9fc';
  ctx.fillRect(0, 0, 512, 270);
  ctx.fillStyle = '#2d62b8';
  ctx.fillRect(0, 270, 512, 242);

  // Gold embroidered waistband & skirt hem trim
  ctx.fillStyle = '#eab348';
  ctx.fillRect(0, 256, 512, 24);
  ctx.fillRect(0, 476, 512, 16);

  // Decorative dark seam lines & front buttons (cleanly handled by trimmed-mean UV sampling!)
  ctx.fillStyle = '#1e2538';
  ctx.fillRect(253, 20, 6, 236);
  for (const by of [90, 155, 215]) {
    ctx.fillStyle = '#eab348';
    ctx.beginPath();
    ctx.arc(256, by, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6c4c1b';
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  // Subtle teal diagonal strap & bright cyan emblem
  ctx.fillStyle = '#1fb5c7';
  ctx.fillRect(0, 320, 512, 22);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCapeTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, '#3876d4');
  g.addColorStop(0.65, '#2b55a8');
  g.addColorStop(1.0, '#1e3a7a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  // Warm coral-gold border stripe along cape bottom
  ctx.fillStyle = '#f0874c';
  ctx.fillRect(0, 218, 256, 18);
  ctx.fillStyle = '#f4d36a';
  ctx.fillRect(0, 238, 256, 10);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSolidTexture(hexA, hexB = null) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (hexB) {
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, hexA);
    g.addColorStop(1, hexB);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = hexA;
  }
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createDemoCharacterAsset(sharedUniforms) {
  const root = new THREE.Group();
  root.name = 'DemoCharacterRoot';

  const scene = new THREE.Group();
  scene.name = 'PixelTraveler';
  root.add(scene);

  // --- 1. Articulated 13-Bone Skeleton (total height ~1.62 m) ---
  // 0:Hips, 1:Spine, 2:Chest, 3:Head,
  // 4:ArmL, 5:ForeArmL, 6:ArmR, 7:ForeArmR,
  // 8:ThighL, 9:ShinL, 10:ThighR, 11:ShinR, 12:CapeTail
  const bones = [];
  const mkBone = (name, x, y, z, parentIdx = -1) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    if (parentIdx >= 0) bones[parentIdx].add(b);
    else scene.add(b);
    bones.push(b);
    return bones.length - 1;
  };

  const bHips     = mkBone('Hips',      0.00, 0.88, 0.00, -1);
  const bSpine    = mkBone('Spine',     0.00, 0.16, 0.00, bHips);
  const bChest    = mkBone('Chest',     0.00, 0.22, 0.00, bSpine);
  const bHead     = mkBone('Head',      0.00, 0.22, 0.00, bChest);
  const bArmL     = mkBone('ArmL',      0.19, 0.04, 0.00, bChest);
  const bForeArmL = mkBone('ForeArmL',  0.00, -0.25, 0.00, bArmL);
  const bArmR     = mkBone('ArmR',     -0.19, 0.04, 0.00, bChest);
  const bForeArmR = mkBone('ForeArmR',  0.00, -0.25, 0.00, bArmR);
  const bThighL   = mkBone('ThighL',    0.10, -0.04, 0.00, bHips);
  const bShinL    = mkBone('ShinL',     0.00, -0.40, 0.00, bThighL);
  const bThighR   = mkBone('ThighR',   -0.10, -0.04, 0.00, bHips);
  const bShinR    = mkBone('ShinR',     0.00, -0.40, 0.00, bThighR);
  const bCapeTail = mkBone('CapeTail',  0.00, 0.04, -0.10, bChest);

  scene.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  // Share single articulated skeleton across all SkinnedMesh parts
  const buildSkinned = (name, geo, mat) => {
    const mesh = new THREE.SkinnedMesh(geo, mat);
    mesh.name = name;
    mesh.bind(skeleton);
    scene.add(mesh);
    return mesh;
  };

  // --- 2. Build Stylized Geometry Parts in World Bind Pose ---
  // A. Demo_Face (head sphere + neck + ears -> triggers 1.5x face density + sharp eye point sampling!)
  const headSphere = new THREE.SphereGeometry(0.145, 28, 22);
  headSphere.rotateY(-Math.PI * 0.5); // align UV center u=0.5 directly with +Z front!
  headSphere.scale(0.95, 1.04, 0.96);
  headSphere.translate(0, 1.48, 0.01);
  assignSingleBone(headSphere, bHead);

  const neckCyl = new THREE.CylinderGeometry(0.046, 0.052, 0.12, 14);
  neckCyl.translate(0, 1.32, 0.0);
  assignVerticalBlend(neckCyl, 1.26, 1.38, bChest, bHead);

  const faceGeo = mergeBufferGeometries([headSphere, neckCyl]);
  const faceMat = createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeFaceTexture() }), sharedUniforms);
  buildSkinned('Demo_Face', faceGeo, faceMat);

  // B. Demo_Hair (sleek tilted hair cap leaving eyes 100% visible + smooth organic teardrop bangs/side-locks!)
  const hairParts = [];
  const cap = new THREE.SphereGeometry(0.158, 28, 20, 0, Math.PI * 2, 0, Math.PI * 0.50);
  cap.scale(0.99, 1.02, 1.03);
  cap.rotateX(-0.34); // tilts cleanly back off forehead so eyes & eyebrows show unobstructed!
  cap.translate(0, 1.495, -0.008);
  hairParts.push(assignSingleBone(cap, bHead));

  // Organic curved teardrop hair locks (zero flat cone bases!) tucked smoothly into the crown
  const addSmoothLock = (x, y, z, rx, ry, rz, tiltX, tiltZ) => {
    const g = new THREE.SphereGeometry(1.0, 12, 10);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const py = pos.getY(i);
      // Taper bottom half smoothly into a soft pointed hair tip
      const taper = py < 0 ? Math.max(0.18, 1.0 + py * 0.82) : (1.0 - py * 0.15);
      pos.setXYZ(i, pos.getX(i) * rx * taper, py * ry, pos.getZ(i) * rz * taper);
    }
    g.computeVertexNormals();
    g.rotateX(tiltX);
    g.rotateZ(tiltZ);
    g.translate(x, y, z);
    hairParts.push(assignSingleBone(g, bHead));
  };

  // Delicate forehead bangs framing above the eyebrows (NEVER blocking the eyes!)
  addSmoothLock(-0.072, 1.565, 0.120, 0.036, 0.072, 0.026, -0.18,  0.22);
  addSmoothLock(-0.024, 1.575, 0.132, 0.032, 0.064, 0.024, -0.22,  0.07);
  addSmoothLock( 0.026, 1.575, 0.132, 0.034, 0.066, 0.024, -0.22, -0.08);
  addSmoothLock( 0.074, 1.565, 0.120, 0.036, 0.072, 0.026, -0.18, -0.22);
  // Framing side locks tucking softly past cheeks
  addSmoothLock(-0.136, 1.455, 0.052, 0.040, 0.145, 0.036,  0.04,  0.14);
  addSmoothLock( 0.136, 1.455, 0.052, 0.040, 0.145, 0.036,  0.04, -0.14);
  addSmoothLock(-0.148, 1.440, -0.025, 0.048, 0.165, 0.045, -0.06,  0.10);
  addSmoothLock( 0.148, 1.440, -0.025, 0.048, 0.165, 0.045, -0.06, -0.10);
  // Full layered back hair volume
  addSmoothLock(-0.092, 1.430, -0.115, 0.062, 0.175, 0.055, -0.12,  0.08);
  addSmoothLock( 0.000, 1.425, -0.132, 0.072, 0.185, 0.060, -0.14,  0.00);
  addSmoothLock( 0.092, 1.430, -0.115, 0.062, 0.175, 0.055, -0.12, -0.08);

  const hairGeo = mergeBufferGeometries(hairParts);
  const hairMat = createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeHairTexture() }), sharedUniforms);
  buildSkinned('Demo_Hair', hairGeo, hairMat);

  // C. Demo_Outfit (tunic torso + flared pleated skirt + rounded shoulder sleeves)
  const outfitParts = [];
  const torso = new THREE.CylinderGeometry(0.140, 0.112, 0.38, 24, 6);
  torso.rotateY(-Math.PI * 0.5); // align front buttons & center seam directly with +Z!
  torso.scale(1.04, 1.0, 0.78);
  torso.translate(0, 1.10, 0.0);
  outfitParts.push(assignVerticalBlend(torso, 0.90, 1.28, bSpine, bChest));

  const skirt = new THREE.CylinderGeometry(0.125, 0.305, 0.36, 28, 6);
  skirt.rotateY(-Math.PI * 0.5);
  skirt.scale(1.04, 1.0, 0.92);
  skirt.translate(0, 0.76, 0.0);
  outfitParts.push(assignVerticalBlend(skirt, 0.58, 0.94, bHips, bSpine));

  // Sleeves with smooth rounded shoulders (zero sharp cylinder tops!)
  for (const [side, bUp, bLo] of [[1, bArmL, bForeArmL], [-1, bArmR, bForeArmR]]) {
    const shoulder = new THREE.SphereGeometry(0.058, 14, 10);
    shoulder.translate(side * 0.185, 1.285, 0.0);
    outfitParts.push(assignSingleBone(shoulder, bUp));

    const upArm = new THREE.CylinderGeometry(0.050, 0.044, 0.24, 14, 3);
    upArm.translate(side * 0.19, 1.170, 0.0);
    outfitParts.push(assignSingleBone(upArm, bUp));

    const loArm = new THREE.CylinderGeometry(0.044, 0.052, 0.23, 14, 3);
    loArm.translate(side * 0.19, 0.945, 0.0);
    outfitParts.push(assignSingleBone(loArm, bLo));
  }
  const outfitGeo = mergeBufferGeometries(outfitParts);
  const outfitMat = createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeOutfitTexture() }), sharedUniforms);
  buildSkinned('Demo_Outfit', outfitGeo, outfitMat);

  // D. Demo_Cape (shoulder mantle + flowing traveler cape + satchel prop for rich silhouette!)
  const capeParts = [];
  const capeBack = new THREE.CylinderGeometry(0.155, 0.275, 0.58, 20, 8, true, Math.PI * 0.62, Math.PI * 0.76);
  capeBack.scale(1.12, 1.0, 0.92);
  capeBack.translate(0, 1.01, -0.03);
  capeParts.push(assignVerticalBlend(capeBack, 0.72, 1.30, bCapeTail, bChest));

  // Front scarf ribbon
  const collar = new THREE.TorusGeometry(0.11, 0.032, 10, 20);
  collar.rotateX(Math.PI * 0.52);
  collar.translate(0, 1.28, 0.01);
  capeParts.push(assignSingleBone(collar, bChest));

  const capeGeo = mergeBufferGeometries(capeParts);
  const capeMat = createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeCapeTexture(), side: THREE.DoubleSide }), sharedUniforms);
  buildSkinned('Demo_Cape', capeGeo, capeMat);

  // E. Demo_Limbs (hands + legs + boots + orange side satchel)
  const skinParts = [];
  const bootParts = [];
  const propParts = [];
  for (const [side, bLo, bTh, bSh] of [[1, bForeArmL, bThighL, bShinL], [-1, bForeArmR, bThighR, bShinR]]) {
    const hand = new THREE.SphereGeometry(0.038, 12, 10);
    hand.translate(side * 0.19, 0.80, 0.01);
    skinParts.push(assignSingleBone(hand, bLo));

    const thigh = new THREE.CylinderGeometry(0.068, 0.054, 0.40, 16, 4);
    thigh.translate(side * 0.10, 0.64, 0.0);
    skinParts.push(assignSingleBone(thigh, bTh));

    const calf = new THREE.CylinderGeometry(0.052, 0.044, 0.22, 14, 3);
    calf.translate(side * 0.10, 0.35, 0.0);
    skinParts.push(assignSingleBone(calf, bSh));

    const bootShaft = new THREE.CylinderGeometry(0.052, 0.050, 0.22, 14, 3);
    bootShaft.translate(side * 0.10, 0.16, 0.0);
    bootParts.push(assignSingleBone(bootShaft, bSh));

    const bootFoot = new THREE.BoxGeometry(0.095, 0.075, 0.185, 3, 2, 4);
    bootFoot.translate(side * 0.10, 0.038, 0.045);
    bootParts.push(assignSingleBone(bootFoot, bSh));
  }
  // Cute vibrant orange-cyan side camera/satchel at waist (great colorful test landmark!)
  const satchel = new THREE.BoxGeometry(0.11, 0.12, 0.08, 3, 3, 2);
  satchel.rotateZ(-0.18);
  satchel.translate(-0.17, 0.82, 0.07);
  propParts.push(assignSingleBone(satchel, bHips));

  buildSkinned(
    'Demo_SkinLimbs',
    mergeBufferGeometries(skinParts),
    createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeSolidTexture('#ffe5d4', '#f8d2be') }), sharedUniforms)
  );
  buildSkinned(
    'Demo_Boots',
    mergeBufferGeometries(bootParts),
    createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeSolidTexture('#3b3347', '#251f30') }), sharedUniforms)
  );
  buildSkinned(
    'Demo_Satchel',
    mergeBufferGeometries(propParts),
    createAnimeReferenceMaterial(new THREE.MeshBasicMaterial({ map: makeSolidTexture('#f27935', '#d8572a') }), sharedUniforms)
  );

  // Save bind bone transforms cleanly
  const bindBoneTransforms = bones.map((b) => ({
    bone: b,
    pos: b.position.clone(),
    quat: b.quaternion.clone(),
    scale: b.scale.clone(),
  }));

  // --- 3. Procedural Skeletal Animation Clips (Idle, Walk, Run) ---
  function makeRotTrack(boneName, times, eulerAngles) {
    const vals = [];
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    for (const [rx, ry, rz] of eulerAngles) {
      e.set(rx, ry, rz, 'XYZ');
      q.setFromEuler(e);
      vals.push(q.x, q.y, q.z, q.w);
    }
    return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, vals);
  }
  function makePosTrack(boneName, times, positions) {
    const vals = [];
    for (const [x, y, z] of positions) vals.push(x, y, z);
    return new THREE.VectorKeyframeTrack(`${boneName}.position`, times, vals);
  }

  // Clip 0: 00_Idle (gentle breathing + subtle head sway + cape float)
  const tIdle = [0, 0.9, 1.8, 2.7, 3.6];
  const idleClip = new THREE.AnimationClip('00_Idle', 3.6, [
    makePosTrack('Hips', tIdle, [[0, 0.88, 0], [0, 0.892, 0], [0, 0.88, 0], [0, 0.892, 0], [0, 0.88, 0]]),
    makeRotTrack('Spine', tIdle, [[0, 0, 0], [0.02, 0.03, 0], [0, 0, 0], [0.02, -0.03, 0], [0, 0, 0]]),
    makeRotTrack('Head', tIdle, [[0, 0.03, 0], [-0.03, -0.04, 0.02], [0, -0.02, 0], [-0.02, 0.05, -0.02], [0, 0.03, 0]]),
    makeRotTrack('ArmL', tIdle, [[0.05, 0, 0.14], [0.08, 0, 0.18], [0.05, 0, 0.14], [0.02, 0, 0.16], [0.05, 0, 0.14]]),
    makeRotTrack('ArmR', tIdle, [[0.05, 0, -0.14], [0.02, 0, -0.16], [0.05, 0, -0.14], [0.08, 0, -0.18], [0.05, 0, -0.14]]),
    makeRotTrack('ForeArmL', tIdle, [[-0.14, 0, 0], [-0.18, 0, 0], [-0.14, 0, 0], [-0.12, 0, 0], [-0.14, 0, 0]]),
    makeRotTrack('ForeArmR', tIdle, [[-0.14, 0, 0], [-0.12, 0, 0], [-0.14, 0, 0], [-0.18, 0, 0], [-0.14, 0, 0]]),
    makeRotTrack('CapeTail', tIdle, [[0.05, 0, 0], [0.12, 0, 0.03], [0.05, 0, 0], [0.10, 0, -0.03], [0.05, 0, 0]]),
  ]);

  // Clip 1: 01_Walk (natural 1.0s stride cycle)
  const tWalk = [0, 0.25, 0.50, 0.75, 1.00];
  const walkClip = new THREE.AnimationClip('01_Walk', 1.0, [
    makePosTrack('Hips', tWalk, [[0, 0.87, 0], [0, 0.90, 0], [0, 0.87, 0], [0, 0.90, 0], [0, 0.87, 0]]),
    makeRotTrack('Spine', tWalk, [[0.04, 0.08, 0], [0.02, 0, 0], [0.04, -0.08, 0], [0.02, 0, 0], [0.04, 0.08, 0]]),
    makeRotTrack('ThighL', tWalk, [[-0.42, 0, 0], [0.02, 0, 0], [0.40, 0, 0], [0.06, 0, 0], [-0.42, 0, 0]]),
    makeRotTrack('ShinL',  tWalk, [[0.14, 0, 0], [0.06, 0, 0], [0.18, 0, 0], [0.58, 0, 0], [0.14, 0, 0]]),
    makeRotTrack('ThighR', tWalk, [[0.40, 0, 0], [0.06, 0, 0], [-0.42, 0, 0], [0.02, 0, 0], [0.40, 0, 0]]),
    makeRotTrack('ShinR',  tWalk, [[0.18, 0, 0], [0.58, 0, 0], [0.14, 0, 0], [0.06, 0, 0], [0.18, 0, 0]]),
    makeRotTrack('ArmL',   tWalk, [[0.34, 0, 0.14], [0, 0, 0.14], [-0.36, 0, 0.14], [0, 0, 0.14], [0.34, 0, 0.14]]),
    makeRotTrack('ArmR',   tWalk, [[-0.36, 0, -0.14], [0, 0, -0.14], [0.34, 0, -0.14], [0, 0, -0.14], [-0.36, 0, -0.14]]),
    makeRotTrack('ForeArmL', tWalk, [[-0.22, 0, 0], [-0.35, 0, 0], [-0.48, 0, 0], [-0.28, 0, 0], [-0.22, 0, 0]]),
    makeRotTrack('ForeArmR', tWalk, [[-0.48, 0, 0], [-0.28, 0, 0], [-0.22, 0, 0], [-0.35, 0, 0], [-0.48, 0, 0]]),
    makeRotTrack('CapeTail', tWalk, [[0.16, 0, 0.04], [0.24, 0, 0], [0.16, 0, -0.04], [0.24, 0, 0], [0.16, 0, 0.04]]),
  ]);

  // Clip 2: 02_Run (energetic 0.64s jog/run cycle)
  const tRun = [0, 0.16, 0.32, 0.48, 0.64];
  const runClip = new THREE.AnimationClip('02_Run', 0.64, [
    makePosTrack('Hips', tRun, [[0, 0.84, 0], [0, 0.91, 0], [0, 0.84, 0], [0, 0.91, 0], [0, 0.84, 0]]),
    makeRotTrack('Spine', tRun, [[0.14, 0.14, 0], [0.10, 0, 0], [0.14, -0.14, 0], [0.10, 0, 0], [0.14, 0.14, 0]]),
    makeRotTrack('Head',  tRun, [[-0.08, -0.05, 0], [-0.04, 0, 0], [-0.08, 0.05, 0], [-0.04, 0, 0], [-0.08, -0.05, 0]]),
    makeRotTrack('ThighL', tRun, [[-0.50, 0, 0], [0.05, 0, 0], [0.56, 0, 0], [0.08, 0, 0], [-0.50, 0, 0]]),
    makeRotTrack('ShinL',  tRun, [[0.18, 0, 0], [0.14, 0, 0], [0.38, 0, 0], [0.92, 0, 0], [0.18, 0, 0]]),
    makeRotTrack('ThighR', tRun, [[0.56, 0, 0], [0.08, 0, 0], [-0.50, 0, 0], [0.05, 0, 0], [0.56, 0, 0]]),
    makeRotTrack('ShinR',  tRun, [[0.38, 0, 0], [0.92, 0, 0], [0.18, 0, 0], [0.14, 0, 0], [0.38, 0, 0]]),
    makeRotTrack('ArmL',   tRun, [[0.68, 0, 0.18], [0, 0, 0.18], [-0.72, 0, 0.18], [0, 0, 0.18], [0.68, 0, 0.18]]),
    makeRotTrack('ArmR',   tRun, [[-0.72, 0, -0.18], [0, 0, -0.18], [0.68, 0, -0.18], [0, 0, -0.18], [-0.72, 0, -0.18]]),
    makeRotTrack('ForeArmL', tRun, [[-0.75, 0, 0], [-0.95, 0, 0], [-1.05, 0, 0], [-0.82, 0, 0], [-0.75, 0, 0]]),
    makeRotTrack('ForeArmR', tRun, [[-1.05, 0, 0], [-0.82, 0, 0], [-0.75, 0, 0], [-0.95, 0, 0], [-1.05, 0, 0]]),
    makeRotTrack('CapeTail', tRun, [[0.42, 0, 0.08], [0.55, 0, 0], [0.42, 0, -0.08], [0.55, 0, 0], [0.42, 0, 0.08]]),
  ]);

  const clips = [idleClip, walkClip, runClip];
  const mixer = new THREE.AnimationMixer(scene);
  const activeAction = mixer.clipAction(clips[0]);
  activeAction.play();

  return {
    root,
    scene,
    mixer,
    clips,
    activeAction,
    clipIndex: 0,
    name: 'Built-in Demo Character (Procedural Rigged) · 支持拖入任意 .glb',
    bindBoneTransforms,
  };
}
