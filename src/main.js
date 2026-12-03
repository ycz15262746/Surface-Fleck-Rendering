import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createDepthOnlyMaterial, createAnimeReferenceMaterial } from './shaders.js';
import { buildEnvironment } from './sceneEnv.js';
import { convertModelToFleckSystem, getDefaultPartColorMode } from './meshToFlecks.js';

const wrap = document.getElementById('canvas-wrap');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
wrap.appendChild(renderer.domElement);

const envScene = new THREE.Scene();
const subjectScene = new THREE.Scene();
const subjectCharGroup = new THREE.Group();
subjectScene.add(subjectCharGroup);
const subjectHemiLight = new THREE.HemisphereLight(0xf2f6ff, 0x8a95a8, 1.45);
const subjectSunLight = new THREE.DirectionalLight(0xfff4e0, 1.35);
subjectSunLight.position.set(5.5, 7.2, 4.2);
subjectScene.add(subjectHemiLight, subjectSunLight);
const fleckScene = new THREE.Scene();

const skyColor = new THREE.Color(0x9fc2de);
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.12, 70);
camera.position.set(0.22, 1.24, 3.15);

// Dedicated synchronized camera for 3-column vertical split rendering
const splitCam = new THREE.PerspectiveCamera(40, 1, 0.12, 70);

// Traditional Screen-Space Pixel Grid offscreen render targets (nearest-neighbor upscale + 100% sRGB parity + 3D occlusion)
let pixelEnvRT = null;
let pixelSubjRT = null;
let pixelRTW = 0;
let pixelRTH = 0;
function ensurePixelRTs(w, h) {
  const tw = Math.max(16, Math.round(w));
  const th = Math.max(16, Math.round(h));
  if (pixelEnvRT && pixelSubjRT && pixelRTW === tw && pixelRTH === th) {
    return { envRT: pixelEnvRT, subjRT: pixelSubjRT };
  }
  if (pixelEnvRT) pixelEnvRT.dispose();
  if (pixelSubjRT) pixelSubjRT.dispose();
  const opts = {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  };
  pixelEnvRT = new THREE.WebGLRenderTarget(tw, th, opts);
  pixelSubjRT = new THREE.WebGLRenderTarget(tw, th, opts);
  pixelRTW = tw;
  pixelRTH = th;
  return { envRT: pixelEnvRT, subjRT: pixelSubjRT };
}

const pixelBlitScene = new THREE.Scene();
const pixelBlitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const pixelBlitMat = new THREE.ShaderMaterial({
  depthTest: false,
  depthWrite: false,
  uniforms: {
    uEnvTex: { value: null },
    uSubjTex: { value: null },
    uGridRes: { value: new THREE.Vector2(128, 128) },
    uShowGridLines: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D uEnvTex;
    uniform sampler2D uSubjTex;
    uniform vec2 uGridRes;
    uniform float uShowGridLines;
    varying vec2 vUv;

    vec3 linearToSRGBExact(vec3 lin) {
      vec3 c = max(lin, vec3(0.0));
      vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
      vec3 lo = c * 12.92;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    void main() {
      vec2 cellUv = (floor(vUv * uGridRes) + 0.5) / uGridRes;
      vec3 envCol = texture2D(uEnvTex, cellUv).rgb;
      vec4 subj = texture2D(uSubjTex, cellUv);
      vec3 subjSrgb = linearToSRGBExact(subj.rgb);
      vec3 col = mix(envCol, subjSrgb, clamp(subj.a, 0.0, 1.0));
      if (uShowGridLines > 0.5) {
        vec2 f = fract(vUv * uGridRes);
        vec2 edge = min(f, 1.0 - f);
        float line = 1.0 - smoothstep(0.0, 0.13, min(edge.x, edge.y));
        col = mix(col, vec3(0.08, 0.11, 0.16), line * 0.28);
      }
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const pixelBlitQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), pixelBlitMat);
pixelBlitScene.add(pixelBlitQuad);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.90, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 0.55;
controls.maxDistance = 14.0;
controls.maxPolarAngle = Math.PI * 0.49;

const SHADOW_SIZE = 1024;
const shadowRT = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
  minFilter: THREE.NearestFilter,
  magFilter: THREE.NearestFilter,
});
shadowRT.depthTexture = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
shadowRT.depthTexture.format = THREE.DepthFormat;
shadowRT.depthTexture.type = THREE.UnsignedIntType;
const shadowCam = new THREE.OrthographicCamera(-5.5, 5.5, 5.5, -5.5, 0.5, 24);

const sharedUniforms = {
  uLightDir: { value: new THREE.Vector3(0.55, 0.72, 0.42).normalize() },
  uShadowMap: { value: shadowRT.depthTexture },
  uShadowMatrix: { value: new THREE.Matrix4() },
  uShadowTexelSize: { value: new THREE.Vector2(1 / SHADOW_SIZE, 1 / SHADOW_SIZE) },
  uPlasticMode: { value: 0.0 },
  uOverlapRatio: { value: 1.65 },
  uDepthCone: { value: 0.0 },
  uSoftLightBand: { value: 1.0 },
  uBackCull: { value: 0.0 },
  uFleckShape: { value: 0.0 },
  uTime: { value: 0.0 },
};

const env = buildEnvironment(sharedUniforms);
envScene.add(env.envGroup);

const depthOverrideMat = createDepthOnlyMaterial();
const shadowEnvScene = new THREE.Scene();
shadowEnvScene.overrideMaterial = depthOverrideMat;
shadowEnvScene.add(env.shadowPropsGroup);
shadowEnvScene.add(env.shadowTreeGroup);

const gltfLoader = new GLTFLoader();
let customGlb = null;

const state = {
  viewMode: 'split3',
  pixelGridSize: 5,
  showGridLines: false,
  showSplitLabels: true,
  spacing: 0.008,
  faceDensityMult: 1.5,
  overlapRatio: 1.65,
  smoothRadiusMult: 2.4,
  fleckShape: 0,
  showOutline: false,
  depthCone: false,
  softBand: true,
  backCull: false,
  colorPreset: 'recommended',
  skipInnerLining: true,
  animFps: 60,
  plastic: false,
  sunAngle: 38,
  autoOrbit: false,
  autoPan: false,
  autoSun: false,
  autoWalk: false,
  showEnv: true,
  paused: false,
};

const playerPos = new THREE.Vector3(0, 0, 0);
let playerYaw = 0;
let locoState = 'idle';
let manualClipLock = false;
const keysDown = new Set();
const _camFwd = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _moveDir = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);

