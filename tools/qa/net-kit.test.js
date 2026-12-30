/* PS-MingAI 纯逻辑单测：node tools/qa/net-kit.test.js */
'use strict';
const assert = require('assert');
const path = require('path');
const N = require(path.join(__dirname, '..', '..', 'com.mingai.ps.bridge', 'net-kit.js'));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + e.message); }
}

t('平台预设：百灵有 0.2-Design 且可改图', () => {
  const p = N.provider('antling');
  assert.strictEqual(p.host, 'api.ant-ling.com');
  assert.strictEqual(p.layerModel, 'Ming-Image-0.1-Design-Layer');
  assert.strictEqual(p.imageModel, 'Ming-Image-0.2-Design');
  assert.strictEqual(p.canEdit, true);
});

t('平台预设：DTMaaS 只有 0.1 系列、无改图', () => {
  const p = N.provider('dtmaas');
  assert.strictEqual(p.host, 'maas-api.antdigital.com');
  assert.strictEqual(p.layerModel, 'ming-image-0.1-design-layer');
  assert.strictEqual(p.imageModel, 'ming-image-0.1-design');
  assert.strictEqual(p.canEdit, false);
  assert.ok(!/0\.2/i.test(p.imageModel + p.layerModel), 'DTMaaS 不应出现 0.2 模型');
});

t('未知平台回退百灵', () => {
  assert.strictEqual(N.provider('nope').id, 'antling');
  assert.strictEqual(N.provider('').id, 'antling');
});

t('normalizeHost 去协议/路径/空白', () => {
  assert.strictEqual(N.normalizeHost(' https://API.Ant-Ling.com/v1/ '), 'api.ant-ling.com');
  assert.strictEqual(N.normalizeHost('maas-api.antdigital.com'), 'maas-api.antdigital.com');
  assert.strictEqual(N.normalizeHost(''), '');
});

t('分层层序：data[0] 最前、最后一张背景；置入自下而上', () => {
  const plan = N.layerPlan(3);
  assert.deepStrictEqual(plan.map(x => x.apiIndex), [2, 1, 0]);
  assert.deepStrictEqual(plan.map(x => x.name), ['Ming L3 · 背景', 'Ming L2', 'Ming L1 · 最前']);
  assert.deepStrictEqual(plan.map(x => x.file), ['layer_2.png', 'layer_1.png', 'layer_0.png']);
  assert.strictEqual(N.layerPlan(1)[0].name, 'Ming L1 · 最前');
  assert.strictEqual(N.layerPlan(2)[0].name, 'Ming L2 · 背景');
  assert.deepStrictEqual(N.layerNames(9).length, 9);
});

t('multipart：字段名 image[]、CRLF、二进制与结束边界', () => {
  const bin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a]);
  const body = N.buildMultipart('BND', [['model', 'M'], ['prompt', '分三层'], ['skip', undefined]], [
    { field: 'image[]', filename: 'source.png', contentType: 'image/png', data: bin }
  ]);
  const head = body.toString('utf8');
  assert.ok(head.startsWith('--BND\r\nContent-Disposition: form-data; name="model"\r\n\r\nM\r\n'));
  assert.ok(body.includes(Buffer.from('name="prompt"\r\n\r\n分三层\r\n', 'utf8')));
  assert.ok(head.indexOf('name="skip"') === -1, 'undefined 字段不应写入');
  assert.ok(head.indexOf('name="image[]"; filename="source.png"\r\nContent-Type: image/png\r\n\r\n') > 0);
  assert.ok(head.endsWith('\r\n--BND--\r\n'));
  assert.strictEqual(body.indexOf(bin) > 0, true, '原始二进制应原样进入 body');
});

t('editsFields：不含不支持的 n/quality/stream；auto 不传 size', () => {
  const f = N.editsFields('M', '分三层', 'auto');
  const names = f.map(x => x[0]);
  assert.ok(names.indexOf('size') === -1);
  assert.deepStrictEqual(f.map(x => x[0]), ['model', 'prompt', 'response_format', 'output_format', 'watermark']);
  assert.strictEqual(f.find(x => x[0] === 'watermark')[1], 'false');
  const f2 = N.editsFields('M', 'p', '1024x1024');
  assert.strictEqual(f2.find(x => x[0] === 'size')[1], '1024x1024');
  ['n', 'quality', 'stream', 'background', 'mask'].forEach(k => {
    assert.ok(names.indexOf(k) === -1, '不应带 ' + k);
  });
});

