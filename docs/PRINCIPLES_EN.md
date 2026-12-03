# Surface Fleck Rendering — Technical Principles & Architecture

This document explains how the `v0.1.0` experimental prototype converts arbitrary rigged 3D models into **Surface Flecks**, why each algorithmic stage exists, and which open rendering problems remain unsolved.

---

## 1. Motivation: Why Not Screen-Space, Voxels, or Multi-View Sprites?

| Approach | Mechanism | Strengths | Trade-offs Relative to Our Goal |
| :--- | :--- | :--- | :--- |
| **Screen-Space Pixelization** | Render low-res + nearest-neighbor upscale | Universal, cheapest setup | Every object shares one fixed 2D pixel grid; character movement or free camera orbit causes silhouette swimming and disappearing eye/hair details |
| **Multi-View Sprites** | Author / bake sprites from N angles | Crisp hand-crafted pixel aesthetics | Asset cost explodes for free 360° camera + continuous animations |
| **Voxels** | Fill volume with 3D cubes | Pixels belong to the 3D object | Real lighting exposes 3D cube bevels/faces, reading like LEGO blocks rather than flat pixel clusters |
| **Surface Fleck (This Prototype)** | Resample 3D surface into camera-facing square quads | Pixels live on the 3D surface; free 360° camera + native skeletal animation + full-res environment | Distance shimmer (no LOD yet), high overdraw/fleck counts, close-up morph poke-through (see Section 4) |

Core idea: **instead of slicing the entire image with a 2D screen grid, let every pixel live as a small 3D surface element that travels continuously with the mesh and skeleton.**

---

## 2. Pipeline Overview

```mermaid
flowchart LR
    A["Input 3D Model (.glb / Three.js SkinnedMesh)"] --> B["1. Layered Surface Poisson Sampling + Relaxation + Face Boost"]
    B --> C["2. Per-Part Linear UV-Footprint Color Sampling"]
    C --> D["3. Same-Part Bilateral Normal Smoothing"]
    D --> E["4. Barycentric Skinning & Morph Target Inheritance"]
    E --> F["Output: GPU-Skinned Fleck InstancedMesh / Standard .glb"]
    F --> G["Vertex Shader: GPU Skinning + Per-Fleck Flat Cel Shading + Camera Billboarding"]
    G --> H["Fragment Shader: Crisp Square Pixel Shape + Hardware Depth"]
```

### Stage 1: Layered Area-Weighted Poisson Sampling + Tangent Relaxation + Face Boost
See [src/meshToFlecks.js](../src/meshToFlecks.js) and [converter/bake_flecks_glb.mjs](../converter/bake_flecks_glb.mjs).

Placing quads directly on original mesh vertices creates uneven clumps and holes. Instead:

1. **Area-weighted surface sampling** generates candidate points uniformly over triangle area.
2. **Layered same-surface Poisson repulsion** checks neighbors inside a spatial hash grid, enforcing repulsion *only* between points sharing the same part, similar normal orientation, and close plane offset—so thin double-sided cloth/hair bangs never punch holes in each other.
3. **2-pass mesh-constrained tangent relaxation** nudges points apart along the local tangent plane and re-projects them onto the source mesh for tile-like regularity.
4. **Local density-adaptive scale + overlap ratio** centers each fleck's base size on its local neighbor gap and applies a tunable overlap multiplier (`1.60×–1.75×`) to close gaps without bloating silhouettes.
5. **Local face density boost (`faceDensityMult`)** detects `Face`/`Head` meshes and tightens target spacing (`1.5×` by default) so eyes and facial expressions remain legible while clothing retains bold pixel granularity.

### Stage 2: Per-Part Linear-Space UV-Footprint Color Sampling
Anime 3D textures frequently contain 1–2 px dark ink lines (folds, seams, outlines). Naive single-texel sampling randomly hits those lines and scatters dark speckles across bright clothes.

We compute each fleck's actual UV coverage disk radius and sample in **linear RGB space** using part-aware strategies:
- **Outfits (`trimmed`)**: drops the darkest 25% of texels in the footprint before averaging, stripping thin black ink noise while keeping color blocks clean.
- **Hair (`mean`)**: linear-space area average to preserve smooth hair color gradients.
- **Faces (`point`)**: crisp center-texel lookup so eye catchlights and thin lashes stay sharp.

### Stage 3: Same-Part Bilateral Normal Smoothing + Per-Fleck Flat Shading
- During preprocessing, bind normals are smoothed across nearby flecks within the **same mesh part** and with front-facing agreement (`dot > 0.15`), preventing cross-part or back-face pollution.
- At render time, lighting and shadow-map lookups run **once per fleck** in the vertex shader (`vShadedCol` is flat across the quad).
- Result: each fleck renders as a clean, flat pixel tile, while thousands together convey smooth 3D form and real dynamic shadows.

### Stage 4: Native GPU Skinning & Morph Target Inheritance
- Every sampled point stores its source triangle's barycentric coordinates `(w0, w1, w2)`.
- The offline CLI converter (`converter/bake_flecks_glb.mjs`) interpolates and renormalizes Top-4 bone weights (`JOINTS_0` / `WEIGHTS_0`) and all **Morph Targets (BlendShapes)** onto every fleck while preserving original glTF `skins`, `nodes`, and `animations` byte-for-byte.
- The browser lab (`src/meshToFlecks.js`) packs live bone matrices into an `RGBAFloat` bone texture (`uBoneTex`) every frame and evaluates GPU skinning directly inside the GLSL3 vertex shader before expanding each quad along camera `camRight` and `camUp`.

---

## 3. Offline CLI `.glb` Vertex Schema

`node converter/bake_flecks_glb.mjs input.glb output.glb` emits a standard glTF 2.0 `.glb` where each fleck consists of 4 vertices (2 triangles) carrying:

| Attribute | Type | Meaning |
| :--- | :--- | :--- |
| `POSITION` | `VEC3` | Bind-pose 3D center position of the fleck (with micro-offset to avoid engine degenerate-triangle stripping) |
| `NORMAL` | `VEC3` | Same-part bilateral smoothed shading normal |
| `COLOR_0` | `VEC3` | Linear-space anchor albedo |
| `TEXCOORD_0` | `VEC2` | Quad corner offset (`-0.5 .. +0.5`) for camera-plane expansion in the vertex shader |
| `TEXCOORD_1` | `VEC2` | `x = worldFleckSize`, `y = perFleckSeed` |
| `JOINTS_0` / `WEIGHTS_0` | `VEC4` | Interpolated GPU skinning joint indices & weights |
| Morph Targets | `POSITION` deltas | Interpolated blendshape offsets |

---

## 4. Known Limitations & Open Research Directions

1. **Distance Shimmering / Aliasing (No LOD Yet)**: fixed world-space flecks shrink below 1 screen pixel at far distances and compete in the depth buffer. Future work: distance-based fleck decimation (LOD) and/or minimum screen-size clamping.
2. **Overdraw & High Instance Count**: detailed characters typically use 30k–75k overlapping flecks. Future work: tighter culling, depth pre-pass / Early-Z optimization, and multi-resolution fleck pyramids for crowds or mobile GPUs.
3. **Close-Up / Strong Morph Poke-Through**: during extreme close-ups or strong eyelid/mouth morphs, tightly packed inner-layer flecks can briefly peek through outer layers. Future work: normal-aligned depth bias or refined Chebyshev depth cones.
4. **Perspective Pixel Scaling**: world-space flecks scale naturally with perspective; exploring discrete distance-stepped fleck sizing could bridge closer toward classic constant-size 2D pixel sprites.
