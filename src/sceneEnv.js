import * as THREE from 'three';
import { createTriplanarPixelMaterial, createTreeLeafMaterial } from './shaders.js';

function makePixelLeafClusterTexture() {
  const size = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  // Finer 32x32 crisp pixel autumn leaf cluster with pointed tips & delicate gaps
  const leaves = [
    [16, 5, 3, 2], [11, 7, 3, 2], [21, 8, 3, 2],
    [7, 11, 3, 2], [15, 11, 4, 2], [23, 12, 3, 2],
    [10, 15, 4, 2], [19, 15, 4, 2], [5, 17, 3, 2],
    [26, 17, 3, 2], [14, 19, 4, 2], [22, 20, 3, 2],
    [9, 22, 3, 2], [17, 23, 4, 2], [13, 26, 3, 2],
    [20, 25, 2, 2], [7, 14, 2, 2], [24, 14, 2, 2],
  ];

  for (let i = 0; i < leaves.length; i++) {
    const [cx, cy, rx, ry] = leaves[i];
    const shade = 140 + ((i * 37) % 105);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    for (let y = -ry; y <= ry; y++) {
      for (let x = -rx; x <= rx; x++) {
        // Pointed leaf diamond-ellipse silhouette
        const d = (Math.abs(x) / (rx + 0.35)) * 0.45 + ((x * x) / (rx * rx + 0.4) + (y * y) / (ry * ry + 0.4)) * 0.55;
        if (d <= 0.95) {
          ctx.fillRect(Math.round(cx + x), Math.round(cy + y), 1, 1);
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makePixelGrassTexture() {
  const w = 16;
  const h = 24;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const blades = [
    { x0: 3, lean: -2, h: 17, col: '#5c8444' },
    { x0: 7, lean: 1, h: 21, col: '#749f50' },
    { x0: 11, lean: 2, h: 16, col: '#4e733b' },
    { x0: 13, lean: 3, h: 12, col: '#679148' },
  ];

  for (const b of blades) {
    ctx.fillStyle = b.col;
    for (let i = 0; i < b.h; i++) {
      const t = i / b.h;
      const x = Math.round(b.x0 + b.lean * t * t);
      const y = h - 1 - i;
      const thick = t < 0.55 ? 2 : 1;
      ctx.fillRect(x, y, thick, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

export function buildEnvironment(sharedUniforms) {
  const envGroup = new THREE.Group();
  const shadowCasters = [];

  // 1. Ground (No-UV world-space triplanar pixel grass)
  const groundMat = createTriplanarPixelMaterial({
    colorA: new THREE.Color(0x63824d),
    colorB: new THREE.Color(0x4b693c),
    colorC: new THREE.Color(0x7c9d5c),
    pixelScale: 12.0,
    style: 0,
    sharedUniforms,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(46, 46), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = 0;
  envGroup.add(ground);

  // 2. Props Group (Stone Ruin Pillar + Wall + Foreground Grass Blades to test depth cut & A/B separation)
  const propsGroup = new THREE.Group();
  const stoneMat = createTriplanarPixelMaterial({
    colorA: new THREE.Color(0x888d92),
    colorB: new THREE.Color(0x555c66),
    colorC: new THREE.Color(0x9ea4aa),
    pixelScale: 14.0,
    style: 1,
    sharedUniforms,
  });

  // Stone pillar right behind & slightly left of character (great for A/B gluing test!)
  const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 2.7, 0.95), stoneMat);
  pillar.position.set(-1.15, 1.35, -1.05);
  propsGroup.add(pillar);
  shadowCasters.push(pillar);

  const cap = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.24, 1.15), stoneMat);
  cap.position.set(-1.15, 2.72, -1.05);
  propsGroup.add(cap);
  shadowCasters.push(cap);

  // Low stone step / wall behind right
  const lowWall = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.85, 0.55), stoneMat);
  lowWall.position.set(1.55, 0.425, -1.55);
  lowWall.rotation.y = -0.22;
  propsGroup.add(lowWall);
  shadowCasters.push(lowWall);

  // Foreground grass tufts right around character's feet (explicitly tests HD grass vs coarse pixel foot intersection!)
  const grassTex = makePixelGrassTexture();
  const grassMat = new THREE.MeshBasicMaterial({
    map: grassTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
  const grassSpots = [
    [0.14, 0.24], [-0.20, 0.28], [0.35, 0.14], [-0.38, 0.08],
    [0.52, -0.32], [-0.55, -0.25], [0.02, 0.44], [0.28, -0.45],
    [-0.12, -0.42], [0.75, 0.42], [-0.82, 0.35],
  ];
  const grassGeo = new THREE.PlaneGeometry(0.32, 0.44);
  for (let i = 0; i < grassSpots.length; i++) {
    const [gx, gz] = grassSpots[i];
    const g1 = new THREE.Mesh(grassGeo, grassMat);
    g1.position.set(gx, 0.20, gz);
    g1.rotation.y = (i * 0.9) % Math.PI;
    propsGroup.add(g1);

    const g2 = new THREE.Mesh(grassGeo, grassMat);
    g2.position.set(gx, 0.20, gz);
    g2.rotation.y = g1.rotation.y + Math.PI * 0.5;
    propsGroup.add(g2);
  }
  envGroup.add(propsGroup);

  // 3. Pixel-Leaf Autumn Anime Tree (adapted from Trung Nguyen's Anime Tree reference!)
  const treeGroup = new THREE.Group();
  treeGroup.position.set(1.45, 0, -2.55);

  const barkMat = createTriplanarPixelMaterial({
    colorA: new THREE.Color(0x52443a),
    colorB: new THREE.Color(0x3a2f28),
    colorC: new THREE.Color(0x635346),
    pixelScale: 16.0,
    style: 0,
    sharedUniforms,
  });

  // Multi-stem stylized trunk & branches (matching the reference tree's graceful split stems)
  const stems = [
    { pos: [0, 1.35, 0], rot: [0, 0, 0.03], rTop: 0.09, rBot: 0.16, h: 2.7 },
    { pos: [-0.22, 1.25, 0.06], rot: [0.04, 0, 0.14], rTop: 0.06, rBot: 0.11, h: 2.5 },
    { pos: [0.20, 1.30, -0.05], rot: [-0.03, 0, -0.13], rTop: 0.06, rBot: 0.10, h: 2.6 },
    { pos: [-0.65, 1.70, 0.12], rot: [0.08, 0, 0.72], rTop: 0.04, rBot: 0.08, h: 1.4 },
    { pos: [0.68, 1.82, 0.05], rot: [-0.06, 0, -0.68], rTop: 0.04, rBot: 0.08, h: 1.4 },
  ];
  for (const s of stems) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(s.rTop, s.rBot, s.h, 7), barkMat);
    m.position.set(...s.pos);
    m.rotation.set(...s.rot);
    treeGroup.add(m);
    shadowCasters.push(m);
  }

  // Canopy proxy blobs (used both to distribute pixel-leaf cards AND to compute transferred smooth sphere normals!)
  const blobs = [
    { c: new THREE.Vector3(0.0, 3.25, 0.0), r: 1.05, count: 70 },
    { c: new THREE.Vector3(-0.88, 2.55, 0.18), r: 0.88, count: 55 },
    { c: new THREE.Vector3(0.92, 2.70, 0.10), r: 0.86, count: 55 },
    { c: new THREE.Vector3(-0.65, 1.85, 0.25), r: 0.70, count: 40 },
    { c: new THREE.Vector3(0.85, 1.85, 0.22), r: 0.66, count: 40 },
    { c: new THREE.Vector3(0.05, 2.55, -0.75), r: 0.85, count: 48 },
    { c: new THREE.Vector3(0.10, 2.45, 0.75), r: 0.80, count: 46 },
  ];

  // Deterministic pseudo-random generator
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const totalLeaves = blobs.reduce((acc, b) => acc + b.count, 0);
  const leafGeo = new THREE.PlaneGeometry(1, 1);
  const canopyNormals = new Float32Array(totalLeaves * 3);
  const seeds = new Float32Array(totalLeaves);
  const leafTex = makePixelLeafClusterTexture();
  const leafMat = createTreeLeafMaterial(leafTex, sharedUniforms);
  const leafInst = new THREE.InstancedMesh(leafGeo, leafMat, totalLeaves);

  const canopyCenter = new THREE.Vector3(0, 2.55, 0);
  const dummy = new THREE.Object3D();
  let idx = 0;

  for (const blob of blobs) {
    for (let i = 0; i < blob.count; i++) {
      // Sample on outer shell of blob for airy layered silhouettes
      const u = rand();
      const v = rand();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const rad = blob.r * (0.58 + 0.46 * rand());
      const px = blob.c.x + rad * Math.sin(phi) * Math.cos(theta);
      const py = blob.c.y + rad * Math.cos(phi);
      const pz = blob.c.z + rad * Math.sin(phi) * Math.sin(theta);

      dummy.position.set(px, py, pz);
      dummy.updateMatrix();
      leafInst.setMatrixAt(idx, dummy.matrix);

      // Blend local blob spherical normal + global canopy spherical normal (classic Normal Transfer!)
      const localN = new THREE.Vector3(px - blob.c.x, py - blob.c.y, pz - blob.c.z).normalize();
      const globalN = new THREE.Vector3(px - canopyCenter.x, py - canopyCenter.y, pz - canopyCenter.z).normalize();
      const finalN = localN.multiplyScalar(0.55).add(globalN.multiplyScalar(0.45)).normalize();
      canopyNormals[idx * 3] = finalN.x;
      canopyNormals[idx * 3 + 1] = finalN.y;
      canopyNormals[idx * 3 + 2] = finalN.z;
      seeds[idx] = rand();
      idx++;
    }
  }
  leafInst.instanceMatrix.needsUpdate = true;
  leafGeo.setAttribute('aCanopyNormal', new THREE.InstancedBufferAttribute(canopyNormals, 3));
  leafGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  treeGroup.add(leafInst);

  // Invisible shadow proxy canopy spheres so the tree casts clean 3D shadows onto ground & character
  const shadowProxyCanopy = new THREE.Group();
  for (const blob of blobs) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(blob.r * 0.85, 8, 6));
    s.position.copy(blob.c).add(treeGroup.position);
    shadowProxyCanopy.add(s);
    shadowCasters.push(s);
  }

  // Falling autumn pixel leaves
  const fallCount = 26;
  const fallGeo = new THREE.PlaneGeometry(0.11, 0.11);
  const fallMat = new THREE.MeshBasicMaterial({ color: 0xf08c18, side: THREE.DoubleSide });
  const fallLeaves = [];
  for (let i = 0; i < fallCount; i++) {
    const m = new THREE.Mesh(fallGeo, fallMat.clone());
    m.material.color.setHex(i % 3 === 0 ? 0xf6de22 : (i % 3 === 1 ? 0xdf6a14 : 0xaa2116));
    m.userData = {
      ox: (rand() - 0.5) * 2.4,
      oz: (rand() - 0.5) * 2.4,
      phase: rand() * 10,
      speed: 0.35 + rand() * 0.3,
    };
    treeGroup.add(m);
    fallLeaves.push(m);
  }

  envGroup.add(treeGroup);

  function updateEnv(t) {
    for (const leaf of fallLeaves) {
      const d = leaf.userData;
      const cycle = ((t * d.speed + d.phase) % 3.2) / 3.2;
      leaf.position.set(
        d.ox + Math.sin(t * 1.7 + d.phase) * 0.35,
        3.2 * (1.0 - cycle),
        d.oz + Math.cos(t * 1.3 + d.phase) * 0.28
      );
      leaf.rotation.set(t * 2.2 + d.phase, t * 1.6, d.phase);
    }
  }

  // Invisible shadow-caster mirror group (only solid objects, excluding transparent grass cards)
  const shadowPropsGroup = new THREE.Group();
  for (const src of [pillar, cap, lowWall]) {
    const clone = new THREE.Mesh(src.geometry);
    clone.position.copy(src.position);
    clone.rotation.copy(src.rotation);
    clone.scale.copy(src.scale);
    shadowPropsGroup.add(clone);
  }
  const shadowTreeGroup = new THREE.Group();
  shadowTreeGroup.position.copy(treeGroup.position);
  for (const s of stems) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(s.rTop, s.rBot, s.h, 7));
    m.position.set(...s.pos);
    m.rotation.set(...s.rot);
    shadowTreeGroup.add(m);
  }
  for (const blob of blobs) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(blob.r * 0.85, 8, 6));
    s.position.copy(blob.c);
    shadowTreeGroup.add(s);
  }

  return {
    envGroup,
    treeGroup,
    propsGroup,
    shadowPropsGroup,
    shadowTreeGroup,
    updateEnv,
  };
}
