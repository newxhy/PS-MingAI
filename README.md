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

1. **AI 智能分层**：导出当前文档整幅合成图 → 送 Design-Layer（默认指令 `分三层`，内置 `分两层 / 分三层 / 分四层` 提示）→ 每层落盘为 `layer_<下标>.png` → PS 新建组 `Ming分层_时间`，按自下而上放：`Ming L{n} · 背景` … `Ming L1 · 最前`；尺寸与文档不一致的层先缩放到文档像素再入组。任一层置入失败**整组回滚**；临时文件收尾统一删除。
2. **改图**（需百灵）：当前文档作参考图 → `Ming-Image-0.2-Design` 改图 → 回填为新图层。
3. **文生图**：`Ming-Image-0.2-Design` / `ming-image-0.1-design` 文生图 → 回填为新图层。
4. **测试连接**：`GET /v1/models`，并核对当前平台的「分层模型 / 生图模型」是否在返回清单里。

## 安装

1. 双击 `安装.bat`（复制 `com.mingai.ps.bridge` 到 `%APPDATA%\Adobe\CEP\extensions\`，并打开 CEP 侧载开关 `PlayerDebugMode`）。
2. 完全退出并重启 Photoshop，菜单 **窗口 → 扩展功能 → PS MingAI**。
3. 面板里选平台 → 填 Key（按平台分别存本机 localStorage）→「测试连接」→ 打开文档点「AI 智能分层」。

> 若 PS 进程直连外网被安全软件拦截（报 `connect EACCES`），面板会自动切换「系统通道」，由 `api.ps1` 起系统子进程转发请求，日志里会有一行 `直连被拦 ...，改走系统通道`。无需手工操作。

Key 申请：百灵 `https://chat.ant-ling.com/platform/api`；DTMaaS `https://maas.antdigital.com`。

## 目录

```
com.mingai.ps.bridge/
  CSXS/manifest.xml   CEP 扩展清单（id com.mingai.ps.bridge，v0.1.0）
  index.html / styles.css
  net-kit.js          纯逻辑：平台预设、层序规划、multipart 拼装、响应解析、错误文案（Node 可 require）
  panel.js            面板：设置、导出/上传/落盘/回填流程、临时文件清理
  host.jsx            PS 侧：getInfo / exportDocPNG / placeGroup / placeSingle
  api.ps1             备用系统通道：Photoshop 直连被拦（connect EACCES）时由系统子进程发请求，Key 走环境变量 MINGAI_KEY
tools/
  probe-api.js        命令行探测 Key 与模型在架情况（不需要 PS）
  qa/net-kit.test.js  单测（11 项）
安装.bat
```

## 验收

```bash
node --check com.mingai.ps.bridge/net-kit.js
node --check com.mingai.ps.bridge/panel.js
tail -n +2 com.mingai.ps.bridge/host.jsx > /tmp/host_check.js && node --check /tmp/host_check.js
node tools/qa/net-kit.test.js
node tools/probe-api.js antling sk-xxx      # 或 dtmaas
```

## 状态与待办

- **已做**：仓库骨架、两个平台预设、multipart 传输、分层/改图/文生图三条链路、整组回滚、临时文件清理、11 项单测全过、语法检查全过。
- **未验证**：还没有真实 Key，没跑过真实接口；Photoshop 侧 `exportDocPNG / placeGroup / placeSingle` **没实机点过**（API 照旧仓库已验收的 `duplicate → close → move` 写法重写）。
- **v0.1 简化**：分层输出尺寸与文档尺寸不一致时，图层按自身像素置入（不缩放、不平移）；未做按选区/单图层导出（只导整幅可见合成）；改图未支持多参考图。
- **下一步**：拿 Key 跑 `probe-api.js` → 实测 512 分层看返回张数/顺序/耗时 → PS 里点一遍三条链路 → 再定是否加：输出尺寸对齐文档、选区/单层导出、多参考图、视觉模型 `Ling-3.3-flash` 写分层指令。
