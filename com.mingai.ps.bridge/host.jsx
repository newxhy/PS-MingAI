#target photoshop
/* ============================================================
   PS MingAI —— Photoshop host script
   所有函数返回字符串（JSON 或状态码），供面板 evalScript 调用
   ============================================================ */

var HOST_VER = '0.2.0';

function _jstr(s) {
    return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        .replace(/\r/g, '').replace(/\n/g, '\\n') + '"';
}

function _json(o) {
    var parts = [], k, v;
    for (k in o) {
        if (!o.hasOwnProperty(k)) continue;
        v = o[k];
        if (v === null || v === undefined) parts.push(_jstr(k) + ':null');
        else if (typeof v === 'object') parts.push(_jstr(k) + ':' + _json(v));
        else if (typeof v === 'number') parts.push(_jstr(k) + ':' + v);
        else if (typeof v === 'boolean') parts.push(_jstr(k) + ':' + (v ? 'true' : 'false'));
        else parts.push(_jstr(k) + ':' + _jstr(v));
    }
    return '{' + parts.join(',') + '}';
}

function _wrap(fn) {
    var oldDlg = app.displayDialogs;
    var oldUnits = app.preferences.rulerUnits;
    app.displayDialogs = DialogModes.NO;
    app.preferences.rulerUnits = Units.PIXELS;
    try {
        return fn();
    } catch (e) {
        return 'ERR:' + e.message;
    } finally {
        app.displayDialogs = oldDlg;
        app.preferences.rulerUnits = oldUnits;
    }
}

function _docSize(d) {
    return { w: Math.round(d.width.as('px')), h: Math.round(d.height.as('px')) };
}

// 活动层若是隐藏层，PS 在合并/删层时会把 visible 改回 true；先切到可见层
function _pickVisibleActive(d) {
    var ls = d.layers, i;
    for (i = 0; i < ls.length; i++) {
        if (ls[i].visible) { try { d.activeLayer = ls[i]; } catch (e) { } return; }
    }
}

// ---------- 文档信息 ----------
function getInfo() {
    return _wrap(function () {
        if (app.documents.length === 0) return _json({ ok: 0, doc: false });
        var d = app.activeDocument, s = _docSize(d);
        return _json({
            ok: 1,
            doc: true,
            name: String(d.name),
            w: s.w,
            h: s.h,
            mode: String(d.mode),
            layerName: String(d.activeLayer.name),
            layerKind: String(d.activeLayer.typename),
            layers: d.layers.length
        });
    });
}

// ---------- 整幅导出（供分层 / 改图参考）----------
// 复制文档后合并可见层，保留透明通道；不裁切、不改原文档
function exportDocPNG(outPath) {
    return _wrap(function () {
        if (app.documents.length === 0) return 'NO_DOC';
        var src = app.activeDocument;
        var dup = src.duplicate();
        try {
            try { dup.selection.deselect(); } catch (eD) { }
            if (dup.mode !== DocumentMode.RGB) dup.changeMode(ChangeMode.RGB);

            var hasVisible = false, i;
            for (i = 0; i < dup.layers.length; i++) {
                if (dup.layers[i].visible) { hasVisible = true; break; }
            }
            if (dup.layers.length > 1) {
                if (hasVisible) {
                    _pickVisibleActive(dup);
                    try { dup.mergeVisibleLayers(); } catch (e1) { try { dup.flatten(); } catch (e2) { } }
                } else {
                    try { dup.flatten(); } catch (e3) { }
                }
            }

            var f = new File(outPath);
            try { f.parent.create(); } catch (e5) { }
            var opt = new PNGSaveOptions();
            opt.interlaced = false;
            dup.saveAs(f, opt, true);

            var out = _docSize(dup);
            dup.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = src;
            return _json({ ok: 1, path: String(f.fsName), w: out.w, h: out.h });
        } catch (e) {
            try { dup.close(SaveOptions.DONOTSAVECHANGES); } catch (e6) { }
            try { app.activeDocument = src; } catch (e7) { }
            return 'ERR:' + e.message;
        }
    });
}