let recHintTimer = null;
function setUiHidden(hidden) {
  document.body.classList.toggle('ui-hidden', hidden);
  const hint = document.getElementById('rec-hint');
  if (hint) {
    if (recHintTimer) clearTimeout(recHintTimer);
    if (hidden) {
      hint.classList.add('flash');
      recHintTimer = setTimeout(() => hint.classList.remove('flash'), 2200);
    } else {
      hint.classList.remove('flash');
    }
  }
}

window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
  if (e.code === 'KeyH') {
    setUiHidden(!document.body.classList.contains('ui-hidden'));
    return;
  }
  if (e.code === 'Space') {
    e.preventDefault();
    state.paused = !state.paused;
    return;
  }
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
    keysDown.add(e.code);
    if (e.code !== 'ShiftLeft' && e.code !== 'ShiftRight') {
      manualClipLock = false;
      if (state.autoWalk) {
        state.autoWalk = false;
        const wEl = document.getElementById('ctrl-walk');
        if (wEl) wEl.checked = false;
      }
    }
  }
  if (e.code === 'KeyR') {
    const dx = -playerPos.x;
    const dz = -playerPos.z;
    playerPos.set(0, 0, 0);
    playerYaw = 0;
    camera.position.x += dx;
    camera.position.z += dz;
    controls.target.x += dx;
    controls.target.z += dz;
    controls.update();
  }
});
window.addEventListener('keyup', (e) => keysDown.delete(e.code));
window.addEventListener('blur', () => keysDown.clear());

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * Math.min(1, t);
}

function findLocoClipIndex(asset, mode) {
  if (!asset || !asset.clips || asset.clips.length === 0) return -1;
  const patterns = mode === 'run'
    ? [/run|sprint|jog/i, /walk/i]
    : (mode === 'walk' ? [/walk/i, /run|jog/i] : [/idle/i]);
  for (const re of patterns) {
    const idx = asset.clips.findIndex((c) => re.test(c.name || ''));
    if (idx >= 0) return idx;
  }
  return 0;
}

function crossfadeGlbClip(asset, idx, fadeSec = 0.16) {
  if (!asset || !asset.mixer || !asset.clips || idx < 0 || !asset.clips[idx]) return;
  if (asset.clipIndex === idx && asset.activeAction && asset.activeAction.isRunning()) return;
  const nextAct = asset.mixer.clipAction(asset.clips[idx]);
  nextAct.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
  if (asset.activeAction && asset.activeAction !== nextAct) {
    asset.activeAction.crossFadeTo(nextAct, fadeSec, false);
  }
  asset.activeAction = nextAct;
  asset.clipIndex = idx;
  if (clipSelectEl && clipSelectEl.options.length > idx) {
    clipSelectEl.value = String(idx);
  }
}

let activeRoot = null;
let activeConverter = null;
let excludedNames = new Set();
let partColorModes = new Map();

const hudTitle = document.getElementById('hud-title');
const hudStats = document.getElementById('hud-stats');
const partListEl = document.getElementById('part-list');
const clipSelectEl = document.getElementById('ctrl-clip');
const emptyUploadCard = document.getElementById('empty-upload-card');
const emptyUploadStatus = document.getElementById('empty-upload-status');

