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

console.log('\nnet-kit: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
