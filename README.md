# PS-MingAI

Photoshop CEP 面板：把当前文档送 **Ming-Image Design-Layer** 拆成多层透明 PNG，按「第 1 张=最前层、最后一张=背景」自动建图层组回填；另带 **Ming-Image 改图 / 文生图** 单张回填。纯 Node + CEP，没有本地 Python 服务、没有模型权重、不开端口。

> 前身 `ps-sensenova-bridge`（商汤额度已停）冻结在 v0.17.0。本仓库是重写版：传输层按蚂蚁接口重做（`edits` 强制 `multipart/form-data`、字段名 `image[]`），只保留 PS 回填这条主线。

## 平台与模型（2026-12-30 核对）

| 平台 | 网关 | 分层模型 | 生图/改图模型 | 改图（图片输入） | 备注 |
|---|---|---|---|---|---|
| 蚂蚁百灵 Ant Ling | `api.ant-ling.com` | `Ming-Image-0.1-Design-Layer` | `Ming-Image-0.2-Design` | 支持（`/v1/images/edits`，multipart，`image[]` 最多 N 张；Layer 仅 1 张） | `Ming-Image-0.1-Design`、`Ling-3.0-flash`、`Ling-3.0-flash-VL` 于 **2026-12-31 00:00** 下线；Layer 0.1 不下线 |
| 蚂蚁数科 DTMaaS | `maas-api.antdigital.com` | `ming-image-0.1-design-layer`（小写 ID） | `ming-image-0.1-design` | 面板里禁用（目录无 0.2-Design，0.1-Design 官方示例只给 generations） | 公开目录共 129 个模型，含 Qwen-Image 3.0、Z-Image、MiniMax 等；**没有 Ming-Image-0.2-Design**；新客 1000 Credit |

两个平台是两套账号、两把 Key。

### 接口事实（都按官方文档，不是猜的）

- `POST /v1/images/edits`：`Content-Type: multipart/form-data`；字段 `model`、`image[]`（文件）、`prompt`、`size`（`auto` 或 `WxH`）、`response_format`（默认 `b64_json`）、`output_format`（默认 `png`）、`watermark`。**不支持** `n`、`quality`、`stream`、`background`、`mask`、`input_fidelity`、`output_compression`、`partial_images`，代码里一个都不传。
- Design-Layer：只接受 1 张输入图，`size` ≥ 512（`Ming-Image-0.2-Design` 生图 ≥ 1K）；输出始终 PNG、整幅同尺寸；层数不是参数，用 `prompt` 引导（示例「分三层」）；`data[]` 的 **index 0 是最前层，最后一张是背景**，所以叠放不需要坐标平移。
- `POST /v1/images/generations`：JSON，`model` 目前只有 `Ming-Image-0.2-Design`（百灵）。
- 超时按 300s 设（官方 demo 512 给 180s、1024 给 600s）。
- **输出尺寸不是照字面给的**（2026-12-30 实测）：Design-Layer 会把输出**面积**吸附到 `512² / 1024² / 2048²` 三档并保持输入宽高比——`941×1672`（1.57MP）实际返回 `1536×2729`（4.19MP 档）；请求 `512x909` 返回 `768×1364`（1.05MP 档）；`512×512` 原样返回。因此传原图尺寸只会被顶到 2048² 档（输出 token ×4、约 38s，且易出现平铺/重复的伪影）。面板 `auto` 会按文档面积选最近档位换算成请求尺寸，置入前再缩回文档像素（`host.jsx` 的 `md.resizeImage`），保证图层与画布严丝合缝。

## 功能

