# Surface Fleck Rendering (`v0.1.0` — Experimental Prototype)

**Make pixels belong to the 3D surface itself, not a flat 2D screen grid.**

[中文 README](./README.md) · [Technical Principles (English)](./docs/PRINCIPLES_EN.md) · [技术原理详解（中文）](./docs/PRINCIPLES_ZH.md) · [MIT License](./LICENSE)

---

![Surface Fleck 3-Column Comparison](./docs/preview_split3.png)

> Left: **Original 3D Model** | Center: **Traditional Screen-Space Pixel Grid (5px)** | Right: **Surface Fleck Rendering**
> *(Built-in 100% original procedural rigged character; drag & drop any `.glb` / `.gltf` model into the browser to test live!)*

![Close-up Face Comparison with Screen Grid](./docs/preview_face.png)

---

## What Is This Experiment?

The most common way to pixelize 3D models is **screen-space downsampling** (rendering at low resolution and nearest-neighbor upscaling). While effortless to apply, it projects every object onto the same fixed 2D pixel grid—causing noticeable silhouette jitter, stair-step popping, and blinking eyes/hair details whenever the character moves or the camera orbits freely.

**Surface Fleck Rendering** takes an object-space approach inspired loosely by surfel rendering, billboard splatting, and point-based NPR:

- **No full-screen downsampling**: the surrounding 3D world can render at full native resolution.
- **Pixels attached to the 3D surface**: the model's surface is resampled into tens of thousands of small camera-facing square quads (**flecks**).
- **Native animation & lighting**: each fleck inherits barycentric skinning weights, Morph Targets (BlendShapes), linear UV-footprint color, and smoothed surface normals, so characters run existing skeletal animations and receive dynamic 3D lighting & cast shadows under a completely free 360° camera.

> **Transparency Note**
>
> This is an **experimental `v0.1.0` prototype**, not a production-ready rendering engine. The author is a pixel-art enthusiast rather than a professional graphics engineer, and the research, prototype code, and shaders were developed heavily with AI assistance.
>
> This repository contains **only** the web-based 3-column comparison demo, the offline GLB converter, and technical documentation—**no third-party copyrighted character models or private showcase scenes are included**. Contributions, critiques, optimizations, and PRs from graphics developers and technical artists are warmly welcome!

---

## Quick Start

Requires **Node.js 18+** (only dependency: `three`).

### 1. Run the Interactive 3-Column Web Comparison Lab

```bash
git clone https://github.com/ycz15262746/Surface-Fleck-Rendering.git
cd Surface-Fleck-Rendering
npm install
npm start
```

Open **`http://127.0.0.1:5173`** in your browser to inspect the synchronized 3-column view (`Original 3D | Screen-Space Pixel Grid | Surface Fleck`).

- **Test your own 3D models**: drag & drop any rigged `.glb` or `.gltf` file directly onto the browser window.
- **Controls**:
  - `Mouse Drag / Scroll`: 360° synchronized orbit & zoom across all 3 columns
  - `WASD` / `Shift`: walk & run locomotion
  - Top-right **`Expand`** panel: live sliders for Poisson spacing, face density multiplier, overlap ratio, per-part UV color sampling modes, bilateral normal smoothing, pixel grid resolution, optional grid-line overlay, slow horizontal pan (jitter test), and rotating sun light
  - `H`: toggle clean fullscreen view (hide/show UI)
  - `Space`: pause/resume animation; `R`: reset position

### 2. Offline CLI GLB Converter

Convert a rigged `.glb` model offline into a standard `.glb` composed of Surface Flecks (preserving original skins, `JOINTS_0`/`WEIGHTS_0`, Morph Targets, and animations byte-for-byte for Godot 4, Three.js, etc.):

```bash
node converter/bake_flecks_glb.mjs <input.glb> <output.glb> --spacing=0.006 --face-mult=1.5 --smooth=2.4
```

Show all CLI flags:

```bash
node converter/bake_flecks_glb.mjs --help
```

---

## Core Pipeline Summary

See [docs/PRINCIPLES_EN.md](./docs/PRINCIPLES_EN.md) for the full technical breakdown:

1. **Layered Area-Weighted Poisson Sampling + Tangent Relaxation + Local Face Density Boost** — produces uniform, hole-free surface coverage while preserving facial/eye readability (`1.5×` density on `Face`/`Head` meshes).
2. **Per-Part Linear-Space UV-Footprint Color Sampling** — applies a 25% dark-tail trimmed mean on outfits (preventing thin dark anime ink lines from turning into speckled noise), area mean on hair, and crisp single-point lookup on faces to keep eye catchlights sharp.
3. **Same-Part Bilateral Normal Smoothing + Per-Fleck Flat Shading** — flecks billboard toward the camera for crisp pixel edges while shading with smoothed 3D surface normals (isolated per part and front-facing only), yielding flat pixel tiles that read cohesively as 3D volume instead of bumpy voxels.
4. **Native GPU Skinning & Morph Target Inheritance** — interpolates skin weights and blendshapes per sampled fleck so existing skeletal animations play directly on the GPU.

---

## Known Limitations & Areas Seeking Community Help

- **Distance Aliasing / Shimmer**: fleck size is currently fixed in world space, so very distant cameras pack sub-pixel flecks together and can shimmer (no distance LOD decimation or screen-space minimum clamp yet).
- **Fleck Count & Overdraw**: detailed characters often need 30k–75k overlapping flecks, which runs smoothly on desktop GPUs (`200+ FPS` on mid-range RTX cards) but needs culling/LOD optimization for crowds or mobile hardware.
- **Extreme Close-Up / Large Morph Artifacts**: during very close views or strong facial morphs (like closed-eye smiles), closely layered inner geometry flecks can occasionally poke through by a pixel or two.
- **Perspective Pixel Scaling**: world-space pixels shrink with perspective distance, which differs subtly from uniform-size 2D pixel sprites.
- **CLI Texture Decoder**: `converter/bake_flecks_glb.mjs` currently uses a zero-dependency pure-Node PNG decoder (embedded JPEG textures in `.glb` are supported in the browser lab via native browser decoding, not yet in the offline CLI script).

---

## License & Attribution

Released under the **[MIT License](./LICENSE)**. You are free to use, modify, and build upon this prototype for personal or commercial projects while keeping the license notice.

As a friendly non-binding request: if this experiment inspires your project or you build something awesome on top of it, a brief credit or mention would mean a lot!