// 打开 PNG → 复制图层到目标文档 → 关掉 PNG；返回 { layer, sw, sh }
// fitW/fitH：分层模型输出面积会吸附到 512²/1024²/2048² 档，尺寸常与文档不一致；
// 先在打开的临时文档里缩放回文档像素尺寸再复制（PS 居中粘贴后刚好覆盖整幅画布）
function _importLayer(doc, file, name, fitW, fitH) {
    var md = app.open(file);
    var l = null, sw = 0, sh = 0, ms;
    try {
        ms = _docSize(md);
        sw = ms.w; sh = ms.h;
        if (fitW && fitH && (sw !== fitW || sh !== fitH)) {
            md.resizeImage(UnitValue(fitW, 'px'), UnitValue(fitH, 'px'), md.resolution, ResampleMethod.BICUBICSHARPER);
        }
        l = md.activeLayer.duplicate(doc, ElementPlacement.PLACEATBEGINNING);
    } finally {
        try { md.close(SaveOptions.DONOTSAVECHANGES); } catch (eC) { }
    }
    if (!l) throw new Error('没有可置入的图层: ' + name);
    app.activeDocument = doc;
    doc.activeLayer = l;
    // RGB 无 alpha 的 PNG 打开是背景层，不解锁会导致后续移动/选区报错
    try { l.isBackgroundLayer = false; } catch (eB) { }
    l.name = name;
    return { layer: l, sw: sw, sh: sh };
}

// ---------- 分层结果入组 ----------
// payload: {group:"Ming分层_…", docW, docH, layers:[{path,name}]}，layers 自下而上（背景在前、最前最后）
// 任一层失败整组回滚，不留半套图层；尺寸与文档不符的层会先缩放到 docW×docH 再入组
function placeGroup(payloadJson) {
    return _wrap(function () {
        if (app.documents.length === 0) return _json({ ok: 0, msg: '没有打开的文档' });
        var doc = app.activeDocument;
        var p = null, i, spec, ln, f, l, errs = [], names = [], fits = [], fitW, fitH, res;
        try { p = eval('(' + payloadJson + ')'); } catch (e0) { p = null; }
        if (!p || !p.layers || !p.layers.length) return _json({ ok: 0, msg: '没有图层清单' });
        fitW = Math.round(Number(p.docW) || _docSize(doc).w);
        fitH = Math.round(Number(p.docH) || _docSize(doc).h);

        var grp = doc.layerSets.add();
        grp.name = String(p.group || 'Ming分层');
        for (i = 0; i < p.layers.length; i++) {
            spec = p.layers[i];
            ln = String(spec.name || ('图层 ' + (i + 1)));
            f = new File(spec.path);
            if (!f.exists) { errs.push(ln + ': 文件不存在'); continue; }
            try {
                res = _importLayer(doc, f, ln, fitW, fitH);
                l = res.layer;
                if (res.sw !== fitW || res.sh !== fitH) fits.push(res.sw + 'x' + res.sh);
                l.move(grp, ElementPlacement.INSIDE);
                names.push(ln);
            } catch (eL) { errs.push(ln + ': ' + eL.message); }
        }
        if (errs.length || !names.length) {
            try { grp.remove(); } catch (eR) { }
            return _json({ ok: 0, msg: '有图层置入失败，整组已回滚', errors: errs.join('；') });
        }
        grp.visible = true;
        try { doc.activeLayer = grp; } catch (eA) { }
        return _json({ ok: 1, n: names.length, group: grp.name, layers: names.join(' | '),
            fit: fits.length ? (fits[0] + '→' + fitW + 'x' + fitH) : '', errors: '' });
    });
}

// ---------- 单张回填（改图 / 文生图）----------
// payload: {path, name}
function placeSingle(payloadJson) {
    return _wrap(function () {
        if (app.documents.length === 0) return _json({ ok: 0, msg: '没有打开的文档' });
        var doc = app.activeDocument;
        var p = null, f, l;
        try { p = eval('(' + payloadJson + ')'); } catch (e0) { p = null; }
        if (!p || !p.path) return _json({ ok: 0, msg: '缺少图片路径' });
        f = new File(p.path);
        if (!f.exists) return _json({ ok: 0, msg: '文件不存在: ' + p.path });
        try {
            l = _importLayer(doc, f, String(p.name || 'Ming回填')).layer;
            var b = l.bounds;
            return _json({
                ok: 1, layer: l.name,
                w: Math.round(b[2].as('px') - b[0].as('px')),
                h: Math.round(b[3].as('px') - b[1].as('px'))
            });
        } catch (eL) {
            return _json({ ok: 0, msg: '置入失败: ' + eL.message });
        }
    });
}