1. **AI 智能分层**：导出当前文档整幅合成图 →（可选）先用 `Ling-3.3-flash` 看图把「分层意图」重写成官方逐层清单 → 送 Design-Layer → 每层落盘为 `layer_<下标>.png` → PS 新建组 `Ming分层_时间`，按自下而上放：`Ming L{n} · 背景` … `Ming L1 · 最前`；尺寸与文档不一致的层先缩放到文档像素再入组。任一层置入失败**整组回滚**；临时文件收尾统一删除。
   - 面板控件：**分几层**（2–6，默认 4）+ **分层意图**（默认「文字标题与卖点（原样保留原文）/ 文字背后的色块·徽标·卡片 / 主体产品 / 背景」）+ **看图重写**勾选（默认开）。
   - 关掉重写时，面板会把粗略意图按官方骨架展开（`Decompose this image into N layers with the following specifications:` / `Number of layers: N` / `Layer 1..N`，最后一项固定当背景）；重写失败或层数对不上也会自动回退到这套模板。
2. **改图**（需百灵；v0.4.0 支持选区局部改图）：
   - **有选区 = 局部改图**：只导出选区外扩 35%（`CROP_PAD`）的裁切图送 `Ming-Image-0.2-Design`，返回后缩放到裁切尺寸、对齐到裁切位置，再用原选区做**自动羽化蒙版**贴回（`host.jsx` `placeLocal`；羽化 = 选区短边 × 12%，夹 8–48px，可在面板「蒙版羽化」手填覆盖，`0` = 关羽化）——选区外像素不动（仅羽化带内有渐变过渡）。
   - **只保留改动区域（v0.4.2，默认勾选）**：0.2-Design 会把整块裁切重画（实测海报 `468×768 → 780×1280`，输出与原裁切整体差 mean 12 / p90 23，文字、阴影、倒影都会挪位），直接回贴会在蒙版里出现「背景错位」。现在回贴前先做逐像素比对（`net-kit.js` `changeMask / blendChanged`：单通道差 ≥ `CHANGE_T=24` 才算改动 → 膨胀 3px → 盒式模糊 4px 软边），**只有真正改动的像素用模型结果，其余保留原裁切像素**——新增的冰块/物体保留，背景、桌面、文字维持原图和四周对齐。面板可取消勾选回到直接用模型输出。
   - **无选区 = 整幅改图**：导出当前文档整幅，返回整图作为新图层盖上（模型会整幅重绘，非目标区域也会轻微变化）。改图接口输出长边只有 1280 左右（如 `780×1280`），文档常比它大，v0.4.2 起 `placeFull` 会先把返回图**缩放到文档尺寸并对齐 (0,0)** 再置入，不再变成居中一小块。
   - **看图重写编辑指令**（默认勾选）：`Ling-3.3-flash` 读参考图，把一句话改写成精确英文编辑指令——先写「改什么 + 位置/锚点 + 具体外观（文字原样引号）」，再写「保持什么不变」（人脸身份/发型/表情/姿势/服装/已有文字/背景/光线/颜色/构图），有选区时把编辑限制在 bbox 内；失败/关闭时回退带同样硬约束的模板（`wrapEditPrompt`）。
   - **实测结论（2026-12-30）**：0.2-Design 的 `edits` 吃「指令」不吃「成图描述」。把整幅画面写成官方 Figma 风格 caption JSON（canvas_settings + layers + 坐标 + color_specs，指定蓝圆 #2F6FD0）送 edits，模型照参考图原样重绘、颜色没改（圆仍橙色 207,126,99）；换成指令式提示词后圆变成鲜蓝 (10,106,245)，矩形/背景几乎不动（115,135,159 vs 120,140,160 / 237,231,219 vs 235,228,215）。所以 B 方案落地为「指令重写」而不是「caption 重写」。
   - **为什么必须插件端做选区**：官方 `/v1/images/edits` 没有 `mask` 参数（文档明确列为不支持的 OpenAI 属性只有 background/n/input_fidelity/output_compression/partial_images/quality/stream，字段表里也没有 mask）；0.2-Design 是「参考图 + 文字」驱动的整图重绘，官方 ComfyUI 编辑工作流原话是"模型会重绘完整图像，因此框外的细节可能会改变"。所以选区保护只能靠裁切 + 蒙版回贴实现。