t('generationsBody：JSON 字段与省略规则', () => {
  const b = N.generationsBody('Ming-Image-0.2-Design', '生成一个苹果', 'auto');
  assert.deepStrictEqual(b, {
    model: 'Ming-Image-0.2-Design', prompt: '生成一个苹果',
    response_format: 'b64_json', output_format: 'png', watermark: false
  });
  const b2 = N.generationsBody('M', 'p', '2048x2048');
  assert.strictEqual(b2.size, '2048x2048');
  assert.strictEqual(typeof b2.watermark, 'boolean');
});

t('parseImages：b64_json / data URL / 缺图报错', () => {
  const raw = Buffer.from('hello-png').toString('base64');
  const imgs = N.parseImages({ data: [{ b64_json: raw }, { b64_json: 'data:image/png;base64,' + raw, revised_prompt: 'r' }] });
  assert.strictEqual(imgs.length, 2);
  assert.strictEqual(imgs[0].buf.toString(), 'hello-png');
  assert.strictEqual(imgs[1].buf.toString(), 'hello-png');
  assert.strictEqual(imgs[1].revised, 'r');
  assert.throws(() => N.parseImages({ data: [] }), /没有 data/);
  assert.throws(() => N.parseImages({ data: [{ url: 'x' }] }), /缺少 b64_json/);
});

t('apiError：401/415/429/500 文案', () => {
  assert.ok(/Key 无效/.test(N.apiError(401, '{"error":{"message":"bad key"}}')));
  assert.ok(/415/.test(N.apiError(415, '')));
  assert.ok(/额度|限流/.test(N.apiError(429, '{}')));
  assert.ok(/HTTP 500/.test(N.apiError(500, 'oops')));
});

t('hasModel：大小写不敏感', () => {
  const j = { data: [{ id: 'Ming-Image-0.1-Design-Layer' }, { id: 'ming-image-0.1-design' }] };
  assert.strictEqual(N.hasModel(j, 'ming-image-0.1-design-layer'), true);
  assert.strictEqual(N.hasModel(j, 'Ming-Image-0.2-Design'), false);
  assert.strictEqual(N.hasModel({}, 'x'), false);
});

t('layerRequestSize：按文档面积选 512²/1024²/2048² 档并保持宽高比', () => {
  // 实测 941×1672（1.57MP，靠近 1024² 档）→ 约 768×1364，而不是原尺寸
  const a = N.layerRequestSize(941, 1672).split('x').map(Number);
  assert.ok(Math.abs(a[0] - 768) <= 4 && Math.abs(a[1] - 1364) <= 6, 'got ' + a.join('x'));
  // 1024×1024 正好落在 1024² 档，原样发
  assert.strictEqual(N.layerRequestSize(1024, 1024), '1024x1024');
  // 大图（4.2MP，靠近 2048² 档）→ 约 1448×2896
  const b = N.layerRequestSize(1448, 2896).split('x').map(Number);
  assert.ok(b[0] >= 1400 && b[0] <= 1500, 'got ' + b.join('x'));
  // 小图不能低于模型下限 512
  const c = N.layerRequestSize(200, 300).split('x').map(Number);
  assert.ok(Math.min(c[0], c[1]) >= 512, 'got ' + c.join('x'));
  // 缺失尺寸回退 auto
  assert.strictEqual(N.layerRequestSize(0, 100), 'auto');
  assert.strictEqual(N.layerRequestSize(undefined, undefined), 'auto');
});

t('wrapRoughPrompt：粗略意图展开为官方骨架（层数对齐、背景固定最后）', () => {
  const p = N.wrapRoughPrompt(N.DEFAULT_ROUGH, 4);
  assert.ok(/^Decompose this image into 4 layers with the following specifications:/.test(p));
  assert.ok(p.includes('Number of layers: 4'));
  assert.ok(p.includes('Layer 1: 文字标题与卖点（原样保留原文）'));
  assert.ok(p.includes('Layer 4: 背景'));
  // 条目多于层数：保留前 n-1 项，原最后一项当背景
  const p3 = N.wrapRoughPrompt('文字 / 徽标 / 主体 / 背景', 3);
  assert.ok(p3.includes('Layer 2: 徽标') && p3.includes('Layer 3: 背景'));
  assert.ok(!/主体/.test(p3));
  // 条目少于层数：背景前补占位层
  const p5 = N.wrapRoughPrompt('文字、背景', 5);
  assert.ok(p5.includes('Layer 1: 文字') && p5.includes('Layer 5: 背景'));
  assert.strictEqual((p5.match(/^Layer \d+:/gm) || []).length, 5);
  // 已是官方结构：原样返回
  const official = 'Decompose this image into 2 layers with the following specifications:\n\nNumber of layers: 2\nLayer 1: A\nLayer 2: B';
  assert.strictEqual(N.wrapRoughPrompt(official, 4), official);
});