function updateEmptyCardVisibility() {
  if (emptyUploadCard) emptyUploadCard.classList.toggle('hidden', Boolean(customGlb));
}

function clearActiveScenes() {
  while (subjectCharGroup.children.length) subjectCharGroup.remove(subjectCharGroup.children[0]);
  while (fleckScene.children.length) fleckScene.remove(fleckScene.children[0]);
  if (activeConverter) {
    activeConverter.dispose();
    activeConverter = null;
  }
}

function getActiveAsset() {
  return customGlb;
}

function populateClipSelector(asset) {
  clipSelectEl.innerHTML = '';
  if (!asset || !asset.clips || asset.clips.length === 0) {
    const opt = document.createElement('option');
    opt.value = '-1';
    opt.textContent = '（当前模型无内置动画轨道）';
    clipSelectEl.appendChild(opt);
    clipSelectEl.disabled = true;
    return;
  }
  clipSelectEl.disabled = false;
  asset.clips.forEach((clip, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `${idx}: ${clip.name || 'Clip_' + idx} (${clip.duration.toFixed(1)}s)`;
    clipSelectEl.appendChild(opt);
  });
  clipSelectEl.value = String(asset.clipIndex ?? 0);
}

function playGlbClip(asset, idx) {
  if (!asset || !asset.mixer || !asset.clips || !asset.clips[idx]) return;
  asset.mixer.stopAllAction();
  asset.activeAction = asset.mixer.clipAction(asset.clips[idx]);
  asset.activeAction.reset().play();
  asset.clipIndex = idx;
}

function buildNormalizedGlbAsset(gltf, name) {
  const scene = gltf.scene;
  const bindBoneTransforms = [];
  scene.traverse((o) => {
    if (o.isBone) {
      bindBoneTransforms.push({
        bone: o,
        pos: o.position.clone(),
        quat: o.quaternion.clone(),
        scale: o.scale.clone(),
      });
    }
    if (o.isMesh && o.material) {
      if (Array.isArray(o.material)) {
        o.material = o.material.map((m) => createAnimeReferenceMaterial(m, sharedUniforms));
      } else {
        o.material = createAnimeReferenceMaterial(o.material, sharedUniforms);
      }
    }
  });
  scene.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(scene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.y, 0.001);
  const scale = 1.65 / maxDim;

  const wrapper = new THREE.Group();
  scene.scale.setScalar(scale);
  scene.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  wrapper.add(scene);

  const clips = gltf.animations || [];
  let mixer = null;
  let activeAction = null;
  if (clips.length > 0) {
    mixer = new THREE.AnimationMixer(scene);
    activeAction = mixer.clipAction(clips[0]);
    activeAction.play();
  }
  return { root: wrapper, scene, mixer, clips, activeAction, clipIndex: 0, name, bindBoneTransforms };
}

function setAllMeshesVisible(root, visible) {
  root.traverse((o) => {
    if (o.isMesh) o.visible = visible;
  });
}