3. **文生图**：`Ming-Image-0.2-Design` / `ming-image-0.1-design` 文生图 → 回填为新图层。
4. **测试连接**：`GET /v1/models`，并核对当前平台的「分层模型 / 生图模型」是否在返回清单里。

### 官方分层 prompt 与「看图重写」（2026-12-30 核对 HF / GitHub）

- 官方（`inclusionAI/Ming-Image`、`Ming-Image-0.2-Design-Layer` 模型卡）明确：分层由**逐层清单**驱动，不是自由描述；层数从 `Decompose this image into N layers` 或 `Number of layers: N` 解析。规则：Layer 1 是**最前**、最后一层是背景；文字在最前层、原文引号引用不翻译；文字的承托卡片/徽标/横幅单独一层紧贴文字层之后；主体单独一层；背景吸收桌面/阴影/渐变等衬底。
- 面板的「看图重写」照官方 `GUIDED_PROMPT` 流程：把文档图（data URL）+ 粗略意图 + 层数发给 `/v1/chat/completions`（`Ling-3.3-flash`，`enable_thinking:false`，`max_tokens:1500`），清洗返回（去代码围栏、缺 `Decompose...` 头时补头）后作为 `edits` 的 `prompt`。
  - 实测：思考模式（默认）会把 token 全花在 `reasoning` 上导致 content 为空（2000/4000 都可能空），**必须传 `enable_thinking:false`**；关闭后约 1.7s、187 tokens 返回完整清单。`Ling-3.2-flash` 同理可用。
  - `0.2-Design-Layer`（角色绑定拆件、bbox 0–999 xyxy 抠层）**只有开源权重，蚂蚁百灵 / DTMaaS API 都没有**：`/v1/models` 无此 ID，实测调用返回 `404 model_not_found`。官方 CLI 会多返回一张首层合成图，API 的 0.1-Layer **不返回**这张（请求 N 层就回 N 张）。
  - `0.2-Design` 官方推荐 2048×2048（2K 档 2560×1440 / 2432×1824 / 1664×2496）、12 步、CFG 1.0；内部按 1024/2048 级比例桶选档，任意尺寸可能被 resize——与面板实测一致。

## 安装

1. 双击 `安装.bat`（复制 `com.mingai.ps.bridge` 到 `%APPDATA%\Adobe\CEP\extensions\`，并打开 CEP 侧载开关 `PlayerDebugMode`）。
2. 完全退出并重启 Photoshop，菜单 **窗口 → 扩展功能 → PS MingAI**。
3. 面板里选平台 → 填 Key（按平台分别存本机 localStorage）→「测试连接」→ 打开文档点「AI 智能分层」。

> 若 PS 进程直连外网被安全软件拦截（报 `connect EACCES`），面板会自动切换「系统通道」，由 `api.ps1` 起系统子进程转发请求，日志里会有一行 `直连被拦 ...，改走系统通道`。无需手工操作。

Key 申请：百灵 `https://chat.ant-ling.com/platform/api`；DTMaaS `https://maas.antdigital.com`。

## 目录

```
com.mingai.ps.bridge/
  CSXS/manifest.xml   CEP 扩展清单（id com.mingai.ps.bridge，v0.4.2）
  index.html / styles.css
  net-kit.js          纯逻辑：平台预设、层序规划、multipart 拼装、响应解析、错误文案（Node 可 require）
  panel.js            面板：设置、导出/上传/落盘/回填流程、临时文件清理
  host.jsx            PS 侧：getInfo / exportDocPNG / placeGroup / placeSingle
  api.ps1             备用系统通道：Photoshop 直连被拦（connect EACCES）时由系统子进程发请求，Key 走环境变量 MINGAI_KEY
tools/
  probe-api.js        命令行探测 Key 与模型在架情况（不需要 PS）
  qa/net-kit.test.js  单测（25 项）
  package.py          打包：生成 dist/PS-MingAI-v*.zip（扩展目录 + 安装.bat + README + LICENSE）
安装.bat
```

