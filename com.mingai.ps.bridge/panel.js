/* ============================================================
   PS MingAI v0.4.2
   面板 → Node(https) → 蚂蚁百灵 / 蚂蚁数科 DTMaaS → 本地 PNG → PS(JSX) 建组回填
   ============================================================ */
(function () {
  'use strict';

  var fs = require('fs');
  var pathMod = require('path');
  var os = require('os');
  var https = require('https');
  var cp = require('child_process');
  var Buffer = require('buffer').Buffer;
  var N = window.MingNet;

  var TMP = pathMod.join(os.tmpdir(), 'PSMingAI');
  var TIMEOUT_MS = 300000;

  var state = {
    provId: 'antling',
    host: 'api.ant-ling.com',
    key: '',
    busy: false,
    viaPs: false,
    doc: null,
    selInfo: null
  };

  function $(id) { return document.getElementById(id); }

  function logLine(msg) {
    try {
      var box = $('logBox');
      var t = new Date();
      var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
      var line = p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds()) + ' ' + msg;
      box.textContent = line + (box.textContent ? '\n' + box.textContent : '');
      var lines = box.textContent.split('\n');
      if (lines.length > 30) box.textContent = lines.slice(0, 30).join('\n');
      box.scrollTop = 0;
    } catch (e) { }
  }

  function setStatus(msg, type) {
    var el = $('status');
    el.textContent = msg;
    el.className = 'status' + (type ? ' ' + type : '');
  }

  function curProv() { return N.provider(state.provId); }

  function ensureTmp() {
    if (!fs.existsSync(TMP)) { try { fs.mkdirSync(TMP); } catch (e) { } }
  }

  function stamp() {
    var d = new Date();
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' +
      p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
  }

  // ---------- PS host ----------
  function hostEval(js, timeout) {
    return new Promise(function (resolve) {
      if (!window.__adobe_cep__) { resolve('ERR:no-cep'); return; }
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve('ERR:PS 响应超时');
      }, timeout || 15000);
      try {
        window.__adobe_cep__.evalScript(js, function (r) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(String(r));
        });
      } catch (e) {
        clearTimeout(timer);
        if (!done) { done = true; resolve('ERR:' + e.message); }
      }
    });
  }

  function parseHost(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (s.charAt(0) === '{') { try { return JSON.parse(s); } catch (e) { } }
    throw new Error(s || 'Photoshop 没有返回内容');
  }

  function refreshDoc() {
    return hostEval('getInfo()', 8000).then(function (raw) {
      var j = null;
      try {
        j = JSON.parse(raw);
        state.doc = j;
        $('docInfo').textContent = j.doc ? (j.name + ' · ' + j.w + '×' + j.h) : 'Photoshop 里没有打开的文档';
      } catch (e) {
        $('docInfo').textContent = '未连接 Photoshop';
      }
      return hostEval('getSelInfo()', 8000).then(function (raw2) {
        try {
          var si = JSON.parse(raw2);
          state.selInfo = si;
          if (j && j.doc && si && si.hasSel) {
            $('docInfo').textContent = j.name + ' · ' + j.w + '×' + j.h + ' · 选区 ' + si.sel.w + '×' + si.sel.h;
          }
        } catch (e2) { state.selInfo = null; }
        updateImgBtn();
        return state.doc;
      });
    });
  }

  // ---------- HTTP ----------
  // Photoshop 的 CEP 进程直连外网可能被本机安全软件拦成 connect EACCES（旧插件同样遇到过）。
  // 直连失败且属于网络层错误时，自动改走系统通道 api.ps1（由 powershell 子进程发请求，Key 走环境变量）。
  function apiBlocked(e) {
    if (!e) return false;
    if (e.apiError) return false;
    var c = e.code || '';
    return c === 'EACCES' || c === 'EPERM' || c === 'ECONNREFUSED' || c === 'ENETUNREACH' ||
      c === 'EHOSTUNREACH' || c === 'ECONNRESET' || c === 'ETIMEDOUT';
  }

  function apiDirect(method, reqPath, extraHeaders, bodyBuf, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var headers = { 'Authorization': 'Bearer ' + state.key };
      var k;
      for (k in extraHeaders) if (extraHeaders.hasOwnProperty(k)) headers[k] = extraHeaders[k];
      if (bodyBuf) headers['Content-Length'] = bodyBuf.length;
      var req = https.request({
        hostname: state.host,
        port: 443,
        path: reqPath,
        method: method,
        headers: headers
      }, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          var text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(JSON.parse(text)); }
            catch (e) { var pe = new Error('返回不是 JSON：' + text.slice(0, 120)); pe.apiError = true; reject(pe); }
          } else {
            var he = new Error(N.apiError(res.statusCode, text));
            he.apiError = true;
            reject(he);
          }
        });
      });
      req.on('error', function (e) {
        var ne = new Error('网络错误：' + (e && e.message ? e.message : e));
        ne.code = e && e.code;
        reject(ne);
      });
      req.setTimeout(timeoutMs || TIMEOUT_MS, function () {
        req.destroy(new Error('请求超时（' + Math.round((timeoutMs || TIMEOUT_MS) / 1000) + 's）'));
      });
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  function apiViaPs(method, reqPath, extraHeaders, bodyBuf, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var ext = '';
      try { ext = String(window.__adobe_cep__.getSystemPath('extension')); } catch (e) { }
      var cands = [];
      if (ext) {
        cands.push(pathMod.join(ext, 'api.ps1'));
        cands.push(pathMod.join(ext, 'com.mingai.ps.bridge', 'api.ps1'));
        cands.push(pathMod.join(ext, '..', 'com.mingai.ps.bridge', 'api.ps1'));
      }
      if (process.env.APPDATA) {
        cands.push(pathMod.join(process.env.APPDATA, 'Adobe', 'CEP', 'extensions', 'com.mingai.ps.bridge', 'api.ps1'));
      }
      var ps1 = '';
      for (var ci = 0; ci < cands.length; ci++) {
        try { if (fs.existsSync(cands[ci])) { ps1 = cands[ci]; break; } } catch (e0) { }
      }
      if (!ps1) {
        logLine('ext=' + ext + ' api.ps1 not found; tried ' + cands.join(' | '));
        reject(new Error('找不到 api.ps1（ext=' + ext + '），请重新运行 安装.bat'));
        return;
      }
      ensureTmp();
      var tag = Date.now() + '_' + Math.floor(Math.random() * 100000);
      var outFile = pathMod.join(TMP, 'ps_' + tag + '.out');
      var bodyFile = '';
      if (bodyBuf) {
        bodyFile = pathMod.join(TMP, 'ps_' + tag + '.body');
        fs.writeFileSync(bodyFile, bodyBuf);
      }
      var args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1,
        '-Url', 'https://' + state.host + reqPath, '-OutFile', outFile, '-Method', method];
      if (bodyFile) args = args.concat(['-BodyFile', bodyFile, '-ContentType', (extraHeaders && extraHeaders['Content-Type']) || 'application/json']);
      var env = {};
      for (var ek in process.env) if (process.env.hasOwnProperty(ek)) env[ek] = process.env[ek];
      env.MINGAI_KEY = state.key;
      var p;
      try {
        p = cp.spawn('powershell.exe', args, { windowsHide: true, env: env });
      } catch (eSpawn) {
        reject(new Error('拉不起系统通道：' + eSpawn.message));
        return;
      }
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        try { p.kill(); } catch (e) { }
        cleanup();
        reject(new Error('系统通道超时（' + Math.round((timeoutMs || TIMEOUT_MS) / 1000) + 's）'));
      }, (timeoutMs || TIMEOUT_MS) + 60000);

      function cleanup() {
        try { if (bodyFile) fs.unlinkSync(bodyFile); } catch (e1) { }
        try { fs.unlinkSync(outFile); } catch (e2) { }
        try { fs.unlinkSync(outFile + '.code'); } catch (e3) { }
        try { fs.unlinkSync(outFile + '.err'); } catch (e4) { }
      }

      p.on('error', function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error('拉不起系统通道：' + e.message));
      });

      p.on('close', function (exitCode) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        var code = 0, text = '', errMsg = '';
        try { code = parseInt(fs.readFileSync(outFile + '.code', 'utf8').trim(), 10) || 0; } catch (e5) { }
        try { text = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, ''); } catch (e6) { }
        try { errMsg = fs.readFileSync(outFile + '.err', 'utf8').replace(/^\uFEFF/, ''); } catch (e7) { }
        logLine('ps channel ' + reqPath + ' code=' + code + ' exit=' + exitCode + ' bytes=' + text.length);
        cleanup();
        if (!code) {
          reject(new Error('系统通道失败：' + (errMsg || ('没有返回状态码，exit=' + exitCode))));
          return;
        }
        if (code >= 200 && code < 300) {
          try { resolve(JSON.parse(text)); }
          catch (e8) { reject(new Error('系统通道返回不是 JSON：' + text.slice(0, 120))); }
        } else {
          var he2 = new Error(N.apiError(code, text));
          he2.apiError = true;
          reject(he2);
        }
      });
    });
  }

  function apiRequest(method, reqPath, extraHeaders, bodyBuf, timeoutMs) {
    if (state.viaPs) return apiViaPs(method, reqPath, extraHeaders, bodyBuf, timeoutMs);
    return apiDirect(method, reqPath, extraHeaders, bodyBuf, timeoutMs).catch(function (e) {
      if (!apiBlocked(e)) throw e;
      state.viaPs = true;
      logLine('直连被拦 ' + (e.code || '') + '，改走系统通道');
      return apiViaPs(method, reqPath, extraHeaders, bodyBuf, timeoutMs);
    });
  }

  function apiPostJson(reqPath, obj, timeoutMs) {
    var buf = Buffer.from(JSON.stringify(obj), 'utf8');
    return apiRequest('POST', reqPath, { 'Content-Type': 'application/json' }, buf, timeoutMs);
  }

  function apiPostMultipart(reqPath, fields, files, timeoutMs) {
    var boundary = '----PSMingAIBoundary' + Date.now().toString(16) + Math.floor(Math.random() * 0x100000).toString(16);
    var buf = N.buildMultipart(boundary, fields, files);
    return apiRequest('POST', reqPath, { 'Content-Type': 'multipart/form-data; boundary=' + boundary }, buf, timeoutMs);
  }

  // ---------- 状态与开关 ----------
  function setBusy(v) {
    state.busy = !!v;
    $('layerBtn').disabled = state.busy || !curProv().canLayer;
    $('testBtn').disabled = state.busy;
    $('keySave').disabled = state.busy;
    updateImgBtn();
  }

  function updateImgBtn() {
    var pv = curProv();
    var mode = $('imgMode').value;
    $('imgBtn').disabled = state.busy || (mode === 'edit' && !pv.canEdit);
    if (mode === 'edit') {
      if (!pv.canEdit) {
        $('imgHint').textContent = '当前平台（' + pv.label + '）没有可用的改图模型，请改用文生图，或切到蚂蚁百灵（Ming-Image-0.2-Design）。';
      } else if (state.selInfo && state.selInfo.hasSel) {
        var fHint = N.localFeather(state.selInfo.sel.w, state.selInfo.sel.h, $('imgFeather') ? $('imgFeather').value : 'auto');
        var chgOn = $('imgChange') && $('imgChange').checked;
        $('imgHint').textContent = '检测到选区：只导出选区外扩 ' + Math.round(N.CROP_PAD * 100) + '% 的局部裁切去改，回来后' +
          (chgOn ? '只保留模型真正改动的像素（背景/文字沿用原图，避免被重画错位），再' : '') +
          '按选区羽化 ' + fHint + 'px 蒙版贴回（选区外像素不动）。模型：' + pv.imageModel;
      } else {
        $('imgHint').textContent = '未检测到选区：导出当前文档整幅去改（模型会整幅重绘、非目标区域也会轻微变化）；返回图会缩放到文档尺寸并对齐画布置入。模型：' + pv.imageModel;
      }
    } else {
      $('imgHint').textContent = '模型：' + pv.imageModel + '（只支持 ≥1K 尺寸，如 1024x1024）';
    }
  }

  function applyProvider(id) {
    state.provId = N.PROVIDERS[id] ? id : 'antling';
    var pv = curProv();
    state.host = N.normalizeHost(pv.host);
    $('provSel').value = state.provId;
    $('baseUrl').value = state.host;
    $('provNote').textContent = pv.note + ' · Key 申请：' + pv.keyUrl;

    try {
      state.key = localStorage.getItem('mlb_key_' + state.provId) || '';
      localStorage.setItem('mlb_provider', state.provId);
    } catch (e) { state.key = ''; }
    $('keyInput').value = state.key;
    $('keyState').textContent = state.key ? '已保存（本机）' : '未保存';

    $('layerPrompt').placeholder = '例如：' + N.DEFAULT_ROUGH;
    if ($('peModel')) $('peModel').textContent = pv.chatModel || 'Ling-3.3-flash';
    if ($('imgPeModel')) $('imgPeModel').textContent = pv.chatModel || 'Ling-3.3-flash';
    updateImgBtn();
    $('layerBtn').disabled = state.busy || !pv.canLayer;
  }

  // ---------- 操作：测试连接 ----------
  function testConn() {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    if (!state.host) { setStatus('先填网关', 'bad'); return; }
    var pv = curProv();
    setStatus('测试连接 ' + state.host + ' …');
    apiRequest('GET', '/v1/models', {}, null, 20000).then(function (j) {
      var list = (j && j.data) || [];
      var hasLayer = N.hasModel(j, pv.layerModel);
      var hasImg = N.hasModel(j, pv.imageModel);
      var ok = hasLayer && hasImg;
      setStatus('连接成功：' + list.length + ' 个模型；分层模型' + (hasLayer ? '在架' : '不在返回清单') +
        '，生图模型' + (hasImg ? '在架' : '不在返回清单'), ok ? 'ok' : 'warn');
      logLine('models ' + pv.layerModel + '=' + hasLayer + ' ' + pv.imageModel + '=' + hasImg);
    }).catch(function (e) {
      setStatus('连接失败：' + e.message, 'bad');
    });
  }

  // ---------- 操作：AI 分层 ----------
  function layerRun() {
    if (state.busy) return;
    var pv = curProv();
    if (!pv.canLayer) { setStatus('当前平台没有分层模型', 'warn'); return; }
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    var rough = String($('layerPrompt').value || '').trim() || N.DEFAULT_ROUGH;
    var nLayers = parseInt($('layerCount').value, 10) || N.DEFAULT_LAYERS;
    var usePE = !!$('layerPE').checked;
    var wantSize = String($('layerSize').value || '').trim() || 'auto';
    var ts = stamp();
    ensureTmp();
    var srcPath = pathMod.join(TMP, 'src_' + ts + '.png');
    var tmpFiles = [srcPath];
    var t0 = Date.now();
    var docW = 0, docH = 0, reqSize = wantSize;
    var tick;
    setBusy(true);
    setStatus('① 导出当前文档…');

    hostEval('exportDocPNG(' + JSON.stringify(srcPath) + ')', 60000)
      .then(function (raw) {
        var j = parseHost(raw);
        if (!j.ok) throw new Error(j.msg || '导出失败');
        docW = Number(j.w) || 0; docH = Number(j.h) || 0;
        // auto：按文档面积选最接近的 512²/1024²/2048² 档位（模型只认这三档，直接传原尺寸会被顶到最大档）
        if (!wantSize || wantSize === 'auto') reqSize = N.layerRequestSize(docW, docH);
        logLine('export ' + docW + '×' + docH + ' → ' + j.path);
        logLine('req size ' + reqSize + (reqSize !== wantSize ? ' (doc ' + docW + '×' + docH + ')' : ''));
        var data = fs.readFileSync(srcPath);

        // ② 看图重写分层清单（官方 GUIDED_PROMPT）：失败不致命，回退成官方骨架模板
        var specP;
        if (usePE && pv.chatModel) {
          setStatus('② ' + pv.chatModel + ' 看图重写分层清单（约 3–10 秒）…');
          var dataUrl = 'data:image/png;base64,' + data.toString('base64');
          specP = apiPostJson('/v1/chat/completions', N.guidedRewriteBody(pv.chatModel, rough, nLayers, dataUrl), 120000)
            .then(function (res) {
              var spec = N.normalizeSpec(N.chatText(res), nLayers);
              var got = N.parseLayerCount(spec, 0);
              if (got !== nLayers) throw new Error('重写层数 ' + got + ' ≠ ' + nLayers);
              logLine('spec ok · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's · ' + spec.replace(/\s*\n\s*/g, ' | ').slice(0, 200));
              return spec;
            })
            .catch(function (e) {
              logLine('PE 跳过：' + (e && e.message ? e.message : e) + '，改用模板兜底');
              return N.wrapRoughPrompt(rough, nLayers);
            });
        } else {
          specP = Promise.resolve(N.wrapRoughPrompt(rough, nLayers));
        }

        return specP.then(function (spec) {
          setStatus('③ AI 正在拆分图层（约 15–60 秒，别动 PS）…');
          tick = setInterval(function () {
            setStatus('③ AI 正在拆分图层… ' + Math.round((Date.now() - t0) / 1000) + 's');
          }, 1000);
          var fields = N.editsFields(pv.layerModel, spec, reqSize);
          var up = [{ field: 'image[]', filename: 'source.png', contentType: 'image/png', data: data }];
          return apiPostMultipart('/v1/images/edits', fields, up, TIMEOUT_MS);
        });
      })
      .then(function (res) {
        if (tick) { clearInterval(tick); tick = null; }
        var imgs = N.parseImages(res);
        logLine('layers ' + imgs.length + ' · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
        var plan = N.layerPlan(imgs.length);
        var payload = { group: 'Ming分层_' + ts, docW: docW, docH: docH, layers: [] };
        var i, lp;
        for (i = 0; i < imgs.length; i++) {
          lp = pathMod.join(TMP, 'layer_' + i + '.png');
          fs.writeFileSync(lp, imgs[i].buf);
          tmpFiles.push(lp);
        }
        for (i = 0; i < plan.length; i++) {
          payload.layers.push({ path: pathMod.join(TMP, plan[i].file), name: plan[i].name });
        }
        setStatus('④ 置入 Photoshop 图层组…');
        return hostEval('placeGroup(' + JSON.stringify(JSON.stringify(payload)) + ')', 60000);
      })
      .then(function (raw) {
        var r = parseHost(raw);
        if (!r.ok) throw new Error((r.msg || '置入失败') + (r.errors ? '：' + r.errors : ''));
        logLine('group ok ' + r.n + ' layers · ' + r.layers);
        if (r.fit) logLine('resized ' + r.fit);
        setStatus('分层完成：组「' + r.group + '」· ' + r.n + ' 层（' + ((Date.now() - t0) / 1000).toFixed(1) + 's）', 'ok');
        return refreshDoc();
      })
      .catch(function (e) {
        logLine('err ' + (e && e.message ? e.message : e));
        setStatus('分层失败：' + (e && e.message ? e.message : e), 'bad');
      })
      .then(function () {
        if (tick) clearInterval(tick);
        cleanup(tmpFiles);
        setBusy(false);
      });
  }

  // ---------- 局部改图：只保留改动区合成（v0.4.2） ----------
  // 0.2-Design 会把整块裁切重画一遍（背景/阴影/文字都变），回贴后在蒙版里「背景错位」。
  // 这里在原裁切与模型输出之间逐像素比对（N.blendChanged），只有差异明显的像素用模型结果，
  // 其余保留原裁切像素——背景、倒影、文字维持原样，只有新增物/真实改动被替换。
  function loadImgEl(path) {
    return new Promise(function (resolve, reject) {
      var img = new window.Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('读图失败: ' + path)); };
      img.src = 'data:image/png;base64,' + fs.readFileSync(path).toString('base64');
    });
  }

  function compositeLocalEdit(origPath, rawPath, w, h) {
    return Promise.all([loadImgEl(origPath), loadImgEl(rawPath)]).then(function (arr) {
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d');
      ctx.drawImage(arr[0], 0, 0, w, h);
      var orig = ctx.getImageData(0, 0, w, h);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(arr[1], 0, 0, w, h);
      var outI = ctx.getImageData(0, 0, w, h);
      var r = N.blendChanged(orig.data, outI.data, w, h);
      orig.data.set(r.data);
      ctx.putImageData(orig, 0, 0);
      var url = cv.toDataURL('image/png');
      return { b64: url.slice(url.indexOf(',') + 1), changed: r.changed, coverage: r.coverage };
    });
  }

  // ---------- 操作：改图 / 文生图 ----------
  // 改图（v0.4.0）：
  //   A. 有选区 → 只导出选区外扩 CROP_PAD 的局部裁切去改，回来按选区羽化蒙版贴回，选区外像素不动
  //   B. 先让 Ling-3.3-flash 看图把一句话改写成精确的「改什么 + 保持什么」英文编辑指令
  //      （实测：edits 吃指令式提示词，写成成图描述 caption JSON 反而不生效）；
  //      失败 / 关掉勾选则回退带硬约束的模板（0.2-Design 是整图重绘模型，没有 mask 参数）
  function imgRun() {
    if (state.busy) return;
    var pv = curProv();
    var mode = $('imgMode').value;
    if (mode === 'edit' && !pv.canEdit) { setStatus('当前平台没有可用的改图模型', 'warn'); return; }
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    var prompt = String($('imgPrompt').value || '').trim();
    if (!prompt) { setStatus('先写提示词', 'bad'); return; }
    var size = String($('imgSize').value || '').trim() || 'auto';
    var usePE = $('imgPE') ? !!$('imgPE').checked : false;
    var ts = stamp();
    ensureTmp();
    var tmpFiles = [];
    var t0 = Date.now();
    var tick = null;
    var crop = null, sel = null, region = null, localMode = false;
    setBusy(true);

    function tickMsg() {
      return '③ AI 正在' + (localMode ? '局部' : '') + '改图… ' + Math.round((Date.now() - t0) / 1000) + 's';
    }

    var chain;
    if (mode === 'edit') {
      var refPath = pathMod.join(TMP, 'ref_' + ts + '.png');
      tmpFiles.push(refPath);
      setStatus('① 读取选区并导出参考图…');
      chain = hostEval('getSelInfo()', 8000).then(function (rawSel) {
        var si = null;
        try { si = JSON.parse(rawSel); } catch (eSi) { si = null; }
        state.selInfo = si;
        if (si && si.hasSel && si.sel && si.sel.w > 0 && si.sel.h > 0) {
          crop = N.selCrop(si.docW, si.docH, si.sel, N.CROP_PAD);
          if (crop) {
            sel = crop.sel; region = crop.region; localMode = true;
            logLine('选区 ' + si.sel.x + ',' + si.sel.y + ' ' + si.sel.w + '×' + si.sel.h +
              ' → 裁切 ' + crop.x + ',' + crop.y + ' ' + crop.w + '×' + crop.h);
            return hostEval('exportCropPNG(' + JSON.stringify(refPath) + ',' + JSON.stringify(JSON.stringify(crop)) + ')', 60000);
          }
        }
        crop = null; sel = null; region = null; localMode = false;
        logLine('未检测到选区，整幅导出');
        return hostEval('exportDocPNG(' + JSON.stringify(refPath) + ')', 60000);
      }).then(function (raw) {
        var j = parseHost(raw);
        if (!j.ok) throw new Error(j.msg || '导出失败');
        var refW = Number(j.w) || 0, refH = Number(j.h) || 0;
        logLine((localMode ? 'crop ' : 'ref ') + refW + '×' + refH);
        var data = fs.readFileSync(refPath);

        // ② 编辑提示词：官方结构化 caption（看图重写）或硬约束模板兜底
        var peP;
        if (usePE && pv.chatModel) {
          setStatus('② ' + pv.chatModel + ' 看图重写编辑提示词（约 3–10 秒）…');
          var dataUrl = 'data:image/png;base64,' + data.toString('base64');
          peP = apiPostJson('/v1/chat/completions',
            N.editRewriteBody(pv.chatModel, prompt, dataUrl, N.aspectLabel(refW, refH), region), 120000)
            .then(function (res) {
              var spec = N.normalizeEditRewrite(N.chatText(res));
              logLine('edit rewrite ok · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's · ' + spec.slice(0, 180));
              return spec;
            })
            .catch(function (e) {
              logLine('编辑 PE 跳过：' + (e && e.message ? e.message : e) + '，改用约束模板兜底');
              return N.wrapEditPrompt(prompt, region);
            });
        } else {
          peP = Promise.resolve(N.wrapEditPrompt(prompt, region));
        }

        return peP.then(function (spec) {
          tick = setInterval(function () { setStatus(tickMsg()); }, 1000);
          setStatus(tickMsg());
          var fields = N.editsFields(pv.imageModel, spec, size);
          var up = [{ field: 'image[]', filename: 'ref.png', contentType: 'image/png', data: data }];
          return apiPostMultipart('/v1/images/edits', fields, up, TIMEOUT_MS);
        });
      });
    } else {
      setStatus('AI 生成中…');
      chain = apiPostJson('/v1/images/generations', N.generationsBody(pv.imageModel, prompt, size), TIMEOUT_MS);
    }

    chain.then(function (res) {
      if (tick) { clearInterval(tick); tick = null; }
      var imgs = N.parseImages(res);
      var rawPath = pathMod.join(TMP, 'raw_' + ts + '.png');
      fs.writeFileSync(rawPath, imgs[0].buf);
      tmpFiles.push(rawPath);
      logLine('image ok · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
      var localEdit = (mode === 'edit' && localMode && crop && sel);
      var finalPath = rawPath;
      var prep;
      if (localEdit && $('imgChange') && $('imgChange').checked) {
        setStatus('④ 只保留改动区合成（背景保持原图）…');
        var blendPath = pathMod.join(TMP, 'blend_' + ts + '.png');
        prep = compositeLocalEdit(refPath, rawPath, crop.w, crop.h).then(function (r) {
          fs.writeFileSync(blendPath, Buffer.from(r.b64, 'base64'));
          tmpFiles.push(blendPath);
          finalPath = blendPath;
          logLine('change-mask 覆盖 ' + (r.coverage * 100).toFixed(1) + '% · 改动 ' + r.changed + 'px');
          if (!r.changed) logLine('提示：模型输出与原裁切几乎一致，保留原图');
        }).catch(function (e) {
          logLine('change-mask 跳过：' + (e && e.message ? e.message : e) + '，直接用模型输出');
          finalPath = rawPath;
        });
      } else {
        prep = Promise.resolve();
      }
      return prep.then(function () {
        setStatus('⑤ 回填 Photoshop…');
        var payload = { path: finalPath, name: 'Ming' + (mode === 'edit' ? (localMode ? '局部改图' : '改图') : '生图') + '_' + ts };
        var call;
        if (localEdit) {
          var featherPx = N.localFeather(sel.w, sel.h, $('imgFeather') ? $('imgFeather').value : 'auto');
          payload.crop = crop; payload.sel = sel; payload.feather = featherPx;
          logLine('feather ' + featherPx + 'px (sel ' + sel.w + '×' + sel.h + ')');
          call = 'placeLocal(' + JSON.stringify(JSON.stringify(payload)) + ')';
        } else if (mode === 'edit') {
          call = 'placeFull(' + JSON.stringify(JSON.stringify(payload)) + ')';
        } else {
          call = 'placeSingle(' + JSON.stringify(JSON.stringify(payload)) + ')';
        }
        return hostEval(call, 60000);
      });
    }).then(function (raw) {
      var r = parseHost(raw);
      if (!r.ok) throw new Error(r.msg || '置入失败');
      logLine('placed ' + r.layer + ' ' + r.w + '×' + r.h + (r.masked ? ' · 蒙版 feather=' + r.feather : '') + (r.fit ? ' · fit ' + r.fit : ''));
      setStatus('完成：新图层「' + r.layer + '」（' + r.w + '×' + r.h + '）' +
        (r.masked ? ' · 仅改动区替换，选区外未动' : '') + ' · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's', 'ok');
      return refreshDoc();
    }).catch(function (e) {
      if (tick) { clearInterval(tick); tick = null; }
      logLine('err ' + (e && e.message ? e.message : e));
      setStatus((mode === 'edit' ? '改图' : '生图') + '失败：' + (e && e.message ? e.message : e), 'bad');
    }).then(function () {
      if (tick) clearInterval(tick);
      cleanup(tmpFiles);
      setBusy(false);
    });
  }

  function cleanup(list) {
    var i, p;
    for (i = 0; i < list.length; i++) {
      p = list[i];
      try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (e) { }
    }
  }

  // ---------- 启动 ----------
  function boot() {
    if (!window.__adobe_cep__) { setStatus('不在 Photoshop 里（没有 CEP 环境）', 'bad'); }
    if (!N) { setStatus('net-kit.js 没加载成功', 'bad'); return; }
    $('ver').textContent = 'v' + N.VERSION;

    var ids = ['antling', 'dtmaas'];
    var sel = $('provSel'), i, o;
    for (i = 0; i < ids.length; i++) {
      o = document.createElement('option');
      o.value = ids[i];
      o.textContent = N.PROVIDERS[ids[i]].label;
      sel.appendChild(o);
    }
    var dl = $('layerCount'), opt;
    for (i = 0; i < N.LAYER_COUNTS.length; i++) {
      opt = document.createElement('option');
      opt.value = String(N.LAYER_COUNTS[i]);
      opt.textContent = N.LAYER_COUNTS[i] + ' 层';
      dl.appendChild(opt);
    }
    dl.value = String(N.DEFAULT_LAYERS);
    if (!$('layerPrompt').value) $('layerPrompt').value = N.DEFAULT_ROUGH;

    sel.onchange = function () { applyProvider(sel.value); };
    $('baseUrl').onchange = function () {
      state.host = N.normalizeHost($('baseUrl').value) || curProv().host;
      $('baseUrl').value = state.host;
    };
    $('keySave').onclick = function () {
      var v = String($('keyInput').value || '').trim();
      if (v && v.indexOf('sk-') !== 0) setStatus('Key 一般以 sk- 开头，请核对', 'warn');
      state.key = v;
      try {
        if (v) localStorage.setItem('mlb_key_' + state.provId, v);
        else localStorage.removeItem('mlb_key_' + state.provId);
      } catch (e) { }
      $('keyState').textContent = v ? '已保存（本机）' : '未保存';
      setStatus(v ? 'Key 已保存' : 'Key 已清空', v ? 'ok' : '');
    };
    $('testBtn').onclick = testConn;
    $('layerBtn').onclick = layerRun;
    $('imgBtn').onclick = imgRun;
    $('imgMode').onchange = updateImgBtn;
    if ($('imgFeather')) $('imgFeather').onchange = function () { updateImgBtn(); };
    if ($('imgChange')) $('imgChange').onchange = function () { updateImgBtn(); };

    var savedProv = '';
    try { savedProv = localStorage.getItem('mlb_provider') || ''; } catch (e) { }
    applyProvider(N.PROVIDERS[savedProv] ? savedProv : 'antling');
    refreshDoc();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
