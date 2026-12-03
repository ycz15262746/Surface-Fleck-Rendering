import * as THREE from 'three';

const SHADOW_CHUNK = /* glsl */ `
uniform sampler2D uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec2 uShadowTexelSize;

float sampleShadow(vec3 worldPos, vec3 normal, vec3 lightDir) {
  float ndotl = dot(normal, lightDir);
  float bias = mix(0.0045, 0.0012, clamp(ndotl, 0.0, 1.0));
  vec4 sc = uShadowMatrix * vec4(worldPos + normal * 0.015, 1.0);
  vec3 proj = sc.xyz / sc.w;
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 1.0) {
    return 1.0;
  }
  float lit = 0.0;
  for (int dx = -1; dx <= 1; dx++) {
    for (int dy = -1; dy <= 1; dy++) {
      float d = texture2D(uShadowMap, proj.xy + vec2(float(dx), float(dy)) * uShadowTexelSize).r;
      lit += (proj.z - bias <= d) ? 1.0 : 0.0;
    }
  }
  return lit / 9.0;
}
`;

const SHADING_CHUNK = /* glsl */ `
vec3 applyStylizedLight(vec3 baseCol, vec3 normal, vec3 viewDir, vec3 lightDir, float shadow, float plasticMode, float ditherPattern) {
  vec3 N = normalize(normal);
  vec3 L = normalize(lightDir);
  vec3 V = normalize(viewDir);
  float ndotl = dot(N, L);

  if (plasticMode > 0.5) {
    float diff = max(ndotl, 0.0) * shadow;
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.45 * shadow;
    vec3 ambient = baseCol * vec3(0.28, 0.29, 0.32);
    return ambient + baseCol * diff * 0.85 + vec3(1.0) * spec;
  }

  float litVal = (ndotl * 0.5 + 0.5) * mix(0.32, 1.0, shadow);
  float lBias = litVal + (ditherPattern - 0.5) * 0.06;

  vec3 highlightCol = baseCol * vec3(1.12, 1.08, 0.94) + vec3(0.05, 0.04, 0.0);
  vec3 midCol = baseCol;
  vec3 shadowCol = baseCol * vec3(0.56, 0.58, 0.72) + vec3(0.01, 0.015, 0.045);

  vec3 col = shadowCol;
  if (lBias > 0.68) col = highlightCol;
  else if (lBias > 0.40) col = midCol;
  return clamp(col, 0.0, 1.0);
}
`;