function rebuildPartListUI(partList) {
  partListEl.innerHTML = '';
  if (!partList || partList.length === 0) {
    partListEl.textContent = '（暂无分件列表）';
    return;
  }
  const seen = new Set();
  for (const p of partList) {
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    const row = document.createElement('div');
    row.className = 'part-item';
    const span = document.createElement('span');
    span.textContent = p.name;
    span.title = p.name;

    const sel = document.createElement('select');
    sel.title = '该部件取色方式';
    for (const [val, txt] of [['point', '单点'], ['mean', '均值'], ['trimmed', '去暗'], ['median', '中位']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = txt;
      sel.appendChild(opt);
    }
    sel.value = partColorModes.get(p.name) || p.colorMode || getDefaultPartColorMode(p.name);
    sel.addEventListener('change', (e) => {
      partColorModes.set(p.name, sel.value);
      rebuildFleckConversion(false);
      e.target.blur();
    });

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.title = '勾选=保留原3D网格（不面片化）';
    cb.checked = excludedNames.has(p.name);
    cb.addEventListener('change', (e) => {
      if (cb.checked) excludedNames.add(p.name);
      else excludedNames.delete(p.name);
      rebuildFleckConversion(false);
      e.target.blur();
    });
    row.appendChild(span);
    row.appendChild(sel);
    row.appendChild(cb);
    partListEl.appendChild(row);
  }
}

function applyColorPreset(preset) {
  state.colorPreset = preset;
  partColorModes = new Map();
  if (!activeRoot) return;
  activeRoot.traverse((o) => {
    if (!o.isMesh) return;
    const name = o.name || '';
    partColorModes.set(name, preset === 'recommended' ? getDefaultPartColorMode(name) : preset);
  });
}

function setCameraPreset(preset) {
  const px = playerPos.x;
  const pz = playerPos.z;
  if (preset === 'face') {
    camera.position.set(px + 0.08, 1.46, pz + 0.96);
    controls.target.set(px, 1.40, pz);
  } else if (preset === 'bodice') {
    camera.position.set(px + 0.16, 1.24, pz + 1.55);
    controls.target.set(px, 1.15, pz);
  } else if (preset === 'side') {
    camera.position.set(px + 2.35, 1.38, pz + 1.85);
    controls.target.set(px - 0.10, 0.88, pz - 0.15);
  } else {
    camera.position.set(px + 0.22, 1.24, pz + 3.15);
    controls.target.set(px, 0.90, pz);
  }
  controls.update();
}

function updateSplitOverlayVisibility() {
  const ov = document.getElementById('split-overlay');
  if (!ov) return;
  const show = state.viewMode === 'split3' && state.showSplitLabels;
  ov.classList.toggle('active', show);
  const gm = document.getElementById('badge-grid-meta');
  if (gm) gm.textContent = `Screen Grid · ${state.pixelGridSize}px`;
}

function applyViewMode() {
  updateSplitOverlayVisibility();
  if (!activeRoot || !activeConverter) return;
  if (state.viewMode === 'raw' || state.viewMode === 'pixelgrid') {
    setAllMeshesVisible(activeRoot, true);
    activeConverter.fleckGroup.visible = false;
  } else if (state.viewMode === 'flecks') {
    activeRoot.traverse((o) => {
      if (o.isMesh) o.visible = excludedNames.has(o.name);
    });
    activeConverter.fleckGroup.visible = true;
    activeConverter.setShowOutline(state.showOutline);
  } else {
    activeConverter.fleckGroup.visible = true;
    activeConverter.setShowOutline(state.showOutline);
  }
}

function rebuildFleckConversion(resetAutoExcludes = false) {
  const asset = getActiveAsset();
  if (!asset) return;

  clearActiveScenes();
  activeRoot = asset.root;
  activeRoot.position.set(0, 0, 0);
  activeRoot.rotation.set(0, 0, 0);
  if (asset.bindBoneTransforms) {
    for (const bt of asset.bindBoneTransforms) {
      bt.bone.position.copy(bt.pos);
      bt.bone.quaternion.copy(bt.quat);
      bt.bone.scale.copy(bt.scale);
    }
  }
  asset.scene.traverse((o) => {
    if (o.isMesh && o.morphTargetInfluences) {
      for (let i = 0; i < o.morphTargetInfluences.length; i++) o.morphTargetInfluences[i] = 0;
    }
  });
  activeRoot.updateMatrixWorld(true);

  if (resetAutoExcludes) {
    excludedNames = new Set();
    manualClipLock = false;
    locoState = 'idle';
    applyColorPreset(state.colorPreset);
  }

  setAllMeshesVisible(activeRoot, true);
  subjectCharGroup.add(activeRoot);

  activeConverter = convertModelToFleckSystem(activeRoot, {
    spacing: state.spacing,
    faceDensityMult: state.faceDensityMult,
    smoothRadiusMult: state.smoothRadiusMult,
    excludedNames,
    partColorModes,
    skipInnerLining: state.skipInnerLining,
    useDepthCone: state.depthCone,
    sharedUniforms,
  });
  activeConverter.setShowOutline(state.showOutline);
  fleckScene.add(activeConverter.fleckGroup);

  applyViewMode();
  rebuildPartListUI(activeConverter.partList);
  populateClipSelector(asset);
  hudTitle.innerHTML = `<strong>${asset.name}</strong>`;
}

function loadGlbFile(file) {
  if (!file) return;
  const lower = (file.name || '').toLowerCase();
  if (!lower.endsWith('.glb') && !lower.endsWith('.gltf')) {
    if (emptyUploadStatus) emptyUploadStatus.textContent = `不支持的文件格式：${file.name}（请使用 .glb 或 .gltf 模型）`;
    hudTitle.innerHTML = `<strong>仅支持 .glb / .gltf 格式模型</strong>`;
    return;
  }
  if (emptyUploadStatus) emptyUploadStatus.textContent = `正在加载并转换 ${file.name} ...`;
  hudTitle.innerHTML = `<strong>正在转换 ${file.name} ...</strong>`;
  const url = URL.createObjectURL(file);
  gltfLoader.load(
    url,
    (gltf) => {
      URL.revokeObjectURL(url);
      customGlb = buildNormalizedGlbAsset(gltf, `已加载模型：${file.name}`);
      updateEmptyCardVisibility();
      rebuildFleckConversion(true);
    },
    undefined,
    (err) => {
      URL.revokeObjectURL(url);
      console.error('GLB load failed:', err);
      const msg = err && err.message ? err.message : String(err);
      if (emptyUploadStatus) emptyUploadStatus.textContent = `模型加载失败：${msg}`;
      hudTitle.innerHTML = `<strong>GLB 加载失败: ${msg}</strong>`;
    }
  );
}

const dropOverlay = document.getElementById('drop-overlay');
window.addEventListener('dragover', (e) => { e.preventDefault(); dropOverlay.classList.add('show'); });
window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) dropOverlay.classList.remove('show'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dropOverlay.classList.remove('show');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadGlbFile(file);
});

