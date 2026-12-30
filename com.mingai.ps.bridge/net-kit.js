/* ============================================================
   PS-MingAI · 纯逻辑层
   无 DOM / 无网络依赖：面板里挂到 window.MingNet，Node 单测直接 require
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MingNet = api;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this), function () {
  'use strict';

  var VERSION = '0.4.2';

  /* 两套蚂蚁平台：同为 OpenAI Images 兼容协议，但网关、模型 ID 大小写、在架模型不同。
     - 百灵：api.ant-ling.com，Ming-Image-0.1-Design-Layer（分层）+ Ming-Image-0.2-Design（生图/改图）
     - 数科 DTMaaS：maas-api.antdigital.com，目录（2026-12-30 公开目录 129 个模型）只有
       ming-image-0.1-design-layer 与 ming-image-0.1-design，没有 0.2-Design */
  var PROVIDERS = {
    antling: {
      id: 'antling',
      label: '蚂蚁百灵 Ant Ling',
      host: 'api.ant-ling.com',
      keyUrl: 'https://chat.ant-ling.com/platform/api',
      layerModel: 'Ming-Image-0.1-Design-Layer',
      imageModel: 'Ming-Image-0.2-Design',
      chatModel: 'Ling-3.3-flash',
      canEdit: true,
      canLayer: true,
      note: '有分层 0.1-Layer 与 0.2-Design（生图/改图）；Ming-Image-0.1-Design 与 Ling-3.0-flash 于 2026-12-31 下线'
    },
    dtmaas: {
      id: 'dtmaas',
      label: '蚂蚁数科 DTMaaS',
      host: 'maas-api.antdigital.com',
      keyUrl: 'https://maas.antdigital.com',
      layerModel: 'ming-image-0.1-design-layer',
      imageModel: 'ming-image-0.1-design',
      chatModel: 'ling-3.3-flash',
      canEdit: false,
      canLayer: true,
      note: '目录里只有 ming-image-0.1-design(-layer)，没有 0.2-Design；新客免费 1000 Credit'
    }
  };

  /* 官方分层 prompt（Ming-Image GitHub / HF 文档）：
     分层由逐层清单驱动，不是自由描述；Layer 1 最前、最后一层是背景，文字原样引用并单独成层，
     文字衬底（卡片/徽标/横幅）紧贴其后单独成层，主体单独一层，背景吸收桌面/阴影/渐变等衬底。 */
  var LAYER_COUNTS = [2, 3, 4, 5, 6];
  var DEFAULT_LAYERS = 4;
  var DEFAULT_ROUGH = '文字标题与卖点（原样保留原文）/ 文字背后的色块·徽标·卡片 / 主体产品 / 背景';

  var GUIDED_SYSTEM = [
    'You are a graphic-design layer-decomposition expert. You are given ONE flattened design image and a ROUGH layer plan from the user. Rewrite the rough plan into a precise layer decomposition that matches the image.',
    '',
    'Guidelines:',
    '- Follow the user\'s plan EXACTLY: use the same number of layers and the same per-layer role/meaning, in the same order. Layer 1 is the FRONT-most (topmost); the last layer is the background/environment. Stacking the layers back-to-front must reproduce the image.',
    '- For each layer, write a concrete one-or-two-sentence description grounded in the image: real colors, positions and shapes.',
    '- TEXT goes in the front layer(s); quote any real text VERBATIM in double quotes and keep its original language (do not translate).',
    '- A text-supporting CARD / PANEL / BADGE / BANNER is its OWN layer directly behind the text — do not merge it into the text layer or into the background.',
    '- The MAIN SUBJECT (hero product/photo/illustration) is its own layer.',
    '- The BACKGROUND/ENVIRONMENT is the LAST layer and ABSORBS supporting props and surfaces under the subject (tables, boards, plates, floors, shadows, gradients, patterns) — these are NOT separate layers.',
    '- Write the description DIRECTLY about the content; do NOT mention "image" or narrate your reasoning.',
    '- Output EXACTLY in this format and NOTHING else (N = the number of layers in the user\'s plan):',
    '',
    'Decompose this image into N layers with the following specifications:',
    '',
    'Number of layers: N',
    'Layer 1: <front-most layer>',
    'Layer 2: <...>',
    'Layer N: <background/environment layer>'
  ].join('\n');

  function provider(id) {
    return (id && PROVIDERS[id]) ? PROVIDERS[id] : PROVIDERS.antling;
  }

  /* 允许用户粘完整 URL（https://host/v1），统一成纯主机名 */
  function normalizeHost(base) {
    var s = String(base === undefined || base === null ? '' : base).replace(/^\s+|\s+$/g, '');
    s = s.replace(/^https?:\/\//i, '');
    s = s.replace(/\/.*$/, '');
    return s.toLowerCase();
  }

  /* Design-Layer 返回 data[]：index 0 是最前层，最后一张是背景，全部整幅同尺寸 PNG。
     PS 图层名：L1 最前 … Ln 背景 */
  function layerNames(n) {
    var out = [], i, name;
    for (i = 0; i < n; i++) {
      if (i === 0) name = 'Ming L1 · 最前';
      else if (i === n - 1) name = 'Ming L' + (i + 1) + ' · 背景';
      else name = 'Ming L' + (i + 1);
      out.push(name);
    }
    return out;
  }

  /* 转成置入顺序（自下而上：背景先放，最前后放），file 对应 data[] 原下标 */
  function layerPlan(n) {
    var names = layerNames(n), plan = [], i;
    for (i = n - 1; i >= 0; i--) {
      plan.push({ apiIndex: i, name: names[i], file: 'layer_' + i + '.png' });
    }
    return plan;
  }

  /* ---------- 分层提示词：官方结构化格式 + 粗略意图兜底 + 看图重写 ---------- */
  function isStructured(p) {
    var s = String(p || '');
    return /Number of layers\s*[:：]/i.test(s) || /^\s*Layer\s*1\s*[:：]/im.test(s);
  }

  /* 解析层数：优先 Number of layers / Decompose ... into N layers，其次中文「N 层」 */
  function parseLayerCount(prompt, fallback) {
    var s = String(prompt || ''), m;
    var cn = { '两': 2, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8 };
    m = s.match(/Number\s+of\s+layers\s*[:：]\s*(\d+)/i) || s.match(/Decompose\s+this\s+image\s+into\s+(\d+)\s+layers/i);
    if (m) return parseInt(m[1], 10);
    m = s.match(/(\d+)\s*层/) || s.match(/分\s*([两二三四五六七八])\s*层/);
    if (m) return cn[m[1]] || parseInt(m[1], 10) || 0;
    return fallback === undefined ? 0 : fallback;
  }

  /* 把用户随手写的「文字、主体、背景」按 n 层展开成官方骨架：
     顺序保持 前→后，最后一个固定当背景；条目多于 n 时保留前 n-1 项并把原最后一项当背景；
     条目不足 n 时在背景前补占位层。已经是官方结构的文本原样返回。 */
  function wrapRoughPrompt(rough, n) {
    var s = String(rough || '').trim();
    if (isStructured(s)) return s;
    n = parseInt(n, 10);
    if (!(n >= 2)) n = DEFAULT_LAYERS;
    var parts = s.split(/[\n、,，;；|]+|\s*\/\s*/), items = [], i, it, lines;
    for (i = 0; i < parts.length; i++) {
      it = parts[i].replace(/^\s*\d+\s*[\.、\):：]?\s*/, '').trim();
      if (it) items.push(it);
    }
    if (!items.length) items = ['The front-most layer', 'The background/environment'];
    var body;
    if (items.length === n) body = items.slice();
    else if (items.length > n) body = items.slice(0, n - 1).concat([items[items.length - 1]]);
    else {
      body = items.slice(0, items.length - 1);
      while (body.length < n - 1) body.push('The remaining decorative elements');
      body.push(items[items.length - 1]);
    }
    lines = ['Decompose this image into ' + n + ' layers with the following specifications:', '', 'Number of layers: ' + n];
    for (i = 0; i < n; i++) lines.push('Layer ' + (i + 1) + ': ' + body[i]);
    return lines.join('\n');
  }

  /* 官方 GUIDED_PROMPT 流程：图片 + 粗略层计划 → 逐层具象规格（/v1/chat/completions，Ling-3.3-flash） */
  function guidedRewriteBody(model, rough, n, imageDataUrl) {
    var userText = 'User\'s rough layer plan:\n' + String(rough || '').trim() + '\n\nNumber of layers: ' + n;
    var content = [{ type: 'text', text: userText }];
    if (imageDataUrl) content.push({ type: 'image_url', image_url: { url: imageDataUrl } });
    return {
      model: model,
      messages: [
        { role: 'system', content: GUIDED_SYSTEM },
        { role: 'user', content: content }
      ],
      temperature: 0.2,
      max_tokens: 1500,
      // 实测 Ling-3.3/3.2-flash 思考模式会吃光 token 导致 content 为空；关掉思考 1.6s 直接出清单
      enable_thinking: false,
      stream: false
    };
  }

  /* 取 chat/completions 的文本回复（content 可能是字符串或 [{type:'text',text}]） */
  function chatText(res) {
    var m = res && res.choices && res.choices[0] && res.choices[0].message;
    if (!m) throw new Error('chat 响应里没有 choices[0].message');
    var c = m.content;
    if (Array.isArray(c)) {
      var out = [], i;
      for (i = 0; i < c.length; i++) {
        if (typeof c[i] === 'string') out.push(c[i]);
        else if (c[i] && c[i].type === 'text' && c[i].text) out.push(c[i].text);
      }
      return out.join('\n');
    }
    return String(c || '');
  }

  /* 清洗重写结果：去 ``` 代码围栏 / 前后说明；缺官方头时按 N 补头 */
  function normalizeSpec(text, n) {
    var s = String(text || '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
    var iHead = s.search(/Decompose\s+this\s+image\s+into/i);
    var iNum = s.search(/Number\s+of\s+layers\s*[:：]/i);
    if (iHead >= 0) s = s.slice(iHead);
    else if (iNum >= 0) {
      s = s.slice(iNum);
      n = parseInt(n, 10) || parseLayerCount(s, DEFAULT_LAYERS);
      s = 'Decompose this image into ' + n + ' layers with the following specifications:\n\n' + s;
    } else {
      s = s.trim();
    }
    // 去掉末尾多余的空行/说明性尾巴（保留 Layer 行）
    return s.replace(/\s+$/, '');
  }

  /* ---------- 改图：看图重写「编辑指令」+ 选区局部裁切（v0.4.0） ----------
     事实（2026-12-30 核对官方仓库 / ComfyUI 官方编辑工作流 / 百灵 API 文档 + 实测）：
     - /v1/images/edits 没有 mask 参数；0.2-Design 是「参考图 + 文字」驱动的整图重绘，
       「框外的细节也可能改变」。想让选区外像素不变，只能由插件端裁切 + 蒙版回贴。
     - 实测对比（800×500 样例，改圆颜色）：把整幅画面写成官方 Figma 风格 caption JSON
       （canvas_settings + layers + 坐标 + color_specs，指定蓝圆 #2F6FD0）送 edits，
       模型按参考图原样重绘、颜色没改（圆仍橙色 207,126,99）；换成中文「只改圆颜色 +
       保持其余不变」的指令式提示词，圆变成鲜艳蓝 (10,106,244)，矩形/背景几乎不动
       （115,135,157 vs 120,140,160）。结论：edits 吃「指令」不吃「成图描述 caption」。
     - 所以这里用看图模型（Ling-3.3-flash）把用户一句话重写成「改什么 + 保持什么」的
       精确英文编辑指令（带选区 bbox 约束）；失败回退 wrapEditPrompt 硬约束模板。 */
  var CROP_PAD = 0.35;
  /* v0.4.1：2px 羽化在选区边缘会留一圈硬接缝（改图内容与底图错位就是矩形补丁边），
     改成按选区短边比例自动取：短边 × 12%，夹在 8–48px，且不超过短边 1/3；
     面板可手填像素数覆盖，填 0 则不羽化。 */
  var FEATHER_RATIO = 0.12;
  var FEATHER_MIN = 8;
  var FEATHER_MAX = 48;
  var FEATHER_CAP_MAX = 120;
  var LOCAL_FEATHER = 'auto';

  function localFeather(selW, selH, want) {
    var minSide = Math.min(Math.abs(Number(selW)) || 0, Math.abs(Number(selH)) || 0);
    if (!(minSide > 0)) return FEATHER_MIN;
    var cap = Math.max(1, Math.floor(minSide / 3));
    if (cap > FEATHER_CAP_MAX) cap = FEATHER_CAP_MAX;
    var r = String(want === undefined || want === null ? '' : want).trim().toLowerCase();
    if (r && r !== 'auto') {
      var n = Math.round(Number(r));
      if (isFinite(n) && n >= 0) return Math.min(n, cap);
    }
    var f = Math.round(minSide * FEATHER_RATIO);
    if (f < FEATHER_MIN) f = FEATHER_MIN;
    if (f > FEATHER_MAX) f = FEATHER_MAX;
    if (f > cap) f = cap;
    return f;
  }

  var EDIT_SYSTEM = [
    'You are a senior photo retoucher writing prompts for the Ming-Image-0.2-Design image-editing model. You are given ONE reference image and a rough edit request. Rewrite the request into ONE precise English edit instruction that tells the model exactly how to edit THIS reference image.',
    '',
    'Rules:',
    '- Lead with the exact change: what to add, replace or remove; where it is (anchor it to visible objects/positions, or to the editable region bbox if one is given); and its concrete appearance (shape, material, color, style, any text quoted verbatim in its original language).',
    '- Then add explicit preservation constraints: keep everything else identical to the reference — same subject identity and facial features, same hairstyle, expression, pose, clothing, same objects and existing text, same background, same lighting, colors, composition and camera framing.',
    '- Do NOT redesign unrelated parts and do NOT add objects, props, text or people that were not requested.',
    '- Match new elements to the reference\'s perspective, lighting, shadows and rendering style.',
    '- If an editable region bbox is given, state that the edit applies only inside that bbox and everything outside it must stay unchanged; make the new content fit naturally inside that area without spilling out.',
    '- Output ONE compact paragraph of plain English text, no markdown, no headings, no explanations or preamble.'
  ].join('\n');

  function aspectLabel(w, h) {
    w = Math.round(Number(w)); h = Math.round(Number(h));
    if (!(w > 0) || !(h > 0)) return '';
    var a = w, b = h, t;
    while (b) { t = a % b; a = b; b = t; }
    var rw = w / a, rh = h / a;
    if (rw <= 32 && rh <= 32) return rw + ':' + rh;
    return String(Math.round((w / h) * 1000) / 1000) + ':1';
  }

  function editRewriteBody(model, instruction, imageDataUrl, aspect, region) {
    var lines = [];
    lines.push('User\'s rough edit request:');
    lines.push(String(instruction || '').trim());
    lines.push('');
    if (aspect) lines.push('Reference image aspect ratio: ' + aspect + '.');
    if (region) {
      lines.push('Editable region bbox in the reference image: [' + region.x1 + ', ' + region.y1 + ', ' + region.x2 + ', ' + region.y2 +
        '] (normalized 0-1000, xyxy, origin top-left). The edit is only allowed inside this bbox; everything outside it must stay unchanged.');
    }
    lines.push('Write the rewritten edit instruction (plain English, one paragraph).');
    var content = [{ type: 'text', text: lines.join('\n') }];
    if (imageDataUrl) content.push({ type: 'image_url', image_url: { url: imageDataUrl } });
    return {
      model: model,
      messages: [
        { role: 'system', content: EDIT_SYSTEM },
        { role: 'user', content: content }
      ],
      temperature: 0.2,
      max_tokens: 1200,
      enable_thinking: false,
      stream: false
    };
  }

  /* 清洗重写后的编辑指令：去代码围栏 / 成对引号 / 前缀；太短视为失败 */
  function normalizeEditRewrite(text) {
    var s = String(text || '').replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
    s = s.replace(/^(?:here\s+(?:is|are)\s+(?:the\s+|your\s+)?|(?:the\s+)?rewritten\s+|(?:the\s+)?(?:edit\s+)?(?:instruction|prompt)\s*[:：]\s*)+/i, '').trim();
    if ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') || (s.charAt(0) === '\'' && s.charAt(s.length - 1) === '\'')) {
      s = s.slice(1, -1).trim();
    }
    if (s.length < 20) throw new Error('重写结果太短');
    return s;
  }

  /* 兜底模板：重写失败 / 关掉重写时用，硬约束只改要求的部分 */
  function wrapEditPrompt(instruction, region) {
    var s = String(instruction || '').trim();
    var lines = [
      'Edit the reference image: ' + s,
      '',
      'Hard constraints:',
      '- Apply ONLY the requested change. Keep every other part of the reference image exactly as it is: same subject identity and facial features, same hairstyle, same expression, same pose, same clothing, same objects, same background, same lighting, same colors, same composition and camera framing.',
      '- Do not add, remove, move or restyle anything that the request does not mention. Do not invent extra text.',
      '- Render the final image in the same style and resolution as the reference.'
    ];
    if (region) {
      lines.push('- Apply the change ONLY inside the region bbox [' + region.x1 + ', ' + region.y1 + ', ' + region.x2 + ', ' + region.y2 +
        '] (normalized 0-1000, xyxy, origin top-left of the reference image); the rest of the image must stay identical to the reference.');
    }
    return lines.join('\n');
  }

  /* 选区 → 裁切范围：选区四周外扩 padRatio（默认 0.35）留上下文，裁到文档边界内 */
  function selCrop(docW, docH, sel, padRatio) {
    docW = Math.round(Number(docW)); docH = Math.round(Number(docH));
    if (!(docW > 0) || !(docH > 0) || !sel) return null;
    var x = Number(sel.x), y = Number(sel.y), w = Number(sel.w), h = Number(sel.h);
    if (!(w > 0) || !(h > 0)) return null;
    if (padRatio === undefined || padRatio === null || !(padRatio >= 0)) padRatio = CROP_PAD;
    var px = w * padRatio, py = h * padRatio;
    var x1 = Math.max(0, Math.floor(x - px)), y1 = Math.max(0, Math.floor(y - py));
    var x2 = Math.min(docW, Math.ceil(x + w + px)), y2 = Math.min(docH, Math.ceil(y + h + py));
    var cw = x2 - x1, ch = y2 - y1;
    if (cw < 16 || ch < 16) return null;
    var sx1 = Math.max(x1, x), sy1 = Math.max(y1, y), sx2 = Math.min(x2, x + w), sy2 = Math.min(y2, y + h);
    if (sx2 - sx1 < 1 || sy2 - sy1 < 1) return null;
    var crop = { x: x1, y: y1, w: cw, h: ch };
    var selC = { x: sx1, y: sy1, w: sx2 - sx1, h: sy2 - sy1 };
    return { x: x1, y: y1, w: cw, h: ch, sel: selC, region: regionNorm(selC, crop) };
  }

  /* 选区在裁切图里的归一化坐标（0-1000，xyxy），给编辑提示词圈范围 */
  function regionNorm(sel, crop) {
    function cl(v) { v = Math.round(v); return v < 0 ? 0 : (v > 1000 ? 1000 : v); }
    var x1 = cl((sel.x - crop.x) / crop.w * 1000), y1 = cl((sel.y - crop.y) / crop.h * 1000);
    var x2 = cl((sel.x + sel.w - crop.x) / crop.w * 1000), y2 = cl((sel.y + sel.h - crop.y) / crop.h * 1000);
    return { x1: x1, y1: y1, x2: x2, y2: y2 };
  }

  /* ---------- 局部改图回贴：只保留模型真正改动到的像素（v0.4.2） ----------
     0.2-Design 是生成式重绘：送进去的整块裁切（选区里的背景、阴影、倒影、文字）
     都会被重画一遍。实测海报图（468×777 → 780×1280）输出与原裁切整体差
     mean 12 / p90 23，元素位置与纹理对不上，回贴就在蒙版里出现「背景错位」。
     对策：逐像素比原裁切与模型输出，只有单通道差 ≥ CHANGE_T 的像素才用模型结果
     （新增物、真实改动），其余保留原图像素；差异区先膨胀再盒式模糊当软过渡。 */
  var CHANGE_T = 24;
  var CHANGE_DILATE = 3;
  var CHANGE_BLUR = 4;

  function _maxDiffRGB(a, b, o) {
    var d1 = a[o] - b[o]; if (d1 < 0) d1 = -d1;
    var d2 = a[o + 1] - b[o + 1]; if (d2 < 0) d2 = -d2;
    var d3 = a[o + 2] - b[o + 2]; if (d3 < 0) d3 = -d3;
    return d1 > d2 ? (d1 > d3 ? d1 : d3) : (d2 > d3 ? d2 : d3);
  }

  function _dilate(src, w, h, r) {
    var tmp = new Uint8Array(w * h), dst = new Uint8Array(w * h), x, y, k, v, x1, x2, y1, y2;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        v = 0;
        x1 = x - r; if (x1 < 0) x1 = 0;
        x2 = x + r; if (x2 >= w) x2 = w - 1;
        for (k = x1; k <= x2; k++) { v = src[y * w + k]; if (v > tmp[y * w + x]) tmp[y * w + x] = v; }
      }
    }
    for (y = 0; y < h; y++) {
      y1 = y - r; if (y1 < 0) y1 = 0;
      y2 = y + r; if (y2 >= h) y2 = h - 1;
      for (x = 0; x < w; x++) {
        v = 0;
        for (k = y1; k <= y2; k++) { v = tmp[k * w + x]; if (v > dst[y * w + x]) dst[y * w + x] = v; }
      }
    }
    return dst;
  }

  function _boxBlur(src, w, h, r) {
    if (r < 1) return src;
    var tmp = new Uint8Array(w * h), dst = new Uint8Array(w * h), x, y, k, x1, x2, y1, y2, sum;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        x1 = x - r; if (x1 < 0) x1 = 0;
        x2 = x + r; if (x2 >= w) x2 = w - 1;
        sum = 0;
        for (k = x1; k <= x2; k++) sum += src[y * w + k];
        tmp[y * w + x] = Math.round(sum / (x2 - x1 + 1));
      }
    }
    for (y = 0; y < h; y++) {
      y1 = y - r; if (y1 < 0) y1 = 0;
      y2 = y + r; if (y2 >= h) y2 = h - 1;
      for (x = 0; x < w; x++) {
        sum = 0;
        for (k = y1; k <= y2; k++) sum += tmp[k * w + x];
        dst[y * w + x] = Math.round(sum / (y2 - y1 + 1));
      }
    }
    return dst;
  }

  /* 差异掩码：返回 {changed, mask:Uint8Array(w*h)}，mask 已膨胀+模糊（0-255 软边） */
  function changeMask(origRGBA, outRGBA, w, h, opts) {
    opts = opts || {};
    var th = opts.threshold === undefined || opts.threshold === null ? CHANGE_T : Number(opts.threshold);
    var dil = opts.dilate === undefined || opts.dilate === null ? CHANGE_DILATE : Math.max(0, Math.round(Number(opts.dilate) || 0));
    var blur = opts.blur === undefined || opts.blur === null ? CHANGE_BLUR : Math.max(0, Math.round(Number(opts.blur) || 0));
    var n = w * h, raw = new Uint8Array(n), changed = 0, i;
    for (i = 0; i < n; i++) {
      if (_maxDiffRGB(origRGBA, outRGBA, i * 4) >= th) { raw[i] = 255; changed++; }
    }
    var m = raw;
    if (dil > 0) m = _dilate(m, w, h, dil);
    if (blur > 0) m = _boxBlur(m, w, h, blur);
    return { mask: m, changed: changed };
  }

  /* 合成：差异区用模型输出、其余保留原图像素；返回 RGBA 与统计 */
  function blendChanged(origRGBA, outRGBA, w, h, opts) {
    var cm = changeMask(origRGBA, outRGBA, w, h, opts);
    var n = w * h, data = new Uint8ClampedArray(n * 4), i, o, k, cov = 0;
    for (i = 0; i < n; i++) {
      o = i * 4;
      k = cm.mask[i] / 255;
      if (k > 0) cov++;
      if (k <= 0) {
        data[o] = origRGBA[o]; data[o + 1] = origRGBA[o + 1]; data[o + 2] = origRGBA[o + 2];
      } else if (k >= 1) {
        data[o] = outRGBA[o]; data[o + 1] = outRGBA[o + 1]; data[o + 2] = outRGBA[o + 2];
      } else {
        data[o] = Math.round(origRGBA[o] * (1 - k) + outRGBA[o] * k);
        data[o + 1] = Math.round(origRGBA[o + 1] * (1 - k) + outRGBA[o + 1] * k);
        data[o + 2] = Math.round(origRGBA[o + 2] * (1 - k) + outRGBA[o + 2] * k);
      }
      data[o + 3] = origRGBA[o + 3] === undefined ? 255 : origRGBA[o + 3];
    }
    return { data: data, changed: cm.changed, coverage: cov / n };
  }

  /* ---------- multipart/form-data 手工拼装（edits 接口强制 multipart，字段名 image[]） ---------- */
  function buildMultipart(boundary, fields, files) {
    var parts = [], i, f, fl;
    for (i = 0; i < fields.length; i++) {
      f = fields[i];
      if (f[1] === undefined || f[1] === null) continue;
      parts.push(Buffer.from(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="' + f[0] + '"\r\n\r\n' +
        String(f[1]) + '\r\n', 'utf8'));
    }
    for (i = 0; i < files.length; i++) {
      fl = files[i];
      parts.push(Buffer.from(
        '--' + boundary + '\r\n' +
        'Content-Disposition: form-data; name="' + fl.field + '"; filename="' + (fl.filename || 'image.png') + '"\r\n' +
        'Content-Type: ' + (fl.contentType || 'application/octet-stream') + '\r\n\r\n', 'utf8'));
      parts.push(fl.data);
      parts.push(Buffer.from('\r\n', 'utf8'));
    }
    parts.push(Buffer.from('--' + boundary + '--\r\n', 'utf8'));
    return Buffer.concat(parts);
  }

  /* ---------- 分层请求尺寸 ----------
     实测（2026-12-30）：Design-Layer 不按字面输出 {w}x{h}，而是把输出面积吸附到
     512² / 1024² / 2048² 三档（保持输入宽高比）：
       输入 941×1672（1.57MP）→ 1536×2729（4.19MP 档）
       输入 512x909 请求（0.47MP）→ 768×1364（1.05MP 档）
       输入 512×512 → 512×512
     所以别把原图尺寸直接丢给它（会顶到 2048² 档，4 倍输出 token，还容易生出平铺/重复）。
     这里按文档面积选最接近的一档，换算成同比例的 {w}x{h} 发给接口；
     返回后再由 host.jsx 缩放回文档像素尺寸，保证与画布严丝合缝。 */
  var SIZE_BUCKETS = [512 * 512, 1024 * 1024, 2048 * 2048];

  function layerRequestSize(w, h) {
    w = Number(w); h = Number(h);
    if (!(w > 0) || !(h > 0)) return 'auto';
    var area = w * h, best = SIZE_BUCKETS[0], bestD = Infinity, i, d;
    for (i = 0; i < SIZE_BUCKETS.length; i++) {
      d = Math.abs(Math.log(SIZE_BUCKETS[i] / area));
      if (d < bestD) { bestD = d; best = SIZE_BUCKETS[i]; }
    }
    var s = Math.sqrt(best / area);
    var rw = Math.max(64, Math.round(w * s)), rh = Math.max(64, Math.round(h * s));
    if (Math.min(rw, rh) < 512) {
      var up = 512 / Math.min(rw, rh);
      rw = Math.round(rw * up); rh = Math.round(rh * up);
    }
    return rw + 'x' + rh;
  }

  /* /v1/images/edits 的文本字段（image[] 走文件字段单独拼） */
  function editsFields(model, prompt, size) {
    var out = [
      ['model', model],
      ['prompt', prompt],
      ['response_format', 'b64_json'],
      ['output_format', 'png'],
      ['watermark', 'false']
    ];
    if (size && size !== 'auto') out.push(['size', size]);
    return out;
  }

  /* /v1/images/generations 的 JSON 体（不支持 n / quality / stream 等，一律不传） */
  function generationsBody(model, prompt, size) {
    var body = { model: model, prompt: prompt, response_format: 'b64_json', output_format: 'png', watermark: false };
    if (size && size !== 'auto') body.size = size;
    return body;
  }

  /* 解析图片响应：data[] 每项 b64_json（也可能给 data URL 前缀）；缺图或缺字段直接报错 */
  function parseImages(res) {
    var d = res && res.data, out = [], i, item, b64;
    if (!d || !d.length) throw new Error('响应里没有 data[] 图片');
    for (i = 0; i < d.length; i++) {
      item = d[i];
      b64 = item && (item.b64_json || item.b64 || '');
      if (!b64) throw new Error('第 ' + (i + 1) + ' 张缺少 b64_json');
      if (/^data:/i.test(b64)) b64 = b64.replace(/^data:[^,]*,/, '');
      out.push({ index: i, buf: Buffer.from(b64, 'base64'), revised: item.revised_prompt || '' });
    }
    return out;
  }

  /* 把 HTTP 错误体翻译成能看懂的提示 */
  function apiError(status, body) {
    var msg = '', j;
    try {
      j = JSON.parse(body);
      msg = (j.error && (j.error.message || j.error.code)) || j.message || '';
    } catch (e) { msg = String(body || '').slice(0, 160); }
    if (status === 401 || status === 403) return 'Key 无效或没有权限（HTTP ' + status + '）' + (msg ? '：' + msg : '');
    if (status === 429) return '限流或额度不够（HTTP 429）' + (msg ? '：' + msg : '');
    if (status === 415) return '请求格式不对（HTTP 415，edits 必须 multipart/form-data）';
    return 'HTTP ' + status + (msg ? '：' + msg : '');
  }

  /* 给测试连接用：在 /v1/models 返回里找模型（大小写不敏感） */
  function hasModel(modelsJson, modelId) {
    var list = modelsJson && modelsJson.data, i, want = String(modelId || '').toLowerCase();
    if (!list || !list.length) return false;
    for (i = 0; i < list.length; i++) {
      if (String(list[i].id || '').toLowerCase() === want) return true;
    }
    return false;
  }

  return {
    VERSION: VERSION,
    PROVIDERS: PROVIDERS,
    LAYER_COUNTS: LAYER_COUNTS,
    DEFAULT_LAYERS: DEFAULT_LAYERS,
    DEFAULT_ROUGH: DEFAULT_ROUGH,
    GUIDED_SYSTEM: GUIDED_SYSTEM,
    EDIT_SYSTEM: EDIT_SYSTEM,
    CROP_PAD: CROP_PAD,
    LOCAL_FEATHER: LOCAL_FEATHER,
    FEATHER_RATIO: FEATHER_RATIO,
    FEATHER_MIN: FEATHER_MIN,
    FEATHER_MAX: FEATHER_MAX,
    localFeather: localFeather,
    CHANGE_T: CHANGE_T,
    CHANGE_DILATE: CHANGE_DILATE,
    CHANGE_BLUR: CHANGE_BLUR,
    changeMask: changeMask,
    blendChanged: blendChanged,
    aspectLabel: aspectLabel,
    editRewriteBody: editRewriteBody,
    normalizeEditRewrite: normalizeEditRewrite,
    wrapEditPrompt: wrapEditPrompt,
    selCrop: selCrop,
    regionNorm: regionNorm,
    provider: provider,
    normalizeHost: normalizeHost,
    layerNames: layerNames,
    layerPlan: layerPlan,
    layerRequestSize: layerRequestSize,
    isStructured: isStructured,
    parseLayerCount: parseLayerCount,
    wrapRoughPrompt: wrapRoughPrompt,
    guidedRewriteBody: guidedRewriteBody,
    chatText: chatText,
    normalizeSpec: normalizeSpec,
    buildMultipart: buildMultipart,
    editsFields: editsFields,
    generationsBody: generationsBody,
    parseImages: parseImages,
    apiError: apiError,
    hasModel: hasModel
  };
});