t('parseLayerCount：英文/中文/数字多种写法', () => {
  assert.strictEqual(N.parseLayerCount('Number of layers: 4\nLayer 1: x', 0), 4);
  assert.strictEqual(N.parseLayerCount('Decompose this image into 6 layers', 0), 6);
  assert.strictEqual(N.parseLayerCount('分三层', 0), 3);
  assert.strictEqual(N.parseLayerCount('分两层', 0), 2);
  assert.strictEqual(N.parseLayerCount('分5层：文字、背景', 0), 5);
  assert.strictEqual(N.parseLayerCount('随便写写', 3), 3);
  assert.strictEqual(N.parseLayerCount('', 0), 0);
});

t('normalizeSpec：去代码围栏、缺头补头、从正文截取', () => {
  const fenced = '```text\nDecompose this image into 3 layers with the following specifications:\n\nNumber of layers: 3\nLayer 1: A\nLayer 2: B\nLayer 3: C\n```';
  const n1 = N.normalizeSpec(fenced, 3);
  assert.ok(n1.startsWith('Decompose this image into 3 layers'));
  assert.ok(!/```/.test(n1));
  // 模型有时漏掉第一行，只剩 Number of layers —— 补头
  const noHead = '好的，以下是清单：\nNumber of layers: 2\nLayer 1: text "A"\nLayer 2: background';
  const n2 = N.normalizeSpec(noHead, 2);
  assert.ok(n2.startsWith('Decompose this image into 2 layers'));
  assert.ok(n2.includes('Number of layers: 2'));
  assert.ok(n2.indexOf('好的') === -1);
  assert.strictEqual(N.parseLayerCount(n2, 0), 2);
});

t('chatText：字符串与分段数组两种 content', () => {
  assert.strictEqual(N.chatText({ choices: [{ message: { content: 'abc' } }] }), 'abc');
  assert.strictEqual(N.chatText({ choices: [{ message: { content: [{ type: 'text', text: 'a' }, { type: 'image_url' }, 'b'] } }] }), 'a\nb');
  assert.throws(() => N.chatText({}), /choices/);
});

t('guidedRewriteBody：system 为官方 GUIDED_PROMPT，user 带图与层数', () => {
  const b = N.guidedRewriteBody('Ling-3.3-flash', '文字、主体、背景', 3, 'data:image/png;base64,AAA');
  assert.strictEqual(b.model, 'Ling-3.3-flash');
  assert.strictEqual(b.stream, false);
  assert.strictEqual(b.enable_thinking, false, '必须关思考，否则 content 为空');
  assert.strictEqual(b.messages[0].role, 'system');
  assert.ok(b.messages[0].content.includes('Layer 1 is the FRONT-most'));
  const parts = b.messages[1].content;
  assert.strictEqual(parts[0].type, 'text');
  assert.ok(parts[0].text.includes('Number of layers: 3'));
  assert.ok(parts[0].text.includes('文字、主体、背景'));
  assert.strictEqual(parts[1].type, 'image_url');
  assert.ok(parts[1].image_url.url.startsWith('data:image/png;base64,'));
  // 不传图时只有文本段
  assert.strictEqual(N.guidedRewriteBody('m', 'x', 2, '').messages[1].content.length, 1);
});

t('aspectLabel：约分比例、异常回退', () => {
  assert.strictEqual(N.aspectLabel(1376, 768), '1.792:1');
  assert.strictEqual(N.aspectLabel(2048, 2048), '1:1');
  assert.strictEqual(N.aspectLabel(1280, 720), '16:9');
  assert.strictEqual(N.aspectLabel(1000, 999), '1.001:1');
  assert.strictEqual(N.aspectLabel(0, 10), '');
});

t('selCrop：选区外扩 CROP_PAD、裁到文档内、region 归一化 0-1000', () => {
  const c = N.selCrop(1000, 800, { x: 400, y: 300, w: 200, h: 100 }, 0.5);
  assert.deepStrictEqual({ x: c.x, y: c.y, w: c.w, h: c.h }, { x: 300, y: 250, w: 400, h: 200 });
  assert.deepStrictEqual(c.sel, { x: 400, y: 300, w: 200, h: 100 });
  assert.deepStrictEqual(c.region, { x1: 250, y1: 250, x2: 750, y2: 750 });
  // 贴边：裁到文档边界
  const e = N.selCrop(1000, 800, { x: 0, y: 0, w: 100, h: 100 }, 0.5);
  assert.deepStrictEqual({ x: e.x, y: e.y, w: e.w, h: e.h }, { x: 0, y: 0, w: 150, h: 150 });
  assert.deepStrictEqual(e.sel, { x: 0, y: 0, w: 100, h: 100 });
  // 默认 pad = CROP_PAD
  const d = N.selCrop(1000, 1000, { x: 200, y: 200, w: 100, h: 100 });
  assert.strictEqual(d.w, Math.round(100 + 2 * 100 * N.CROP_PAD));
  // 无效输入
  assert.strictEqual(N.selCrop(1000, 800, { x: 10, y: 10, w: 0, h: 10 }), null);
  assert.strictEqual(N.selCrop(0, 800, { x: 10, y: 10, w: 10, h: 10 }), null);
  assert.strictEqual(N.selCrop(1000, 800, null), null);
});

t('regionNorm：选区在裁切图里的 0-1000 xyxy 并夹紧', () => {
  const r = N.regionNorm({ x: 50, y: 100, w: 100, h: 50 }, { x: 0, y: 0, w: 200, h: 200 });
  assert.deepStrictEqual(r, { x1: 250, y1: 500, x2: 750, y2: 750 });
  assert.deepStrictEqual(N.regionNorm({ x: -10, y: 0, w: 300, h: 10 }, { x: 0, y: 0, w: 200, h: 100 }), { x1: 0, y1: 0, x2: 1000, y2: 100 });
});

t('editRewriteBody：system 为编辑指令规范，user 带指令/比例/选区 bbox，关思考', () => {
  const b = N.editRewriteBody('Ling-3.3-flash', '把眼镜换成黑色粗框眼镜', 'data:image/png;base64,AAA', '16:9', { x1: 250, y1: 300, x2: 700, y2: 520 });
  assert.strictEqual(b.model, 'Ling-3.3-flash');
  assert.strictEqual(b.enable_thinking, false);
  assert.strictEqual(b.stream, false);
  assert.strictEqual(b.temperature, 0.2);
  assert.ok(b.messages[0].content.includes('exact change'));
  assert.ok(b.messages[0].content.includes('preservation constraints'));
  assert.ok(b.messages[0].content.includes('ONE compact paragraph'));
  const parts = b.messages[1].content;
  assert.ok(parts[0].text.includes('把眼镜换成黑色粗框眼镜'));
  assert.ok(parts[0].text.includes('16:9'));
  assert.ok(parts[0].text.includes('[250, 300, 700, 520]'));
  assert.strictEqual(parts[1].type, 'image_url');
  // 没选区时不出 bbox 行
  const b2 = N.editRewriteBody('m', 'x', '', '1:1', null);
  assert.ok(!/Editable region bbox/.test(b2.messages[1].content[0].text));
  assert.strictEqual(b2.messages[1].content.length, 1);
});

t('normalizeEditRewrite：去围栏/前缀/成对引号，过短报错', () => {
  const raw = '```\nRewrite the image: change the round orange vase on the right into a vivid blue ceramic vase, keep the wall, the poster and the light unchanged.\n```';
  const s = N.normalizeEditRewrite(raw);
  assert.ok(s.startsWith('Rewrite the image: change'));
  assert.ok(!/```/.test(s));
  assert.strictEqual(N.normalizeEditRewrite('"Change the circle to blue and keep everything else identical."'),
    'Change the circle to blue and keep everything else identical.');
  assert.strictEqual(N.normalizeEditRewrite('Here is the rewritten prompt: Change the circle to blue and keep the rest unchanged.'),
    'Change the circle to blue and keep the rest unchanged.');
  assert.throws(() => N.normalizeEditRewrite(''), /太短/);
  assert.throws(() => N.normalizeEditRewrite('ok'), /太短/);
});