const fileInput = document.getElementById('file-glb');
const openFilePicker = (e) => {
  fileInput.value = '';
  fileInput.click();
  if (e && e.target && e.target.blur) e.target.blur();
};
document.getElementById('btn-upload').addEventListener('click', openFilePicker);
const heroUploadBtn = document.getElementById('btn-hero-upload');
if (heroUploadBtn) heroUploadBtn.addEventListener('click', openFilePicker);
fileInput.addEventListener('change', (e) => {
  if (e.target.files && e.target.files[0]) loadGlbFile(e.target.files[0]);
});

document.getElementById('toggle-panel').addEventListener('click', (e) => {
  const p = document.getElementById('panel');
  p.classList.toggle('collapsed');
  e.target.textContent = p.classList.contains('collapsed') ? '展开' : '收起';
  e.target.blur();
});

const faceDensEl = document.getElementById('ctrl-facedensity');
faceDensEl.addEventListener('input', (e) => {
  state.faceDensityMult = Number(e.target.value) / 10;
  document.getElementById('val-facedensity').textContent = state.faceDensityMult <= 1.01
    ? '1.0× (统一)' : `${state.faceDensityMult.toFixed(1)}× (脸细)`;
});
faceDensEl.addEventListener('change', (e) => { rebuildFleckConversion(false); e.target.blur(); });

clipSelectEl.addEventListener('change', (e) => {
  const asset = getActiveAsset();
  const idx = Number(e.target.value);
  if (asset && idx >= 0) {
    manualClipLock = true;
    playGlbClip(asset, idx);
  }
  e.target.blur();
});

document.querySelectorAll('#view-buttons .mode-btn').forEach((b) => {
  b.addEventListener('click', () => {
    state.viewMode = b.dataset.view;
    document.querySelectorAll('#view-buttons .mode-btn').forEach((x) => x.classList.toggle('active', x === b));
    applyViewMode();
    b.blur();
  });
});

const spacingEl = document.getElementById('ctrl-spacing');
spacingEl.addEventListener('input', (e) => {
  state.spacing = Number(e.target.value) / 1000;
  document.getElementById('val-spacing').textContent = state.spacing.toFixed(3);
});
spacingEl.addEventListener('change', (e) => { rebuildFleckConversion(false); e.target.blur(); });

document.getElementById('ctrl-overlap').addEventListener('input', (e) => {
  state.overlapRatio = Number(e.target.value) / 100;
  document.getElementById('val-overlap').textContent = `${state.overlapRatio.toFixed(2)}×`;
  sharedUniforms.uOverlapRatio.value = state.overlapRatio;
});

const smoothEl = document.getElementById('ctrl-smooth');
smoothEl.addEventListener('input', (e) => {
  state.smoothRadiusMult = Number(e.target.value) / 10;
  document.getElementById('val-smooth').textContent = `${state.smoothRadiusMult.toFixed(1)}×`;
});
smoothEl.addEventListener('change', (e) => { rebuildFleckConversion(false); e.target.blur(); });