## 费用（**不是免费**，百灵 2026-12-30 账单实测）

> ⚠️ **蚂蚁百灵（api.ant-ling.com）按量计费，不是免费额度。** 下面的表格是真实账单数据（12 笔，2026-12-30）。首次注册/活动可能赠送余额（本次实测即走赠送余额），但**用完即止，之后按量扣费**。
> ✅ **想要免费额度可以试 DTMaaS（蚂蚁数科，`maas.antdigital.com`）**：新客有 ¥0 档免费 Credit（约 1,000 Credit，折算约 48 张高清图，以控制台为准），面板里把平台切到「DTMaaS」即可，同一套面板，模型用 `ming-image-0.1-design-layer`（分层）/ `ming-image-0.1-design`（生图，不支持改图）。DTMaaS 没有 `0.2-Design`，改图/文生图走百灵。

按**输出的图片张数**计费，与分辨率档位无关（不按 token）：

| 项目 | 单价 | 当天用量 | 金额 |
|---|---|---|---|
| `Ming-Image-0.1-Design-Layer` | ¥0.03 / 层 | 7 次共 21 层（4+4+2+3+3+3+3） | ¥0.63 |
| `Ming-Image-0.2-Design`（改图/文生图） | ¥0.03 / 张 | 5 次共 5 张 | ¥0.15 |
| **合计** | | 12 次 | **¥0.81** |

- 经验价：分 3 层一次 ¥0.09、2 层 ¥0.06、4 层 ¥0.12；改图/文生图一次 ¥0.03。
- 当天 12 笔全部走**赠送余额**，现金余额 ¥0.00；赠送额度按周/活动发放，用完就得充值，不是永久免费。

## 验收

```bash
node --check com.mingai.ps.bridge/net-kit.js
node --check com.mingai.ps.bridge/panel.js
tail -n +2 com.mingai.ps.bridge/host.jsx > /tmp/host_check.js && node --check /tmp/host_check.js
node tools/qa/net-kit.test.js
node tools/probe-api.js antling sk-xxx      # 或 dtmaas
```

## 状态与待办

- **已验证（2026-12-30，百灵 sk-studio-… key，PS 2022 23.5）**：
  - `GET /v1/models`、Design-Layer 分层（512 实测 4 层、941×1672 实测 3 层）、0.2-Design 改图、0.2-Design 文生图全部跑通；
  - 面板导出 → multipart 上传 → 落盘 → PS 建组回填实机通过（分层组 `Ming分层_*` 三层位次正确；改图/文生图回填为新图层，见 720×1280 / 1824×2432 输出）；
  - PS 进程直连外网被安全软件拦（connect EACCES），自动降级 `api.ps1` 系统通道实测可用；
  - 分层输出尺寸吸附到 512²/1024²/2048² 档，面板按文档选档、置入前缩放回文档像素。
  - v0.3.0 官方结构化分层 + 看图重写：PS 实机点通（日志 `spec ok`，层数/位次正确）；**大王实测勾选「看图重写」明显更优，尤其阴影**——重写会把阴影/投影归入对应主体层或背景层并补全各层描述，不勾时模板只给粗略意图，阴影容易留错层或丢。默认保持勾选。
- **已知限制**：
  - 输出尺寸由模型按档位决定、不保证等于请求（分层：941×1672 → 768×1364 档换算；改图：512×512 → 1024×1024、941×1672 → 720×1280；文生图 1024x1024 实测返回 1824×2432），改图/文生图按模型输出像素直接回填，不缩放；
  - 只导整幅可见合成，未做按选区/单图层导出；改图只传 1 张参考图；
  - 0.2-Design-Layer（角色拆件、bbox 抠层）仅在开源权重里，API 调不到（404），面板只支持 0.1-Layer；`0.2-Design` 也只在百灵，DTMaaS 仅 0.1-Design；
  - DTMaaS 的 `ling-3.3-flash` 视觉重写未用真实 key 验证（失败会自动回退模板）。