t('wrapEditPrompt：兜底模板带硬约束与选区 bbox', () => {
  const p = N.wrapEditPrompt('把眼镜换成黑色粗框眼镜', { x1: 10, y1: 20, x2: 300, y2: 400 });
  assert.ok(p.includes('把眼镜换成黑色粗框眼镜'));
  assert.ok(/Apply ONLY the requested change/.test(p));
  assert.ok(/same subject identity/.test(p));
  assert.ok(/\[10, 20, 300, 400\]/.test(p));
  assert.ok(!/bbox/.test(N.wrapEditPrompt('x', null)));
});

t('localFeather：自动按选区短边 12%（8–48px，不超过短边 1/3），手动值可覆盖', () => {
  assert.strictEqual(N.localFeather(300, 300), 36);
  assert.strictEqual(N.localFeather(300, 120), 14);      // 120*0.12=14.4→14
  assert.strictEqual(N.localFeather(2000, 40), 8);        // 40*0.12=5→下限 8，但 cap=13 → 8
  assert.strictEqual(N.localFeather(600, 600), 48);       // 72→上限 48
  assert.strictEqual(N.localFeather(30, 30), 8);          // cap=10, 3.6→8→10? 校验
  assert.strictEqual(N.localFeather(100, 100, 'auto'), 12);
  assert.strictEqual(N.localFeather(100, 100, ' 24 '), 24);
  assert.strictEqual(N.localFeather(100, 100, '0'), 0);   // 关羽化
  assert.strictEqual(N.localFeather(100, 100, '999'), 33); // cap = 100/3
  assert.strictEqual(N.localFeather(100, 100, 'abc'), 12); // 非法回 auto
  assert.strictEqual(N.localFeather(0, 0), N.FEATHER_MIN);
  assert.strictEqual(N.LOCAL_FEATHER, 'auto');
});