// Environment: No-UV World-Space Triplanar Pixel-Snapped Material (ground, stone ruin pillar)
export function createTriplanarPixelMaterial(options) {
  const {
    colorA = new THREE.Color(0x557548),
    colorB = new THREE.Color(0x47643d),
    colorC = new THREE.Color(0x698854),
    pixelScale = 12.0,
    style = 0, // 0=grass ground, 1=stone bricks
    sharedUniforms,
  } = options;

  return new THREE.ShaderMaterial({
    uniforms: {
      uColorA: { value: colorA },
      uColorB: { value: colorB },
      uColorC: { value: colorC },
      uPixelScale: { value: pixelScale },
      uStyle: { value: style },
      uLightDir: sharedUniforms.uLightDir,
      uShadowMap: sharedUniforms.uShadowMap,
      uShadowMatrix: sharedUniforms.uShadowMatrix,
      uShadowTexelSize: sharedUniforms.uShadowTexelSize,
      uPlasticMode: sharedUniforms.uPlasticMode,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uPixelScale;
      uniform float uStyle;
      uniform vec3 uLightDir;
      uniform float uPlasticMode;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      ${SHADOW_CHUNK}
      ${SHADING_CHUNK}

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      vec3 samplePattern(vec2 p) {
        vec2 cell = floor(p);
        float r = hash21(cell);
        if (uStyle > 0.5) {
          float row = floor(cell.y / 6.0);
          float bx = mod(cell.x + mod(row, 2.0) * 6.0, 12.0);
          float by = mod(cell.y, 6.0);
          if (bx < 1.0 || by < 1.0) return uColorB * 0.72;
          float brickVar = hash21(vec2(floor((cell.x + mod(row, 2.0) * 6.0) / 12.0), row));
          return mix(uColorA, uColorC, floor(brickVar * 3.0) / 2.0) * mix(0.94, 1.06, r);
        }
        if (r > 0.86) return uColorC;
        if (r < 0.18) return uColorB;
        return uColorA;
      }

      void main() {
        vec3 an = abs(vNormal);
        vec2 proj;
        if (an.y >= an.x && an.y >= an.z) proj = vWorldPos.xz;
        else if (an.x >= an.z) proj = vWorldPos.zy;
        else proj = vWorldPos.xy;

        vec3 baseCol = samplePattern(proj * uPixelScale);
        float sh = sampleShadow(vWorldPos, vNormal, uLightDir);
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 col = applyStylizedLight(baseCol, vNormal, viewDir, uLightDir, sh, uPlasticMode, 0.5);

        float dist = length(cameraPosition - vWorldPos);
        float fog = clamp((dist - 10.0) / 28.0, 0.0, 0.85);
        vec3 fogCol = vec3(0.70, 0.78, 0.86);
        col = mix(col, fogCol, fog);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Pixel-Leaf Anime Tree Shader
export function createTreeLeafMaterial(leafTexture, sharedUniforms) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uLeafMap: { value: leafTexture },
      uLightDir: sharedUniforms.uLightDir,
      uTime: sharedUniforms.uTime,
      uPlasticMode: sharedUniforms.uPlasticMode,
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCanopyNormal;
      attribute float aSeed;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vCanopyNormal;
      varying float vSeed;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vCanopyNormal = normalize(mat3(modelMatrix) * aCanopyNormal);
        vSeed = aSeed;

        vec3 center = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sway = sin(uTime * 1.8 + center.x * 1.7 + center.y * 0.9 + aSeed * 6.28) * 0.06;
        center.x += sway;
        center.y += cos(uTime * 1.4 + aSeed * 6.28) * 0.025;

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float cardScale = mix(0.36, 0.54, aSeed);
        vec3 wp = center + (camRight * position.x + camUp * position.y) * cardScale;
        vWorldPos = wp;

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uLeafMap;
      uniform vec3 uLightDir;
      uniform float uPlasticMode;
      varying vec2 vUv;
      varying vec3 vCanopyNormal;
      varying float vSeed;
      varying vec3 vWorldPos;

      void main() {
        vec4 tex = texture2D(uLeafMap, vUv);
        if (tex.a < 0.5) discard;

        float ndotl = dot(normalize(vCanopyNormal), normalize(uLightDir));
        float t = clamp(ndotl * 0.5 + 0.5 + (vSeed - 0.5) * 0.14 + (tex.r - 0.5) * 0.10, 0.0, 1.0);

        vec3 deepRed = vec3(0.56, 0.07, 0.06);
        vec3 warmOrange = vec3(0.86, 0.44, 0.06);
        vec3 brightYellow = vec3(0.98, 0.90, 0.14);

        vec3 col;
        if (uPlasticMode > 0.5) {
          col = mix(vec3(0.25, 0.22, 0.05), vec3(0.96, 0.85, 0.20), t);
        } else {
          if (t > 0.68) col = brightYellow;
          else if (t > 0.48) col = mix(warmOrange, brightYellow, 0.45);
          else if (t > 0.30) col = warmOrange;
          else col = deepRed;
          col *= mix(0.92, 1.06, fract(vSeed * 19.7));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

// Custom shadow-map depth caster (supports SkinnedMesh + MorphTargets)
export function createDepthOnlyMaterial(alphaMap = null) {
  return new THREE.ShaderMaterial({
    side: alphaMap ? THREE.DoubleSide : THREE.FrontSide,
    uniforms: {
      uAlphaMap: { value: alphaMap },
      uUseAlpha: { value: alphaMap ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      varying vec2 vUv;
      void main() {
        vUv = uv;
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAlphaMap;
      uniform float uUseAlpha;
      varying vec2 vUv;
      void main() {
        if (uUseAlpha > 0.5 && texture2D(uAlphaMap, vUv).a < 0.5) discard;
        gl_FragColor = vec4(1.0);
      }
    `,
  });
}

// 1:1 Anime Cel-Shaded Subject Material for Original 3D & Screen-Space Pixel Grid columns
// Uses the EXACT same sunlit highlight / midtone / cool-shadow cel bands & shadow map as Surface Flecks,
// preserving full GPU skinning, Morph Targets, textures, and alpha-cutouts for ANY loaded .glb model!
export function createAnimeReferenceMaterial(origMat, sharedUniforms) {
  const mat = new THREE.MeshLambertMaterial({
    color: origMat && origMat.color ? origMat.color.clone() : new THREE.Color(0xffffff),
    map: origMat ? origMat.map || null : null,
    alphaMap: origMat ? origMat.alphaMap || null : null,
    transparent: origMat ? Boolean(origMat.transparent) : false,
    opacity: origMat && origMat.opacity !== undefined ? origMat.opacity : 1.0,
    alphaTest: origMat && origMat.alphaTest ? origMat.alphaTest : 0.0,
    side: origMat && origMat.side !== undefined ? origMat.side : THREE.FrontSide,
    vertexColors: origMat ? Boolean(origMat.vertexColors) : false,
  });
  mat.customProgramCacheKey = () => 'anime_cel_subject_v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLightDir = sharedUniforms.uLightDir;
    shader.uniforms.uShadowMap = sharedUniforms.uShadowMap;
    shader.uniforms.uShadowMatrix = sharedUniforms.uShadowMatrix;
    shader.uniforms.uShadowTexelSize = sharedUniforms.uShadowTexelSize;
    shader.uniforms.uPlasticMode = sharedUniforms.uPlasticMode;
    shader.uniforms.uSoftLightBand = sharedUniforms.uSoftLightBand;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAnimeWorldPos;
        varying vec3 vAnimeWorldNorm;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vAnimeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vAnimeWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uLightDir;
        uniform sampler2D uShadowMap;
        uniform mat4 uShadowMatrix;
        uniform vec2 uShadowTexelSize;
        uniform float uPlasticMode;
        uniform float uSoftLightBand;
        varying vec3 vAnimeWorldPos;
        varying vec3 vAnimeWorldNorm;

        vec3 animeLinToSrgb(vec3 lin) {
          vec3 c = max(lin, vec3(0.0));
          vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
          vec3 lo = c * 12.92;
          return mix(lo, hi, step(vec3(0.0031308), c));
        }
        vec3 animeSrgbToLin(vec3 srgb) {
          vec3 c = clamp(srgb, 0.0, 1.0);
          vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
          vec3 lo = c / 12.92;
          return mix(lo, hi, step(vec3(0.04045), c));
        }
        float animeSampleShadow(vec3 worldPos, vec3 normal, vec3 lightDir) {
          float ndotl = dot(normal, lightDir);
          float bias = mix(0.0055, 0.0018, clamp(ndotl, 0.0, 1.0));
          vec4 sc = uShadowMatrix * vec4(worldPos + normal * 0.02, 1.0);
          vec3 proj = sc.xyz / sc.w;
          proj = proj * 0.5 + 0.5;
          if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 1.0) return 1.0;
          float lit = 0.0;
          for (int dx = -1; dx <= 1; dx++) {
            for (int dy = -1; dy <= 1; dy++) {
              float d = texture2D(uShadowMap, proj.xy + vec2(float(dx), float(dy)) * uShadowTexelSize).r;
              lit += (proj.z - bias <= d) ? 1.0 : 0.0;
            }
          }
          return lit / 9.0;
        }`
      )
      .replace(
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
        `vec3 aBase = diffuseColor.rgb;
        vec3 aN = normalize(gl_FrontFacing ? vAnimeWorldNorm : -vAnimeWorldNorm);
        vec3 aL = normalize(uLightDir);
        vec3 aV = normalize(cameraPosition - vAnimeWorldPos);
        float aSh = animeSampleShadow(vAnimeWorldPos, aN, aL);
        vec3 aCol;
        if (uPlasticMode > 0.5) {
          float aDiff = max(dot(aN, aL), 0.0) * aSh;
          vec3 aH = normalize(aL + aV);
          float aSpec = pow(max(dot(aN, aH), 0.0), 28.0) * 0.45 * aSh;
          aCol = clamp(aBase * vec3(0.28, 0.29, 0.32) + aBase * aDiff * 0.85 + vec3(aSpec), 0.0, 1.0);
        } else {
          float aLit = (dot(aN, aL) * 0.5 + 0.5) * mix(0.40, 1.0, aSh);
          vec3 aHi  = aBase * vec3(1.10, 1.06, 0.94) + vec3(0.04, 0.032, 0.0);
          vec3 aMid = aBase;
          vec3 aShC = aBase * vec3(0.58, 0.60, 0.74) + vec3(0.01, 0.015, 0.04);
          float aW = (uSoftLightBand > 0.5) ? 0.09 : 0.006;
          aCol = mix(aShC, aMid, smoothstep(0.40 - aW, 0.40 + aW, aLit));
          aCol = mix(aCol, aHi, smoothstep(0.68 - aW, 0.68 + aW, aLit));
          aCol = clamp(aCol, 0.0, 1.0);
        }
        vec3 outgoingLight = animeSrgbToLin(aCol);`
      );
  };
  return mat;
}

// NODE A CLEAN UNIVERSAL GPU-SKINNED FLECK MATERIAL (GLSL3 WebGL2)
export function createGpuSkinnedFleckMaterial(sharedUniforms, boneTex, spacing, isOutlinePass = false, useDepthCone = false) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    defines: useDepthCone ? { USE_DEPTH_CONE: 1 } : {},
    uniforms: {
      uBoneTex: { value: boneTex },
      uLightDir: sharedUniforms.uLightDir,
      uShadowMap: sharedUniforms.uShadowMap,
      uShadowMatrix: sharedUniforms.uShadowMatrix,
      uShadowTexelSize: sharedUniforms.uShadowTexelSize,
      uPlasticMode: sharedUniforms.uPlasticMode,
      uOverlapRatio: sharedUniforms.uOverlapRatio,
      uSpacing: { value: spacing },
      uDepthCone: sharedUniforms.uDepthCone,
      uSoftLightBand: sharedUniforms.uSoftLightBand,
      uBackCull: sharedUniforms.uBackCull,
      uFleckShape: sharedUniforms.uFleckShape,
      uIsOutlinePass: { value: isOutlinePass ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      in vec3 aBindPos;
      in vec3 aBindNorm;
      in vec3 aAnchorColor;
      in vec4 aSkinIndex;
      in vec4 aSkinWeight;
      in float aFleckScale;

      uniform sampler2D uBoneTex;
      uniform sampler2D uShadowMap;
      uniform mat4 uShadowMatrix;
      uniform vec2 uShadowTexelSize;
      uniform vec3 uLightDir;
      uniform float uPlasticMode;
      uniform float uOverlapRatio;
      uniform float uSpacing;
      uniform float uSoftLightBand;
      uniform float uBackCull;
      uniform float uIsOutlinePass;

      out vec3 vShadedCol;
      out vec2 vUv;
      out float vViewZ;
      out float vQuadWorldSize;
      flat out float vProj22;
      flat out float vProj32;

      mat4 fetchBone(int idx) {
        return mat4(
          texelFetch(uBoneTex, ivec2(0, idx), 0),
          texelFetch(uBoneTex, ivec2(1, idx), 0),
          texelFetch(uBoneTex, ivec2(2, idx), 0),
          texelFetch(uBoneTex, ivec2(3, idx), 0)
        );
      }

      float sampleShadowVert(vec3 worldPos, vec3 normal, vec3 lightDir) {
        float ndotl = dot(normal, lightDir);
        float bias = mix(0.0055, 0.0018, clamp(ndotl, 0.0, 1.0));
        vec4 sc = uShadowMatrix * vec4(worldPos + normal * 0.02, 1.0);
        vec3 proj = sc.xyz / sc.w;
        proj = proj * 0.5 + 0.5;
        if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 1.0) return 1.0;
        float lit = 0.0;
        for (int dx = -1; dx <= 1; dx++) {
          for (int dy = -1; dy <= 1; dy++) {
            float d = texture(uShadowMap, proj.xy + vec2(float(dx), float(dy)) * uShadowTexelSize).r;
            lit += (proj.z - bias <= d) ? 1.0 : 0.0;
          }
        }
        return lit / 9.0;
      }

      void main() {
        vUv = uv;
        vProj22 = projectionMatrix[2][2];
        vProj32 = projectionMatrix[3][2];

        mat4 skinMat =
          fetchBone(int(aSkinIndex.x + 0.5)) * aSkinWeight.x +
          fetchBone(int(aSkinIndex.y + 0.5)) * aSkinWeight.y +
          fetchBone(int(aSkinIndex.z + 0.5)) * aSkinWeight.z +
          fetchBone(int(aSkinIndex.w + 0.5)) * aSkinWeight.w;

        vec3 center = (skinMat * vec4(aBindPos, 1.0)).xyz;
        vec3 N = normalize(mat3(skinMat) * aBindNorm);
        vec3 V = normalize(cameraPosition - center);

        if (uBackCull > 0.5 && dot(N, V) < -0.32) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          vShadedCol = vec3(0.0);
          vViewZ = -1.0;
          vQuadWorldSize = 0.0;
          return;
        }

        if (uIsOutlinePass > 0.5) {
          vShadedCol = clamp(aAnchorColor * vec3(0.28, 0.30, 0.36) + vec3(0.01, 0.014, 0.022), 0.0, 1.0);
        } else {
          vec3 L = normalize(uLightDir);
          float sh = sampleShadowVert(center, N, L);
          if (uPlasticMode > 0.5) {
            float diff = max(dot(N, L), 0.0) * sh;
            vec3 H = normalize(L + V);
            float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.45 * sh;
            vShadedCol = clamp(aAnchorColor * vec3(0.28, 0.29, 0.32) + aAnchorColor * diff * 0.85 + vec3(spec), 0.0, 1.0);
          } else {
            float litVal = (dot(N, L) * 0.5 + 0.5) * mix(0.40, 1.0, sh);
            vec3 hiCol  = aAnchorColor * vec3(1.10, 1.06, 0.94) + vec3(0.04, 0.032, 0.0);
            vec3 midCol = aAnchorColor;
            vec3 shCol  = aAnchorColor * vec3(0.58, 0.60, 0.74) + vec3(0.01, 0.015, 0.04);
            float w = (uSoftLightBand > 0.5) ? 0.09 : 0.006;
            vec3 col = mix(shCol, midCol, smoothstep(0.40 - w, 0.40 + w, litVal));
            col = mix(col, hiCol, smoothstep(0.68 - w, 0.68 + w, litVal));
            vShadedCol = clamp(col, 0.0, 1.0);
          }
        }

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 camFwd   = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);

        float baseSize = uSpacing * aFleckScale * uOverlapRatio;
        float size = baseSize;
        vec3 anchor = center;

        if (uIsOutlinePass > 0.5) {
          size = baseSize * 1.24;
          anchor = center + camFwd * (baseSize * 1.35);
        }

        vQuadWorldSize = size;
        vec3 wp = anchor + (camRight * position.x + camUp * position.y) * size;
        vViewZ = (viewMatrix * vec4(anchor, 1.0)).z;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform float uDepthCone;
      uniform float uFleckShape;

      in vec3 vShadedCol;
      in vec2 vUv;
      in float vViewZ;
      in float vQuadWorldSize;
      flat in float vProj22;
      flat in float vProj32;

      out vec4 fragColor;

      void main() {
        vec2 q = abs(vUv - 0.5) * 2.0;

        if (uFleckShape > 0.5) {
          float corner = q.x + q.y;
          if (corner > 1.72) discard;
        }

        #ifdef USE_DEPTH_CONE
        if (uDepthCone > 0.5) {
          float cheb = max(q.x, q.y);
          float vz = vViewZ - cheb * vQuadWorldSize * 0.25;
          float ndcZ = (vProj22 * vz + vProj32) / max(0.0001, -vz);
          gl_FragDepth = ndcZ * 0.5 + 0.5;
        } else {
          gl_FragDepth = gl_FragCoord.z;
        }
        #endif

        fragColor = vec4(vShadedCol, 1.0);
      }
    `,
  });
}
