# Surface Fleck Rendering (`v0.1.0` — Experimental Prototype)

**Make pixels belong to the 3D surface itself, not a flat 2D screen grid.**

[🎬 Full Demo & Breakdown Video (YouTube)](https://www.youtube.com/watch?v=-kddbUOCXjQ) · [中文 README](./README.md) · [Technical Principles (English)](./docs/PRINCIPLES_EN.md) · [技术原理详解（中文）](./docs/PRINCIPLES_ZH.md) · [Contributing & Continuation Guide](./CONTRIBUTING.md) · [MIT License](./LICENSE)

---

[![Surface Fleck 3-Column Comparison](./docs/preview.jpg)](https://www.youtube.com/watch?v=-kddbUOCXjQ)

> Left: **Original 3D Model** | Center: **Traditional Screen-Space Pixel Grid (5px)** | Right: **Surface Fleck Rendering**
>
> 🎬 **Full Demo & Technical Breakdown Video**: [Watch on YouTube (`3D Pixel Art: Surface Fleck`)](https://www.youtube.com/watch?v=-kddbUOCXjQ)
>
> **Asset Notice (Bring Your Own Model)**: For copyright compliance, **no 3D character model is bundled in this repository** (the screenshot above is for visual illustration only and the depicted model is not distributed here). Simply **select or drag & drop your own licensed `.glb` / `.gltf` model** into the local web tool to try the live 3-column comparison immediately. Feel free to dive into the source code and technical docs to study and improve the core technique!

---

## What Is This Experiment?

The most common way to pixelize 3D models is **screen-space downsampling** (rendering at low resolution and nearest-neighbor upscaling). While effortless to apply, it projects every object onto the same fixed 2D pixel grid—causing noticeable silhouette jitter, stair-step popping, and blinking eyes/hair details whenever the character moves or the camera orbits freely.

**Surface Fleck Rendering** takes an object-space approach inspired loosely by surfel rendering, billboard splatting, and point-based NPR:

- **No full-screen downsampling**: the surrounding 3D world can render at full native resolution.
- **Pixels attached to the 3D surface**: the model's surface is resampled into tens of thousands of small camera-facing square quads (**flecks**).
- **Native animation & lighting**: each fleck inherits barycentric skinning weights, Morph Targets (BlendShapes), linear UV-footprint color, and smoothed surface normals, so characters run existing skeletal animations and receive dynamic 3D lighting & cast shadows under a completely free 360° camera.

> **Transparency Note & Open Call for Community Continuation**
>
> This is an **experimental `v0.1.0` prototype**, not a production-ready rendering engine. The author is a pixel-art enthusiast rather than a professional graphics engineer, developed this prototype heavily with AI assistance, and **may not be able to actively maintain or polish it long-term**.
>
> All core source code (the interactive 3-column web comparison tool, the offline `.glb` converter, and technical docs) is open-sourced under MIT so graphics developers, shader programmers, technical artists, and indie devs can study it freely. **Pull Requests, independent Forks, algorithmic breakthroughs, and ports to Godot / Unity / Unreal are enthusiastically encouraged!** See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Quick Start (Upload Your Own Licensed Model)

Requires **Node.js 18+** (only dependency: `three`).

### 1. Run the Interactive 3-Column Web Comparison Lab

```bash
git clone https://github.com/ycz15262746/Surface-Fleck-Rendering.git
cd Surface-Fleck-Rendering
npm install
npm start
```

Open **`http://127.0.0.1:5173`** in your browser:

- **Load your own licensed model**: click **"Select local `.glb` / `.gltf` model"** on the start overlay or drag & drop any `.glb` / `.gltf` file you have rights to use directly onto the browser window. Everything is processed **100% locally in your browser** (nothing is uploaded to any server).
- **Controls**:
  - `Mouse Drag / Scroll`: 360° synchronized orbit & zoom across all 3 columns (`Original 3D | Screen-Space Pixel Grid | Surface Fleck`)
  - `WASD` / `Shift`: walk & run locomotion (automatically switches Idle/Walk/Run clips when present)
  - Top-right **`Expand`** panel: live sliders for Poisson spacing, face density multiplier, overlap ratio, per-part UV color sampling modes, bilateral normal smoothing, pixel grid resolution, optional grid-line overlay, slow horizontal pan (jitter test), and rotating sun light
  - `H`: toggle clean fullscreen view (hide/show UI)
  - `Space`: pause/resume animation; `R`: reset position

### 2. Offline CLI GLB Converter

Convert your own rigged `.glb` model offline into a standard `.glb` composed of Surface Flecks (preserving original skins, `JOINTS_0`/`WEIGHTS_0`, Morph Targets, and animations byte-for-byte for Godot 4, Three.js, etc.):

```bash
node converter/bake_flecks_glb.mjs <input.glb> <output.glb> --spacing=0.006 --face-mult=1.5 --smooth=2.4
```

Show all CLI flags:

```bash
node converter/bake_flecks_glb.mjs --help
```

---

## Where to Study the Core Technique

See [docs/PRINCIPLES_EN.md](./docs/PRINCIPLES_EN.md) for the full design rationale. The core implementation lives in three files:

1. **Surface Sampling, UV-Footprint Color & Normal Smoothing** — [`src/meshToFlecks.js`](./src/meshToFlecks.js): layered area-weighted Poisson sampling, 2-pass tangent relaxation, local `Face`/`Head` density boost, per-part linear UV sampling (25% dark-tail trimmed mean on outfits, mean on hair, crisp point on faces), same-part bilateral normal smoothing, and GPU bone-matrix texture updates.
2. **Surface Fleck Shaders & 3-Column Parity Pipeline** — [`src/shaders.js`](./src/shaders.js) & [`src/main.js`](./src/main.js): camera-facing square quad expansion, per-fleck flat 3-band cel shading with dynamic shadows, and an sRGB-matched offscreen screen-space pixel grid pass.
3. **Offline `.glb` Baker** — [`converter/bake_flecks_glb.mjs`](./converter/bake_flecks_glb.mjs): standalone Node.js CLI tool outputting standard glTF 2.0 `.glb` assets with interpolated skin weights and Morph Targets.

---

## Known Limitations & Open Research Challenges

- **Distance Aliasing / Shimmer**: fleck size is currently fixed in world space, so very distant cameras pack sub-pixel flecks together and can shimmer (no distance LOD decimation or screen-space minimum clamp yet).
- **Fleck Count & Overdraw**: detailed characters often need 30k–75k overlapping flecks, which runs smoothly on desktop GPUs but needs culling/LOD/instancing optimization for crowds or mobile hardware.
- **Extreme Close-Up / Large Morph Artifacts**: during very close views or strong facial morphs (like closed-eye smiles), closely layered inner geometry flecks can occasionally poke through by a pixel or two.
- **Perspective Pixel Scaling**: world-space pixels shrink with perspective distance, which differs subtly from uniform-size 2D pixel sprites.
- **CLI Texture Decoder**: `converter/bake_flecks_glb.mjs` currently uses a zero-dependency pure-Node PNG decoder (embedded JPEG textures in `.glb` are supported in the browser lab via native browser decoding, not yet in the offline CLI script).

---

## License & Attribution

Released under the **[MIT License](./LICENSE)**. You are free to use, modify, fork independently, and build upon this prototype for personal or commercial projects while keeping the license notice.

As a friendly non-binding request: if this experiment inspires your project or you build something awesome on top of it, a brief credit or mention would mean a lot!
