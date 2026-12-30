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

  var VERSION = '0.2.0';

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

  var LAYER_PROMPTS = ['分三层', '分两层', '分四层'];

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
    LAYER_PROMPTS: LAYER_PROMPTS,
    provider: provider,
    normalizeHost: normalizeHost,
    layerNames: layerNames,
    layerPlan: layerPlan,
    layerRequestSize: layerRequestSize,
    buildMultipart: buildMultipart,
    editsFields: editsFields,
    generationsBody: generationsBody,
    parseImages: parseImages,
    apiError: apiError,
    hasModel: hasModel
  };
});