t('changeMask / blendChanged：只把差异明显的像素换成模型输出，背景保持原图', () => {
  const w = 20, h = 20;
  const mk = (r, g, b) => { const a = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { a[i * 4] = r; a[i * 4 + 1] = g; a[i * 4 + 2] = b; a[i * 4 + 3] = 255; } return a; };
  const orig = mk(100, 50, 40), out = mk(100, 50, 40);
  // 完全一致：0 改动
  assert.strictEqual(N.changeMask(orig, out, w, h, { dilate: 0, blur: 0 }).changed, 0);
  // 轻微重绘噪声（差 8 < 阈值 24）不算改动
  const noisy = mk(108, 55, 46);
  assert.strictEqual(N.changeMask(orig, noisy, w, h, { dilate: 0, blur: 0 }).changed, 0);
  // 中间 3×3 块改成亮蓝：9 个像素算改动
  const edited = mk(100, 50, 40);
  for (let y = 10; y < 13; y++) for (let x = 10; x < 13; x++) { const o = (y * w + x) * 4; edited[o] = 10; edited[o + 1] = 120; edited[o + 2] = 240; }
  const m = N.changeMask(orig, edited, w, h);
  assert.strictEqual(m.changed, 9);
  assert.ok(m.mask[10 * w + 10] >= 200);              // 块中心接近满值（边缘被模糊拉低一点）
  assert.strictEqual(m.mask[0], 0);                    // 远处 0
  assert.ok(m.mask[11 * w + 14] > 0);                  // 默认膨胀 3 扩到相邻像素
  assert.ok(m.mask[10 * w + 10] > m.mask[11 * w + 1]); // 软边：越远越小
  // 合成：改动处用模型输出、远处保留原图
  const b = N.blendChanged(orig, edited, w, h, { dilate: 0, blur: 0 });
  const c = (11 * w + 11) * 4;
  assert.strictEqual(b.data[c], 10); assert.strictEqual(b.data[c + 1], 120); assert.strictEqual(b.data[c + 2], 240);
  const f = (1 * w + 1) * 4;
  assert.strictEqual(b.data[f], 100); assert.strictEqual(b.data[f + 1], 50); assert.strictEqual(b.data[f + 2], 40);
  assert.strictEqual(b.changed, 9);
  assert.ok(b.coverage > 0 && b.coverage < 1);
  // 阈值可调：把阈值提到 200 之后蓝色块也不算改动
  assert.strictEqual(N.changeMask(orig, edited, w, h, { threshold: 250, dilate: 0, blur: 0 }).changed, 0);
});

console.log('\nnet-kit: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