- **v0.4.2 实机反馈**：v0.4.1 羽化后接缝没了，但露出两个新问题——① 选区改图「背景错位」（模型把裁切里的背景/文字重画一遍，位置对不上，非插件偏移：相位相关测得整图位移 0,0，是内容被重写）；② 整幅改图返回图只有 1280 长边，直接置入成居中一小块。v0.4.2 分别用「差异合成只保留改动像素」和「placeFull 缩放到文档尺寸对齐 (0,0)」解决。若差异合成把不该留的改动漏掉/留下杂点，取消「只保留改动区域」勾选对比。
- **v0.4.1 实机反馈**：v0.4.0 选区回贴 2px 羽化边缘有明显硬接缝（背景处一块矩形补丁边），v0.4.1 加大羽化缓解；若仍可见接缝，可把面板「蒙版羽化」调到 24–40 再试。
- **v0.4.0 待实机验证**：选区局部改图（`getSelInfo` / `exportCropPNG` / `placeLocal` 蒙版回贴）与改图结构化提示词。逻辑层单测已覆盖裁切/归一化/校验；PS 实机需实测：选区贴边、极小选区、带羽化选区、多图层文档。
- **下一步**：改图/生图输出尺寸对齐文档（整幅模式）、文生图结构化提示词、多参考图、分层结果记忆（同图重跑复用）。

## 更新记录

- **v0.4.2**（2026-12-30）— ① 局部改图新增「只保留改动区域」差异合成（`changeMask / blendChanged`，阈值 24、膨胀 3、模糊 4），背景沿用原图像素解决重画错位；② 整幅改图新增 `placeFull`：缩放到当前文档尺寸并对齐 (0,0)，解决返回图 1280 长边导致的小图层；③ 面板新勾选框「局部改图只保留改动区域」（默认开），单测 25 项。实测：780×1280 输出对应 468×768 裁切，差异合成后与原图平均差从 8.2 降到 5.5 且新增/改动区域保留。
- **v0.4.1**（2026-12-30）— 蒙版羽化加强：2px 会在选区边缘留一圈硬接缝，改为**自动羽化**（选区短边 × 12%，夹在 8–48px，且不超过短边 1/3）；面板新增「蒙版羽化」输入可手填像素数覆盖（`auto` / 数字 / `0` 关羽化）；`host.jsx` 羽化上限放到 120px 并按选区短边一半夹紧。新增 `localFeather`，单测 24 项。
- **v0.4.0**（2026-12-30）— 改图支持选区局部改图（选区外扩裁切 → 改 → 选区羽化蒙版回贴，选区外像素不变）；改图新增「看图重写编辑指令」（`Ling-3.3-flash` 把一句话改写成「改什么 + 保持什么」的英文编辑指令，实测有效；官方 Figma caption 写法实测不改图，已弃用）、失败回退硬约束模板；新增 `aspectLabel / selCrop / regionNorm / editRewriteBody / normalizeEditRewrite / wrapEditPrompt`，单测 23 项；实测重写 1.2s + 改图 14.7s 改色成功。
- **v0.3.0**（2026-12-30）— 分层提示词升级为官方逐层清单模板；新增「看图重写」（`Ling-3.3-flash` 读图生成每层描述，失败自动回退模板）；面板新增「分几层」（2–6）与「分层意图」；实测勾选重写效果显著更好（尤其阴影）。
- **v0.2.0** — 百灵接口重写、Design-Layer 分层回填、0.2-Design 改图/文生图、`api.ps1` 系统通道、输出尺寸档位对齐；首次 Release。
- **v0.1.0** — MVP（承自 ps-sensenova-bridge 骨架）。
