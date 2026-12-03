# 参与贡献与社区接力指南 / Contributing & Community Continuation

感谢你对 **Surface Fleck Rendering (`v0.1.0`)** 感兴趣！

本项目的原作者并非专业图形学工程师，不一定能长期持续维护这个仓库。**如果你对 3D 表面像素化渲染感兴趣，非常欢迎你：**

1. **直接提 Issue / Discussions**：分享你的想法、指出原理漏洞或展示你的测试效果；
2. **提交 Pull Request (PR)**：修复缺陷、优化性能或增加新特性；
3. **直接 Fork 独立演进 / 跨引擎移植**：本项目采用 [MIT 协议](./LICENSE)，你可以完全自由地 Fork 出去做成更成熟的独立项目，或将核心算法移植到 **Godot 4 / Unity / Unreal / Blender**。

---

## 本地运行与调试 / Local Setup

```bash
npm install
npm start
# 打开 http://127.0.0.1:5173，拖入你自己的合规 .glb / .gltf 模型即可测试
```

---

## 核心代码地图 / Codebase Map

| 文件 / File | 核心职责 / What Lives Here |
| --- | --- |
| [`src/meshToFlecks.js`](./src/meshToFlecks.js) | 表面按面积泊松采样、切面松弛、面部加密、分部件线性 UV 取色、同部件双边法线平滑、GPU 骨骼纹理驱动 |
| [`src/shaders.js`](./src/shaders.js) | Surface Fleck GLSL3 顶点/片元着色器（朝向相机展开、单片纯平三阶受光、阴影采样、轮廓/深度锥实验开关） |
| [`src/main.js`](./src/main.js) | 竖直三栏同步渲染、传统屏幕空间像素网格离屏通道、模型导入与实时调参面板 |
| [`converter/bake_flecks_glb.mjs`](./converter/bake_flecks_glb.mjs) | 离线 Node.js CLI 转换器（将带骨骼与 Morph Targets 的 `.glb` 烘焙为标准面片 `.glb`） |
| [`docs/PRINCIPLES_ZH.md`](./docs/PRINCIPLES_ZH.md) / [`PRINCIPLES_EN.md`](./docs/PRINCIPLES_EN.md) | 算法思路、已知缺陷与后续研究方向详解 |

---

## 最期待社区攻克的 5 个方向 / Top 5 Open Challenges

1. **远距离抗闪烁与 LOD（Distance LOD & Sub-pixel Anti-aliasing）**
   - 现状：世界空间固定尺寸的面片在镜头拉远时会退化为亚像素，产生轻微高频闪烁。
   - 切入点：`src/shaders.js`（屏幕空间最小尺寸钳制、基于距离的层次抽稀 / 随机渐隐或屏幕像素融合）与 `src/meshToFlecks.js`（给每个面片生成层次优先级 ID）。
2. **减少 Overdraw 与大场景/移动端性能优化（Culling & Overdraw Reduction）**
   - 现状：单个精细角色约 3 万 ~ 7.5 万个带重叠的方片，移动端或同屏多角色时像素过度绘制压力较大。
   - 切入点：`src/shaders.js`（更智能的背面/遮挡剔除、Early-Z 友好的深度写入策略、GPU Compute / Indirect 剔除）。
3. **极近特写与大幅度表情形变的里层穿帮（Close-Up & Morph Inner-Layer Poke-Through）**
   - 现状：闭眼、大笑等强形变时，紧贴表皮背后的内层网格偶尔会透出个别像素点。
   - 切入点：`src/meshToFlecks.js`（更稳健的内壁检测与法线偏移）与 `src/shaders.js`（动态视角深度微偏）。
4. **离线转换器增强（Offline CLI Converter Enhancements）**
   - 现状：`converter/bake_flecks_glb.mjs` 目前内置纯 Node.js PNG 解码，暂不支持内嵌 JPEG / WebP 贴图；尚未自动生成面向各引擎的配套 Shader 模板。
   - 切入点：`converter/bake_flecks_glb.mjs`（加入纯 JS JPEG 解码或可选依赖、支持 Draco 压缩 `.glb`、导出 LOD 层级属性）。
5. **跨引擎原生实现（Engine Ports: Godot 4 / Unity / Unreal）**
   - 离线转换器输出的是 100% 标准的 glTF 2.0 `.glb`（包含 `POSITION`、`NORMAL`、`COLOR_0`、`TEXCOORD_0`、`TEXCOORD_1`、`JOINTS_0`、`WEIGHTS_0` 与 Morph Targets），只需几十行顶点/片元着色器即可在任意支持 glTF 蒙皮的 3D 引擎中复现。

---

## 提交 PR 注意事项 / PR Guidelines

- **严格遵守版权合规**：请勿向仓库提交任何第三方受版权保护的 3D 模型、贴图或商业素材包。
- **保持零多余依赖与易复现**：尽量保持 `npm install && npm start` 开箱即用；若有视觉改进，欢迎在 PR 描述中附上你用合规模型测试的对比截图。