document.getElementById('ctrl-colorpreset').addEventListener('change', (e) => {
  applyColorPreset(e.target.value);
  rebuildFleckConversion(false);
  e.target.blur();
});
document.getElementById('ctrl-skipinner').addEventListener('change', (e) => {
  state.skipInnerLining = e.target.checked;
  rebuildFleckConversion(false);
  e.target.blur();
});
document.querySelectorAll('#cam-buttons .mode-btn').forEach((b) => {
  b.addEventListener('click', () => { setCameraPreset(b.dataset.cam); b.blur(); });
});
document.getElementById('ctrl-shape').addEventListener('change', (e) => {
  state.fleckShape = Number(e.target.value);
  sharedUniforms.uFleckShape.value = state.fleckShape;
  e.target.blur();
});
document.getElementById('ctrl-outline').addEventListener('change', (e) => {
  state.showOutline = e.target.checked;
  if (activeConverter) activeConverter.setShowOutline(state.showOutline);
  e.target.blur();
});
document.getElementById('ctrl-cone').addEventListener('change', (e) => {
  state.depthCone = e.target.checked;
  sharedUniforms.uDepthCone.value = state.depthCone ? 1.0 : 0.0;
  if (activeConverter && activeConverter.setDepthConeEnabled) activeConverter.setDepthConeEnabled(state.depthCone);
  e.target.blur();
});
document.getElementById('ctrl-soft').addEventListener('change', (e) => {
  state.softBand = e.target.checked;
  sharedUniforms.uSoftLightBand.value = state.softBand ? 1.0 : 0.0;
  e.target.blur();
});
document.getElementById('ctrl-cull').addEventListener('change', (e) => {
  state.backCull = e.target.checked;
  sharedUniforms.uBackCull.value = state.backCull ? 1.0 : 0.0;
  e.target.blur();
});
document.getElementById('ctrl-animfps').addEventListener('change', (e) => { state.animFps = Number(e.target.value); e.target.blur(); });
document.getElementById('ctrl-plastic').addEventListener('change', (e) => {
  state.plastic = e.target.checked;
  sharedUniforms.uPlasticMode.value = state.plastic ? 1.0 : 0.0;
  e.target.blur();
});
document.getElementById('ctrl-sun').addEventListener('input', (e) => {
  state.sunAngle = Number(e.target.value);
  document.getElementById('val-sun').textContent = `${state.sunAngle}°`;
});
document.getElementById('ctrl-orbit').addEventListener('change', (e) => { state.autoOrbit = e.target.checked; e.target.blur(); });
document.getElementById('ctrl-pan').addEventListener('change', (e) => {
  state.autoPan = e.target.checked;
  if (state.autoPan) {
    panPhase = 0;
    panPrevOffset = 0;
  }
  e.target.blur();
});
document.getElementById('ctrl-autosun').addEventListener('change', (e) => { state.autoSun = e.target.checked; e.target.blur(); });
document.getElementById('ctrl-walk').addEventListener('change', (e) => { state.autoWalk = e.target.checked; e.target.blur(); });
document.getElementById('ctrl-gridpx').addEventListener('input', (e) => {
  state.pixelGridSize = Number(e.target.value);
  document.getElementById('val-gridpx').textContent = `${state.pixelGridSize} px`;
  updateSplitOverlayVisibility();
});
document.getElementById('ctrl-gridlines').addEventListener('change', (e) => {
  state.showGridLines = e.target.checked;
  pixelBlitMat.uniforms.uShowGridLines.value = state.showGridLines ? 1.0 : 0.0;
  e.target.blur();
});
document.getElementById('ctrl-splitlabels').addEventListener('change', (e) => {
  state.showSplitLabels = e.target.checked;
  updateSplitOverlayVisibility();
  e.target.blur();
});
document.getElementById('btn-clean-rec').addEventListener('click', (e) => {
  setUiHidden(true);
  e.target.blur();
});
document.getElementById('ctrl-env').addEventListener('change', (e) => {
  state.showEnv = e.target.checked;
  env.treeGroup.visible = state.showEnv;
  env.propsGroup.visible = state.showEnv;
  env.shadowTreeGroup.visible = state.showEnv;
  env.shadowPropsGroup.visible = state.showEnv;
  e.target.blur();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function renderShadowMap() {
  const rad = THREE.MathUtils.degToRad(state.sunAngle);
  sharedUniforms.uLightDir.value.set(Math.sin(rad) * 0.72, 0.78, Math.cos(rad) * 0.72).normalize();
  subjectSunLight.position.copy(sharedUniforms.uLightDir.value).multiplyScalar(10.0).add(playerPos);

  shadowCam.position.copy(sharedUniforms.uLightDir.value).multiplyScalar(10.0).add(playerPos);
  shadowCam.lookAt(playerPos.x, 0.75, playerPos.z);
  shadowCam.updateMatrixWorld(true);
  shadowCam.updateProjectionMatrix();
  sharedUniforms.uShadowMatrix.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);

  renderer.setRenderTarget(shadowRT);
  renderer.setClearColor(0xffffff, 1);
  renderer.clear();
  if (state.showEnv) renderer.render(shadowEnvScene, shadowCam);

  if (activeRoot) {
    const visStates = [];
    activeRoot.traverse((o) => {
      if (o.isMesh) {
        visStates.push([o, o.visible]);
        o.visible = true;
      }
    });
    const prevOverride = subjectScene.overrideMaterial;
    subjectScene.overrideMaterial = depthOverrideMat;
    renderer.autoClear = false;
    renderer.render(subjectScene, shadowCam);
    renderer.autoClear = true;
    subjectScene.overrideMaterial = prevOverride;
    for (const [o, v] of visStates) o.visible = v;
  }
}

updateEmptyCardVisibility();
updateSplitOverlayVisibility();

const clock = new THREE.Clock();
let simTime = 0;
let fpsFrames = 0;
let fpsAccum = 0;
let currentFps = 60;
let glbSteppedAccum = 0;
let panPhase = 0;
let panPrevOffset = 0;

function renderPixelGridIntoViewport(cam, vx, vy, vw, vh) {
  const rtW = Math.max(16, Math.round(vw / state.pixelGridSize));
  const rtH = Math.max(16, Math.round(vh / state.pixelGridSize));
  const { envRT, subjRT } = ensurePixelRTs(rtW, rtH);

  renderer.setScissorTest(false);
  renderer.setRenderTarget(envRT);
  renderer.setClearColor(skyColor, 1);
  renderer.clear();
  renderer.render(envScene, cam);

  renderer.setRenderTarget(subjRT);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.state.buffers.color.setMask(false);
  renderer.state.buffers.color.setLocked(true);
  renderer.render(envScene, cam);
  renderer.state.buffers.color.setLocked(false);
  renderer.state.buffers.color.setMask(true);
  renderer.autoClear = false;
  renderer.render(subjectScene, cam);
  renderer.autoClear = true;

  renderer.setRenderTarget(null);
  renderer.setViewport(vx, vy, vw, vh);
  renderer.setScissor(vx, vy, vw, vh);
  renderer.setScissorTest(true);
  pixelBlitMat.uniforms.uEnvTex.value = envRT.texture;
  pixelBlitMat.uniforms.uSubjTex.value = subjRT.texture;
  pixelBlitMat.uniforms.uGridRes.value.set(envRT.width, envRT.height);
  pixelBlitMat.uniforms.uShowGridLines.value = state.showGridLines ? 1.0 : 0.0;
  renderer.render(pixelBlitScene, pixelBlitCam);
}

function animate() {
  requestAnimationFrame(animate);
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const dt = state.paused ? 0 : rawDt;
  simTime += dt;
  const t = simTime;
  sharedUniforms.uTime.value = t;

  fpsFrames++;
  fpsAccum += rawDt;
  if (fpsAccum >= 0.4) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsFrames = 0;
    fpsAccum = 0;
    const count = activeConverter ? activeConverter.count : 0;
    const ms = activeConverter ? activeConverter.buildMs : 0;
    const modeTag = state.viewMode === 'split3' ? `三栏对比(网格${state.pixelGridSize}px)`
      : (state.viewMode === 'pixelgrid' ? `像素网格(${state.pixelGridSize}px)`
        : (state.viewMode === 'raw' ? '原模型' : 'Surface Fleck'));
    hudStats.textContent = activeConverter
      ? `${modeTag} | 面片: ${count} | 耗时: ${ms}ms | FPS: ${currentFps}${state.paused ? ' [已暂停]' : ''}`
      : `${modeTag} | 待导入本地 .glb / .gltf 模型 | FPS: ${currentFps}`;
  }

  let moveF = 0;
  let moveR = 0;
  if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) moveF += 1;
  if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) moveF -= 1;
  if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) moveR += 1;
  if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) moveR -= 1;

  const isManualMove = (moveF !== 0 || moveR !== 0);
  const isSprinting = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight');
  const prevX = playerPos.x;
  const prevZ = playerPos.z;
  let isMoving = false;
  let targetLoco = 'idle';

  if (isManualMove && !state.paused) {
    isMoving = true;
    targetLoco = isSprinting ? 'run' : 'walk';
    camera.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-5) _camFwd.set(0, 0, -1);
    _camFwd.normalize();
    _camRight.crossVectors(_camFwd, _worldUp).normalize();
    _moveDir.set(0, 0, 0).addScaledVector(_camFwd, moveF).addScaledVector(_camRight, moveR);
    if (_moveDir.lengthSq() > 1e-5) {
      _moveDir.normalize();
      const speed = isSprinting ? 3.60 : 1.42;
      playerPos.x = Math.max(-8.5, Math.min(8.5, playerPos.x + _moveDir.x * speed * dt));
      playerPos.z = Math.max(-8.5, Math.min(8.5, playerPos.z + _moveDir.z * speed * dt));
      playerYaw = lerpAngle(playerYaw, Math.atan2(_moveDir.x, _moveDir.z), Math.min(1, dt * 12.0));
    }
  } else if (state.autoWalk && !state.paused) {
    isMoving = true;
    targetLoco = 'walk';
    const nextX = Math.sin(t * 0.72) * 1.45;
    const nextZ = Math.sin(t * 0.36) * 0.55;
    const vx = nextX - playerPos.x;
    const vz = nextZ - playerPos.z;
    if (vx * vx + vz * vz > 1e-7) {
      playerYaw = lerpAngle(playerYaw, Math.atan2(vx, vz), Math.min(1, dt * 10.0));
    }
    playerPos.x = nextX;
    playerPos.z = nextZ;
  }

  const dxMove = playerPos.x - prevX;
  const dzMove = playerPos.z - prevZ;
  if (Math.abs(dxMove) > 1e-6 || Math.abs(dzMove) > 1e-6) {
    controls.target.x += dxMove;
    controls.target.z += dzMove;
    camera.position.x += dxMove;
    camera.position.z += dzMove;
  }

  if (state.autoOrbit && !state.paused) {
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.55);
    camera.position.copy(controls.target).add(offset);
  }
  if (state.autoPan && !state.paused) {
    panPhase += dt * 0.85;
    const curOff = Math.sin(panPhase) * 0.22;
    const deltaOff = curOff - panPrevOffset;
    panPrevOffset = curOff;
    camera.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-5) _camFwd.set(0, 0, -1);
    _camFwd.normalize();
    _camRight.crossVectors(_camFwd, _worldUp).normalize();
    camera.position.addScaledVector(_camRight, deltaOff);
    controls.target.addScaledVector(_camRight, deltaOff);
  }
  if (state.autoSun && !state.paused) {
    state.sunAngle = (state.sunAngle + dt * 28.0) % 360.0;
    const sunEl = document.getElementById('ctrl-sun');
    const sunVal = document.getElementById('val-sun');
    if (sunEl) sunEl.value = String(Math.round(state.sunAngle));
    if (sunVal) sunVal.textContent = `${Math.round(state.sunAngle)}°`;
  }
  controls.update();

  if (activeRoot) {
    activeRoot.position.copy(playerPos);
    activeRoot.rotation.y = playerYaw;
    const asset = getActiveAsset();
    if (!state.paused && asset && asset.mixer) {
      if (!manualClipLock && (targetLoco !== locoState || isMoving)) {
        const desiredClip = findLocoClipIndex(asset, targetLoco);
        if (desiredClip >= 0 && asset.clipIndex !== desiredClip) {
          crossfadeGlbClip(asset, desiredClip, isMoving ? 0.14 : 0.22);
        }
      }
      locoState = targetLoco;
      if (state.animFps > 0) {
        if (state.animFps >= 55) {
          asset.mixer.update(dt);
        } else {
          glbSteppedAccum += dt;
          const step = 1.0 / state.animFps;
          if (glbSteppedAccum >= step) {
            asset.mixer.update(step);
            glbSteppedAccum -= step;
          }
        }
      }
    }
    activeRoot.updateMatrixWorld(true);
    if (activeConverter && (state.viewMode === 'flecks' || state.viewMode === 'split3')) {
      activeConverter.updateBoneTexture();
    }
  }

  env.updateEnv(t);
  renderer.setScissorTest(false);
  renderShadowMap();

  const W = window.innerWidth;
  const H = window.innerHeight;
  renderer.setRenderTarget(null);

  if (state.viewMode === 'split3') {
    const w0 = Math.floor(W / 3);
    const w1 = Math.floor(W / 3);
    const w2 = W - w0 - w1;

    splitCam.position.copy(camera.position);
    splitCam.quaternion.copy(camera.quaternion);
    splitCam.fov = camera.fov;
    splitCam.near = camera.near;
    splitCam.far = camera.far;
    splitCam.aspect = Math.max(0.1, w0 / Math.max(1, H));
    splitCam.updateProjectionMatrix();
    splitCam.updateMatrixWorld(true);

    // Column 1 (Left): Original 3D
    if (activeRoot) setAllMeshesVisible(activeRoot, true);
    if (activeConverter) activeConverter.fleckGroup.visible = false;
    renderer.setViewport(0, 0, w0, H);
    renderer.setScissor(0, 0, w0, H);
    renderer.setScissorTest(true);
    renderer.setClearColor(skyColor, 1);
    renderer.clear();
    renderer.render(envScene, splitCam);
    if (activeRoot) {
      renderer.autoClear = false;
      renderer.render(subjectScene, splitCam);
      renderer.autoClear = true;
    }

    // Column 2 (Center): Screen-Space Pixel Grid
    splitCam.aspect = Math.max(0.1, w1 / Math.max(1, H));
    splitCam.updateProjectionMatrix();
    renderPixelGridIntoViewport(splitCam, w0, 0, w1, H);

    // Column 3 (Right): Surface Fleck Rendering
    splitCam.aspect = Math.max(0.1, w2 / Math.max(1, H));
    splitCam.updateProjectionMatrix();
    if (activeRoot) {
      activeRoot.traverse((o) => {
        if (o.isMesh) o.visible = excludedNames.has(o.name);
      });
    }
    if (activeConverter) activeConverter.fleckGroup.visible = true;
    renderer.setRenderTarget(null);
    renderer.setViewport(w0 + w1, 0, w2, H);
    renderer.setScissor(w0 + w1, 0, w2, H);
    renderer.setScissorTest(true);
    renderer.setClearColor(skyColor, 1);
    renderer.clear();
    renderer.render(envScene, splitCam);
    if (activeRoot && activeConverter) {
      renderer.autoClear = false;
      renderer.render(fleckScene, splitCam);
      renderer.render(subjectScene, splitCam);
      renderer.autoClear = true;
    }

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
  } else if (state.viewMode === 'pixelgrid') {
    if (activeRoot) setAllMeshesVisible(activeRoot, true);
    if (activeConverter) activeConverter.fleckGroup.visible = false;
    renderPixelGridIntoViewport(camera, 0, 0, W, H);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
  } else {
    renderer.setViewport(0, 0, W, H);
    renderer.setClearColor(skyColor, 1);
    renderer.clear();
    renderer.render(envScene, camera);
    renderer.autoClear = false;
    renderer.render(fleckScene, camera);
    renderer.render(subjectScene, camera);
    renderer.autoClear = true;
  }
}

animate();
