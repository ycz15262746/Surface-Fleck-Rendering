# Surface Fleck Rendering (`v0.1.0` — Experimental Prototype)

**让像素属于三维物体本身，而不是二维屏幕网格。**

[🎬 演示与原理解析视频 (YouTube)](https://www.youtube.com/watch?v=-kddbUOCXjQ) · [English README](./README_EN.md) · [技术原理详解（中文）](./docs/PRINCIPLES_ZH.md) · [Technical Principles (English)](./docs/PRINCIPLES_EN.md) · [参与贡献与接力指南](./CONTRIBUTING.md) · [MIT License](./LICENSE)

---

[![Surface Fleck 3-Column Comparison](./docs/preview.jpg)](https://www.youtube.com/watch?v=-kddbUOCXjQ)

> 左：**原 3D 模型** ｜ 中：**传统屏幕空间像素网格（5px）** ｜ 右：**Surface Fleck 表面面片化**
>
> 🎬 **完整演示与原理解析视频**：[在 YouTube 观看完整长视频 (`3D Pixel Art: Surface Fleck`)](https://www.youtube.com/watch?v=-kddbUOCXjQ)
>
> **模型声明与体验方式**：出于版权与合规考虑，**本仓库不提供、不内置任何角色模型文件**（上图仅为测试效果示意，图中模型不随仓库分发）。运行本地网页工具后，只需**上传或拖入你自己的合规 `.glb` / `.gltf` 模型**，即可立即实时体验三栏对照与参数调试；感兴趣的朋友也欢迎直接阅读源码与原理文档，深入研究并改进其中的核心技术。

---

## 这个项目在探索什么？

传统的 3D 转像素（屏幕空间降分辨率渲染再放大）虽然简单，但画面里所有物体都被压在同一张固定的二维像素网格里——只要角色走动或相机自由旋转，边缘像素就会不断在格子里“跳变”，眼睛、发丝等细小结构也会不停闪烁消失。

**Surface Fleck Rendering（表面面片化渲染）** 尝试换一种思路：

- **不再降低整个画面的分辨率**；
- 通过表面均匀泊松采样，把 3D 模型的表面转化为数万个附着在物体上的**独立小方片（Fleck）**；
- 每个面片继承原三角面的**骨骼蒙皮权重**、**表情形态键（Morph Targets）**与**平滑后的表面受光法线**，渲染时始终朝向相机展开为锐利像素块；
- 像素真正“长”在 3D 物体表面，随骨骼动画和自由相机连续运动，同时接受真实 3D 光照与阴影。

> **关于项目定位、作者声明与社区接力**
>
> 这是一个 **`v0.1.0` 实验性原型**，不是成熟的生产级渲染管线。作者本人并非专业图形学开发者，整个探索过程（调研、原型代码与 Shader 调试）大量借助了 AI 辅助编程完成，后续也**不一定能长期持续维护与完善**。
>
> 因此，本仓库开源了全部核心实现（网页端实时三栏对比工具、离线 `.glb` 面片转换器及双语原理文档），**非常欢迎对这项技术感兴趣的图形学研究者、Shader 开发者、TA 与独立游戏创作者深入研究、提交 PR，或直接 Fork 出去独立演进 / 移植到 Godot、Unity、Unreal 等引擎**，一起把这套思路做得更完善！详见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

---

## 快速开始（自己上传合规模型即可体验）

环境要求：**Node.js 18+**（唯一依赖为 `three`）。

### 1. 运行网页端实时三栏对比实验台

```bash
git clone https://github.com/ycz15262746/Surface-Fleck-Rendering.git
cd Surface-Fleck-Rendering
npm install
npm start
```

浏览器打开 **`http://127.0.0.1:5173`**，进入页面后：

- **上传你自己的合规模型**：点击页面中央的 **「选择本地 `.glb` / `.gltf` 模型」** 按钮，或直接把你拥有合法使用权的 `.glb` / `.gltf` 模型文件拖入浏览器窗口，即可立即在本地完成转换并开启 **竖直三栏同步对照**（原模型 ｜ 传统屏幕像素网格 ｜ Surface Fleck）。
  *(所有采样与渲染均在本地浏览器完成，不会上传你的模型文件。)*
- **常用交互**：
  - `鼠标拖拽 / 滚轮`：三栏 1:1 同步 360° 自由旋转与缩放
  - `WASD` / `Shift`：角色移动与奔跑（若模型含 Walk/Run/Idle 骨骼动画会自动切换）
  - 右上角 **`展开`**：可实时调节泊松间距、脸部加密倍率、无缝重叠倍率、分部件 UV 取色模式、法线平滑半径、像素网格粗细、中栏网格线开关、自动慢速横向平移（测边缘跳变）与自动转光
  - `H` 键：一键隐藏/恢复 UI（纯净全屏展示/录屏）
  - `空格`：暂停/继续动作；`R`：复位角色位置

### 2. 使用离线命令行转换器（导出标准面片 `.glb`）

如果你希望把自己合规的带骨骼与表情形态键的 `.glb` 模型离线转换为标准面片 `.glb`（保留全部骨骼、权重 `JOINTS_0`/`WEIGHTS_0`、Morph Targets 与动画轨道，便于导入 Godot 4 / Three.js 等引擎）：

```bash
node converter/bake_flecks_glb.mjs <input.glb> <output.glb> --spacing=0.006 --face-mult=1.5 --smooth=2.4
```

查看全部可选参数：

```bash
node converter/bake_flecks_glb.mjs --help
```

---

## 核心技术入口（推荐从这里开始研究）

详细算法推导与设计取舍请阅读 [docs/PRINCIPLES_ZH.md](./docs/PRINCIPLES_ZH.md)，核心代码集中在这三个文件：

1. **表面采样、UV 区域取色与法线平滑**：[`src/meshToFlecks.js`](./src/meshToFlecks.js)
   - 按面积分层表面泊松采样 + 2 轮切面松弛 + `Face`/`Head` 面部局部加密（默认 `1.5×`）；
   - 分部件线性空间 UV 区域取色（服装去暗尾 25% 防黑斑噪点、头发线性均值、面部精准单点保眼神光）；
   - 同部件双边法线平滑（严格剔除不同部件与背面，避免串色）与 GPU 骨骼矩阵纹理驱动。
2. **Surface Fleck 着色器与 1:1 对照管线**：[`src/shaders.js`](./src/shaders.js) & [`src/main.js`](./src/main.js)
   - 视图空间朝向相机的锐利正方面片展开 + 单片纯平三阶卡通受光 + 动态阴影；
   - 独立的屏幕空间像素网格离屏通道（含 IEC sRGB 色彩对齐与 3D 遮挡）。
3. **离线标准 `.glb` 转换器**：[`converter/bake_flecks_glb.mjs`](./converter/bake_flecks_glb.mjs)
   - 零浏览器依赖的 Node.js 离线工具，按重心坐标插值继承原网格的蒙皮权重与全部 Morph Targets，原样保留原模型的 Skins 与 Animations。

---

## 仓库目录结构

```text
Surface-Fleck-Rendering/
├── index.html                   # 竖直三栏对比演示页（上传本地合规 .glb 即可体验）
├── server.mjs                   # 零依赖本地静态开发服务器
├── package.json
├── LICENSE                      # MIT 开源协议
├── CONTRIBUTING.md              # 社区接力与技术攻关指南（中英双语）
├── src/
│   ├── main.js                  # 三栏同步渲染、本地模型拖拽上传、像素网格通道与交互
│   ├── meshToFlecks.js          # 核心表面泊松采样、UV 区域取色、法线平滑与骨骼驱动
│   ├── shaders.js               # Surface Fleck GLSL3 着色器、1:1 对照光照与环境着色器
│   └── sceneEnv.js              # 轻量草地/石柱/像素树对照环境
├── converter/
│   └── bake_flecks_glb.mjs      # 离线 Node.js CLI 转换器（.glb -> 保留骨骼/表情的标准面片 .glb）
└── docs/
    ├── PRINCIPLES_ZH.md         # 核心原理与已知缺陷详解（中文）
    ├── PRINCIPLES_EN.md         # Technical Principles & Known Limitations (English)
    └── preview.jpg              # 三栏效果对比示意图（原模型 | 像素化网格 | Surface Fleck）
```

---

## 已知缺陷与诚邀社区完善的方向

本原型仍有不少明显未解决的问题，也正是开源出来希望能借社区力量继续演进的方向（更多细节见 [CONTRIBUTING.md](./CONTRIBUTING.md)）：

- **远距离闪烁与走样**：当前面片尺寸固定在世界空间，镜头拉远时大量亚像素方片挤在一起仍会出现轻微闪烁（尚未实现基于距离的 LOD 抽稀或屏幕像素下限钳制）。
- **高面片数与 Overdraw 性能开销**：复杂角色在高精度下通常需要 3 万 ~ 7.5 万个带重叠的方片；在独显上表现流畅，但在同屏多角色或移动端上顶点数与像素过度绘制压力较大。
- **极近特写与大幅度表情穿帮**：极端拉近或闭眼等大幅度形变时，紧贴表皮后方的里层网格面片偶尔会因遮挡关系透出少量杂点。
- **透视下的像素尺度变化**：由于像素尺寸定义在 3D 空间中，近大远小与传统 2D 等大像素观感有所不同，是否应引入距离分级像素尺度锁定值得进一步探索。
- **离线转换器贴图格式支持**：当前 `converter/bake_flecks_glb.mjs` 内置纯 Node.js PNG 解码器，暂未内置 JPEG 贴图解码（网页端通过浏览器原生支持 PNG/JPG/WebP 等全部格式）。

---

## 开源协议与一点小小的署名心愿

本项目采用 **[MIT License](./LICENSE)** 开源，你可以自由使用、修改、Fork 独立开发、二次分发或用于个人与商业项目（按 MIT 协议保留版权与许可声明即可）。

另外有一点小小的个人心愿（非协议强制）：如果未来你研究了这套思路、改进了它的代码，或者在它的基础上做出了更棒的渲染方案或游戏作品，方便的话希望能提一下本项目或作者，让我知道这次小小的实验真的帮到了同好。非常感谢！
