/* 探测脚本：验证 Key 与模型是否在架（不依赖 Photoshop）
   用法：node tools/probe-api.js <antling|dtmaas> <API_KEY>
   只打印模型清单统计与目标模型是否存在，绝不回显 Key 全文。 */
'use strict';
const https = require('https');
const path = require('path');
const N = require(path.join(__dirname, '..', 'com.minglayer.ps.bridge', 'net-kit.js'));

const provId = process.argv[2] || 'antling';
const key = process.argv[3] || process.env.MLB_KEY || '';
const pv = N.provider(provId);
const host = N.normalizeHost(pv.host);

if (!key) {
  console.error('缺少 API Key：node tools/probe-api.js ' + pv.id + ' sk-...');
  process.exit(2);
}

function get(reqPath) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host, port: 443, path: reqPath, method: 'GET',
      headers: { Authorization: 'Bearer ' + key } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.setTimeout(25000, () => req.destroy(new Error('超时 25s')));
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  console.log('平台: ' + pv.label + '  网关: ' + host + '  Key: ' + key.slice(0, 3) + '…' + key.slice(-4));
  const r = await get('/v1/models');
  console.log('GET /v1/models -> HTTP ' + r.status);
  if (r.status !== 200) {
    console.log('失败：' + N.apiError(r.status, r.body));
    process.exit(1);
  }
  let j;
  try { j = JSON.parse(r.body); } catch (e) { console.log('返回不是 JSON：' + r.body.slice(0, 160)); process.exit(1); }
  const list = (j && j.data) || [];
  console.log('模型总数: ' + list.length);
  const hasLayer = N.hasModel(j, pv.layerModel);
  const hasImage = N.hasModel(j, pv.imageModel);
  console.log('分层模型 ' + pv.layerModel + ': ' + (hasLayer ? '在架' : '不在清单'));
  console.log('生图模型 ' + pv.imageModel + ': ' + (hasImage ? '在架' : '不在清单'));
  const ming = list.map((m) => m.id).filter((id) => /ming/i.test(String(id)));
  console.log('清单里的 Ming 模型: ' + (ming.length ? ming.join(', ') : '(无)'));
  process.exit(hasLayer && hasImage ? 0 : 3);
})().catch((e) => { console.error('探测出错: ' + (e && e.message ? e.message : e)); process.exit(1); });
