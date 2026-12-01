/* Bootanim Maker - 界面与流程编排：取帧 -> 组装 bootanimation.zip -> 自校验 -> 出模块 zip */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var state = {
    file: null,
    files: [],
    mode: 'single',
    result: null,
    previewBitmaps: [],
    previewTimer: 0
  };

  /* 帧率与帧数的默认上限：两个「解除限制」复选框可各自放开 */
  var FPS_MAX = 60;              // 未勾选「解除帧率限制」时的 FPS 上限
  var FPS_RECOMMEND_MAX = 30;    // 推荐区间上限，超过即提示
  var FRAMES_MAX = 1800;         // 未勾选「解除帧数上限」时的帧数上限（= 60fps × 30 秒）

  /* 模块 zip 内部的放置路径 -> 手机上的实际生效路径（Magisk 逐个分区叠加） */
  var MOUNT_PATHS = {
    product: ['system/product/media/bootanimation.zip'],
    system: ['system/media/bootanimation.zip'],
    my_product: ['my_product/media/bootanimation.zip'],
    system_ext: ['system_ext/media/bootanimation.zip'],
    oem: ['oem/media/bootanimation.zip']
  };

  /* ---------- 工具 ---------- */

  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function log(text, cls) {
    var el = $('log');
    el.style.display = 'block';
    el.className = cls || '';
    el.textContent = text;
  }

  function progress(done, total) {
    var bar = $('bar');
    bar.style.display = 'block';
    $('barFill').style.width = Math.round((done / total) * 100) + '%';
  }

  /* 自行输入：用户填手机上的完整路径；模块内路径 = 去掉开头斜杠的同名路径
   * （Magisk 把模块根目录映射到 /，所以 /my_product/media/x 对应模块内 my_product/media/x） */
  function resolveCustomMount(raw) {
    var p = String(raw || '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+/, '');
    if (!p) return { error: '请填写完整路径，例如 /my_product/media/bootanimation.zip' };
    if (/(^|\/)\.\.(\/|$)/.test(p)) return { error: '路径里不能包含 ..' };
    if (/\s/.test(p)) return { error: '路径里不能有空格' };
    if (/\/$/.test(p)) p += 'bootanimation.zip';
    if (!/bootanimation\.zip$/i.test(p)) return { error: '路径必须以 bootanimation.zip 结尾' };
    if (p.split('/').length < 2) return { error: '请给出完整路径（至少两级，例如 /system/media/bootanimation.zip）' };
    return { modulePath: p };
  }

  /* ---------- 原尺寸摆放编辑器 ---------- */

  var place = {
    canvas: null, ctx: null, sample: null,
    naturalW: 0, naturalH: 0,
    x: 0, y: 0, w: 0, h: 0,
    lock: true, drag: null, loaded: false
  };

  function currentSource() {
    if (state.mode === 'images') {
      return state.files.length ? { kind: 'images', files: state.files } : null;
    }
    return state.file ? { kind: detectKind(state.file), blob: state.file } : null;
  }

  /* 取一帧静态样本用于摆放：图片序列取第一张、GIF 取首帧、视频定位到 0 秒 */
  async function stillForSource(source) {
    if (source.kind === 'images') return await createImageBitmap(source.files[0]);
    if (source.kind === 'gif') {
      if (typeof ImageDecoder === 'undefined') throw new Error('该浏览器不支持 ImageDecoder');
      var dec = new ImageDecoder({ data: await source.blob.arrayBuffer(), type: source.blob.type || 'image/gif' });
      await dec.tracks.ready;
      var r = await dec.decode({ frameIndex: 0 });
      var c = document.createElement('canvas');
      c.width = r.image.displayWidth;
      c.height = r.image.displayHeight;
      c.getContext('2d').drawImage(r.image, 0, 0);
      r.image.close();
      return c;
    }
    if (source.kind === 'video') {
      var url = URL.createObjectURL(source.blob);
      var video = document.createElement('video');
      video.preload = 'auto'; video.muted = true; video.playsInline = true; video.src = url;
      try {
        await new Promise(function (res, rej) {
          video.onloadedmetadata = function () { res(); };
          video.onerror = function () { rej(new Error('浏览器无法解码该视频')); };
        });
        await new Promise(function (res, rej) {
          var settled = false;
          function finish(err) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            video.onseeked = null;
            video.onloadeddata = null;
            if (err) rej(err); else res();
          }
          /* 已经在第 0 帧时浏览器可能不派发 seeked，用 loadeddata + 超时兜底 */
          var timer = setTimeout(function () { finish(new Error('读取首帧超时（视频 seek）')); }, 8000);
          video.onseeked = function () { finish(); };
          video.onloadeddata = function () { finish(); };
          video.onerror = function () { finish(new Error('浏览器无法解码该视频')); };
          try { video.currentTime = 0; } catch (err) { finish(); }
        });
        var c2 = document.createElement('canvas');
        c2.width = video.videoWidth || 1;
        c2.height = video.videoHeight || 1;
        c2.getContext('2d').drawImage(video, 0, 0);
        return c2;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    return null;
  }

  function syncPlaceWrap() {
    var fit = $('fit').value;
    $('placeWrap').style.display = 'block';
    var canvas = $('placeCanvas');
    var w = parseInt($('width').value, 10) || 1;
    var h = parseInt($('height').value, 10) || 1;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    place.canvas = canvas;
    place.ctx = canvas.getContext('2d');
    syncPlaceTip();
    syncPlaceInputsDisabled();
  }

  /* 标题随适配方式变化，说明这一屏看到的是什么 */
  function syncPlaceTip() {
    var tip = $('placeTip');
    if (!tip) return;
    var fit = $('fit').value;
    tip.textContent = fit === 'native'
      ? '摆放编辑器（拖动画面移动，拖右下角蓝色方块缩放；也可以直接填右边数值）'
      : fit === 'cover'
        ? '预览：铺满裁切（等比放大到铺满屏幕，超出部分被裁掉；位置/尺寸由该方式自动计算）'
        : '预览：完整显示（等比缩到整幅可见，多余部分补黑边；位置/尺寸由该方式自动计算）';
  }

  /* 非「原尺寸显示」时，摆放数值没有意义，置灰避免误解 */
  function syncPlaceInputsDisabled() {
    var disabled = $('fit').value !== 'native';
    ['placeScale', 'placeW', 'placeH', 'placeX', 'placeY', 'placeReset'].forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = disabled;
    });
    var lock = $('placeLock');
    if (lock) lock.disabled = disabled;
  }

  function resetPlacement() {
    if (!place.canvas) return;
    place.w = place.naturalW || place.canvas.width;
    place.h = place.naturalH || place.canvas.height;
    place.x = Math.round((place.canvas.width - place.w) / 2);
    place.y = Math.round((place.canvas.height - place.h) / 2);
    syncPlaceInputs();
    updatePlacementReadout();
    renderPlacement();
  }

  function renderPlacement() {
    if (!place.canvas || !place.ctx) return;
    var ctx = place.ctx, W = place.canvas.width, H = place.canvas.height;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    if (!place.sample) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    var fit = $('fit').value;
    if (fit !== 'native') {
      /* 与 frames.js 的 drawFrame 相同的算法：cover = max 缩放居中裁切，contain = min 缩放居中留黑边 */
      var sw = place.naturalW || W;
      var sh = place.naturalH || H;
      var scale = fit === 'contain' ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
      var dw = sw * scale;
      var dh = sh * scale;
      ctx.drawImage(place.sample, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return;
    }

    ctx.drawImage(place.sample, place.x, place.y, place.w, place.h);
    var lw = Math.max(2, Math.round(W / 300));
    ctx.strokeStyle = '#5b8cff';
    ctx.lineWidth = lw;
    ctx.strokeRect(place.x, place.y, place.w, place.h);
    var hs = handleSize();
    ctx.fillStyle = '#5b8cff';
    ctx.fillRect(place.x + place.w - hs / 2, place.y + place.h - hs / 2, hs, hs);
  }

  function handleSize() {
    return Math.max(10, Math.round((place.canvas ? place.canvas.width : 720) / 48));
  }

  function updatePlacementReadout() {
    var el = $('placeInfo');
    var canvasText = place.canvas ? ('画布 ' + place.canvas.width + '×' + place.canvas.height + '　') : '';
    if (!place.loaded || !place.sample) {
      el.textContent = canvasText + '选择素材后这里会显示首帧';
      return;
    }
    var fit = $('fit').value;
    var sw = place.naturalW, sh = place.naturalH;
    if (fit !== 'native') {
      var W = place.canvas.width, H = place.canvas.height;
      var scale = fit === 'contain' ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
      var dw = Math.round(sw * scale), dh = Math.round(sh * scale);
      var cutX = Math.max(0, Math.round((dw - W) / 2));
      var cutY = Math.max(0, Math.round((dh - H) / 2));
      var barX = Math.max(0, Math.round((W - dw) / 2));
      var barY = Math.max(0, Math.round((H - dh) / 2));
      el.textContent = canvasText + '原始 ' + sw + '×' + sh +
        '　缩放 ' + (Math.round(scale * 1000) / 10) + '%　绘制 ' + dw + '×' + dh +
        (fit === 'cover'
          ? '　裁掉：左右各 ' + cutX + 'px、上下各 ' + cutY + 'px'
          : '　黑边：左右各 ' + barX + 'px、上下各 ' + barY + 'px');
      return;
    }
    var pct = sw ? Math.round((place.w / sw) * 1000) / 10 : 0;
    el.textContent = canvasText + '原始 ' + sw + '×' + sh +
      '　缩放 ' + pct + '%　绘制 ' + place.w + '×' + place.h +
      '　位置 (' + place.x + ', ' + place.y + ')' +
      (place.lock ? '　已锁定宽高比' : '　自由宽高');
  }

  /* 数值输入框 <-> 画布 双向联动；except 为正在输入的那个框，避免回写打断输入 */
  function syncPlaceInputs(except) {
    if (!place.loaded) return;
    var pct = place.naturalW ? Math.round((place.w / place.naturalW) * 1000) / 10 : 0;
    var pairs = [
      ['placeScale', pct], ['placeX', place.x], ['placeY', place.y],
      ['placeW', place.w], ['placeH', place.h]
    ];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] !== except) $(pairs[i][0]).value = pairs[i][1];
    }
  }

  function placeInputChanged(id) {
    if (!place.loaded) { syncPlaceInputs(id); return; }
    var natW = place.naturalW || place.w;
    var natH = place.naturalH || place.h;
    var v = parseFloat($(id).value);
    if (!isFinite(v)) { syncPlaceInputs(id); return; }

    if (id === 'placeScale') {
      if (v <= 0) { syncPlaceInputs(id); return; }
      place.w = Math.max(8, Math.round(natW * v / 100));
      place.h = Math.max(8, Math.round(place.w * natH / natW));
    } else if (id === 'placeW') {
      if (v < 8) { syncPlaceInputs(id); return; }
      place.w = Math.round(v);
      if (place.lock) place.h = Math.max(8, Math.round(place.w * natH / natW));
    } else if (id === 'placeH') {
      if (v < 8) { syncPlaceInputs(id); return; }
      place.h = Math.round(v);
      if (place.lock) place.w = Math.max(8, Math.round(place.h * natW / natH));
    } else if (id === 'placeX') {
      place.x = Math.round(v);
    } else if (id === 'placeY') {
      place.y = Math.round(v);
    }
    syncPlaceInputs(id);
    updatePlacementReadout();
    renderPlacement();
  }

  function placePoint(e) {
    var r = place.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * place.canvas.width / r.width,
      y: (e.clientY - r.top) * place.canvas.height / r.height
    };
  }

  function onPlaceDown(e) {
    if ($('fit').value !== 'native') return;   // 这两种适配方式由上方选项自动计算
    if (!place.loaded || !place.sample) return;
    var p = placePoint(e);
    var hs = handleSize();
    var onHandle = Math.abs(p.x - (place.x + place.w)) <= hs && Math.abs(p.y - (place.y + place.h)) <= hs;
    var inBody = p.x >= place.x && p.x <= place.x + place.w && p.y >= place.y && p.y <= place.y + place.h;
    if (!onHandle && !inBody) return;
    place.drag = {
      mode: onHandle ? 'resize' : 'move',
      start: p,
      orig: { x: place.x, y: place.y, w: place.w, h: place.h }
    };
    try { place.canvas.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有真实指针，忽略 */ }
    e.preventDefault();
  }

  function onPlaceMove(e) {
    if (!place.drag) return;
    var p = placePoint(e);
    var dx = p.x - place.drag.start.x;
    var dy = p.y - place.drag.start.y;
    if (place.drag.mode === 'move') {
      place.x = Math.round(place.drag.orig.x + dx);
      place.y = Math.round(place.drag.orig.y + dy);
    } else {
      var w = Math.max(8, Math.round(place.drag.orig.w + dx));
      var h = Math.max(8, Math.round(place.drag.orig.h + dy));
      if (place.lock && place.naturalW > 0 && place.naturalH > 0) {
        h = Math.max(8, Math.round(w * place.naturalH / place.naturalW));
      }
      place.w = w;
      place.h = h;
    }
    syncPlaceInputs();
    updatePlacementReadout();
    renderPlacement();
    e.preventDefault();
  }

  function onPlaceUp(e) {
    if (!place.drag) return;
    place.drag = null;
    try { place.canvas.releasePointerCapture(e.pointerId); } catch (err) { /* 已释放 */ }
  }

  async function refreshPlacementSample() {
    syncPlaceWrap();
    var src = currentSource();
    if (!src) {
      place.loaded = false;
      place.sample = null;
      $('placeInfo').textContent = '选择素材后这里会显示首帧，可拖动摆放';
      renderPlacement();
      return;
    }
    try {
      var still = await stillForSource(src);
      if (!still) {
        place.loaded = false;
        place.sample = null;
        $('placeInfo').textContent = '合成自检动画本身就是屏幕尺寸，无需摆放';
        renderPlacement();
        return;
      }
      place.sample = still;
      place.naturalW = still.width || still.naturalWidth;
      place.naturalH = still.height || still.naturalHeight;
      place.loaded = true;
      resetPlacement();
    } catch (err) {
      place.loaded = false;
      place.sample = null;
      $('placeInfo').textContent = '无法读取预览帧：' + (err && err.message ? err.message : err);
      renderPlacement();
    }
  }

  function readSettings() {
    var s = {
      w: parseInt($('width').value, 10),
      h: parseInt($('height').value, 10),
      fps: parseInt($('fps').value, 10),
      fpsUnlocked: $('fpsUnlock').checked,
      framesUnlocked: $('framesUnlock').checked,
      mime: $('format').value,
      quality: $('format').value === 'image/jpeg' ? 0.92 : undefined,
      fit: $('fit').value,
      partType: $('partType').value === 'c' ? 'c' : 'p',
      loopCount: parseInt($('loopCount').value, 10),
      pause: parseInt($('pause').value, 10),
      progress: $('descProgress').checked,
    };
    var mountSel = $('mountPath').value;
    if (mountSel === 'custom') {
      var resolved = resolveCustomMount($('mountPathCustom').value);
      if (resolved.error) throw new Error(resolved.error);
      s.mount = 'custom';
      s.mountPaths = [resolved.modulePath];
    } else {
      s.mount = MOUNT_PATHS[mountSel] ? mountSel : 'product';
      s.mountPaths = MOUNT_PATHS[s.mount];
    }
    if (!(s.w >= 16 && s.w <= 4320) || !(s.h >= 16 && s.h <= 4320)) throw new Error('分辨率需在 16–4320 之间');
    if (!(s.fps >= 1)) throw new Error('FPS 必须是 ≥ 1 的整数');
    if (!s.fpsUnlocked && s.fps > FPS_MAX) {
      throw new Error('FPS 上限为 ' + FPS_MAX + '；确实需要更高，请勾选「解除帧率限制」');
    }
    if (!(s.loopCount >= 0 && s.loopCount <= 9999)) throw new Error('播放遍数需在 0–9999 之间');
    if (!(s.pause >= 0 && s.pause <= 999)) throw new Error('循环间停顿需在 0–999 之间');
    if (s.fit === 'native' && place.loaded) {
      s.transform = { x: place.x, y: place.y, w: place.w, h: place.h };
    }

    /* module.prop 的字段：直接决定 Magisk / KernelSU 里显示的模块身份 */
    var mod = {
      id: ($('modId').value || '').trim(),
      name: ($('modName').value || '').trim(),
      version: ($('modVersion').value || '').trim(),
      versionCode: parseInt($('modVersionCode').value, 10),
      author: ($('modAuthor').value || '').trim(),
      description: ($('modDesc').value || '').trim()
    };
    if (!/^[a-z][a-z0-9._-]{0,63}$/.test(mod.id)) {
      throw new Error('模块 ID 需以小写字母开头，只能含小写字母 / 数字 / . _ -，最长 64 位（当前：' +
        (mod.id || '空') + '）');
    }
    if (!mod.name) throw new Error('模块显示名称不能为空');
    if (!mod.version) throw new Error('版本号不能为空');
    if (!(mod.versionCode >= 1 && mod.versionCode <= 2147483647)) {
      throw new Error('versionCode 需为 1–2147483647 的整数');
    }
    s.module = mod;
    return s;
  }

  /* ---------- 组装 ---------- */

  function descText(s) {
    return s.w + ' ' + s.h + ' ' + s.fps + (s.progress ? ' 1' : '') + '\r\n' +
      s.partType + ' ' + s.loopCount + ' ' + s.pause + ' part0\r\n';
  }

  function frameName(index, ext) {
    return 'part0/frame_' + String(index).padStart(5, '0') + '.' + ext;
  }

  async function buildBootZip(frames, s) {
    var ext = s.mime === 'image/jpeg' ? 'jpg' : 'png';
    var entries = [
      { name: 'desc.txt', data: new TextEncoder().encode(descText(s)) },
      { name: 'part0/', data: new Uint8Array(0), isDir: true }
    ];
    for (var i = 0; i < frames.length; i++) {
      entries.push({ name: frameName(i + 1, ext), blob: frames[i] });
    }
    var z = await BootanimZip.zipStore(entries);
    return { blob: new Blob(z.parts, { type: 'application/zip' }), size: z.size, frameCount: frames.length, ext: ext };
  }

  /* 描述留空时自动生成（带上帧数/分辨率/挂载路径，方便在手机上认出这份动画） */
  function resolvedDescription(s, frameCount) {
    var custom = s.module && s.module.description ? s.module.description : '';
    if (custom) return custom.replace(/\s*\r?\n\s*/g, ' ');
    var frames = (frameCount === undefined || frameCount === null) ? '…' : frameCount;
    var mountText = '/' + s.mountPaths[0].replace(/\/bootanimation\.zip$/, '');
    return '由 Bootanim Maker Web 生成：' + frames + ' 帧 ' + s.w + 'x' + s.h + ' ' + s.fps +
      'fps 启动动画，覆盖 ' + mountText;
  }

  function modulePropText(s, frameCount) {
    var m = s.module;
    return [
      'id=' + m.id,
      'name=' + m.name,
      'version=' + m.version,
      'versionCode=' + m.versionCode,
      'author=' + m.author,
      'description=' + resolvedDescription(s, frameCount)
    ].join('\n') + '\n';
  }

  async function buildModuleZip(bootBlob, s, frameCount) {
    var files = window.BOOTANIM_MODULE_FILES || {};
    var entries = [];
    for (var name in files) {
      if (Object.prototype.hasOwnProperty.call(files, name)) {
        entries.push({ name: name, data: b64ToBytes(files[name]) });
      }
    }
    entries.push({ name: 'module.prop', data: new TextEncoder().encode(modulePropText(s, frameCount)) });
    s.mountPaths.forEach(function (p) { entries.push({ name: p, blob: bootBlob }); });
    var z = await BootanimZip.zipStore(entries);
    return { blob: new Blob(z.parts, { type: 'application/zip' }), size: z.size };
  }

  /* ---------- 主流程 ---------- */

  async function runBuild(source, s) {
    var started = Date.now();
    var frames = null, frameCount = 0;
    var ext = s.mime === 'image/jpeg' ? 'jpg' : 'png';

    /* 全部在浏览器内取帧：GIF 走 ImageDecoder，视频走 <video> 逐帧 seek，图片序列走 createImageBitmap */
    var opts = {
      w: s.w, h: s.h, fps: s.fps, mime: s.mime, quality: s.quality, fit: s.fit, transform: s.transform,
      maxFrames: s.framesUnlocked ? Infinity : FRAMES_MAX,
      onProgress: function (d, t) { progress(d, t); }
    };
    var extracted;
    if (source.kind === 'gif') extracted = await BootanimFrames.extractGif(source.blob, opts);
    else if (source.kind === 'video') extracted = await BootanimFrames.extractVideo(source.blob, opts);
    else if (source.kind === 'images') extracted = await BootanimFrames.extractImages(source.files, opts);
    else extracted = await BootanimFrames.extractSynthetic(opts);
    frames = extracted.frames;
    ext = extracted.ext;
    var built = await buildBootZip(frames, s);
    var bootBlob = built.blob;
    frameCount = built.frameCount;

    var bootVerified = await BootanimZip.verify(bootBlob, {
      descBytes: new TextEncoder().encode(descText(s)),
      frameCount: frameCount,
      frameRegex: new RegExp('^part0/frame_\\d{5}\\.' + ext + '$')
    });
    var mod = await buildModuleZip(bootBlob, s, frameCount);
    var moduleVerified = await BootanimZip.verify(mod.blob, {});
    var mountEntries = s.mountPaths;
    var missing = mountEntries.filter(function (p) {
      return !(moduleVerified.entries || []).some(function (e) { return e.name === p; });
    });
    if (missing.length) {
      moduleVerified.problems.push('模块 zip 里缺少 ' + missing.join(', '));
      moduleVerified.ok = false;
    }

    return {
      report: {
        frameCount: frameCount, ext: ext, w: s.w, h: s.h, fps: s.fps, fit: s.fit,
        transform: s.transform || null,
        moduleFileName: moduleZipFileName(s),
        bootSize: bootBlob.size, moduleSize: mod.size, mount: mountEntries,
        bootVerified: bootVerified, moduleVerified: moduleVerified,
        seconds: (Date.now() - started) / 1000
      },
      bootBlob: bootBlob, moduleBlob: mod.blob,
      frameCount: frameCount, fps: s.fps, w: s.w, h: s.h, frames: frames
    };
  }

  function reportText(r) {
    var lines = [
      '取帧方式: 浏览器内解码',
      '输出: ' + r.w + '×' + r.h + ' @ ' + r.fps + 'fps，适配方式: ' +
        ({ native: '原尺寸显示', cover: '铺满裁切', contain: '完整显示' }[r.fit] || r.fit) +
        (r.fit === 'native' && r.transform
          ? '（位置 ' + r.transform.x + ',' + r.transform.y + '　尺寸 ' + r.transform.w + '×' + r.transform.h + '）'
          : ''),
      '帧数: ' + r.frameCount + '  (' + r.ext + ')',
      'bootanimation.zip: ' + fmtBytes(r.bootSize),
      '结构自检: ' + (r.bootVerified && r.bootVerified.ok ? '通过（全部 STORE + desc.txt 逐字节一致）'
        : '失败 -> ' + ((r.bootVerified && r.bootVerified.problems) || []).join('; '))
    ];
    if (r.moduleSize) lines.push('模块 zip: ' + fmtBytes(r.moduleSize) + '，自检: ' +
      (r.moduleVerified && r.moduleVerified.ok ? '通过' : '失败'));
    if (r.mount && r.mount.length) {
      lines.push('模块覆盖路径: ' + r.mount.map(function (p) {
        return '/' + p.replace(/\/bootanimation\.zip$/, '');
      }).join('  ·  '));
    }
    lines.push('耗时: ' + r.seconds.toFixed(2) + ' s');
    return lines.join('\n');
  }

  /* ---------- 预览 ---------- */

  function stopPreview() {
    if (state.previewTimer) clearInterval(state.previewTimer);
    state.previewTimer = 0;
    state.previewBitmaps.forEach(function (b) { if (b.close) b.close(); });
    state.previewBitmaps = [];
  }

  /* ---------- 预览内存策略：只有一条线 900MB ----------
   * 1) 原分辨率 + 全部帧 ≤ 900MB → 原样播放（与成品完全一致）
   * 2) 否则先降分辨率（不低于原分辨率 50%），仍播全部帧，内存压到 ≤900MB
   * 3) 若降到 50% 仍超 900MB      → 在此基础上等间隔抽样，最终 ≤900MB
   * 抽样/降分辨率只影响预览观感，成品 zip 始终包含全部帧与原始分辨率。 */
  var PREVIEW_HARD_CAP = 900 * 1024 * 1024;
  var PREVIEW_MIN_SCALE = 0.5;
  var BYTES_PER_PIXEL = 4;

  /* 纯函数：给出预览该怎么播（可单独测） */
  function planPreview(total, w, h) {
    var fullBytes = total * w * h * BYTES_PER_PIXEL;
    var scale = 1;
    if (fullBytes > PREVIEW_HARD_CAP) {
      /* 先尽量用"降分辨率"解决：取能让全部帧都装进 700MB 的那个缩放 */
      var needScale = Math.sqrt(PREVIEW_HARD_CAP / fullBytes) * 0.999;   // 0.999 抵消像素取整，避免差一帧就抽样
      if (needScale >= PREVIEW_MIN_SCALE) {
        scale = needScale;                  // fullBytes > 上限时 needScale 必然 < 1
      } else {
        scale = PREVIEW_MIN_SCALE;          // 分辨率已到下限，只能抽样
      }
    }
    var tw = Math.max(1, Math.floor(w * scale));   // 向下取整：宁可小 1px 也不越过内存上限
    var th = Math.max(1, Math.floor(h * scale));
    var perFrameBytes = tw * th * BYTES_PER_PIXEL;
    var maxFrames = Math.max(1, Math.floor(PREVIEW_HARD_CAP / perFrameBytes));
    var shown = Math.min(total, maxFrames);
    return {
      total: total, origW: w, origH: h, scale: scale, tw: tw, th: th, shown: shown,
      sampled: shown < total, bytes: shown * perFrameBytes,
      downscaled: scale < 1,
      /* 档位只按"实际做了什么"判定：没降分辨率也没抽样就是 1 档（与成品一致） */
      tier: scale === 1 && shown === total ? 1 : (shown === total ? 2 : 3)
    };
  }

  /* 预览标签文案：降级必须写明具体数值，未降级要说明"与成品完全一致" */
  function previewLabelText(plan, fps, durationSec) {
    var mem = Math.round(plan.bytes / (1024 * 1024));
    var secs = durationSec.toFixed(2);
    if (plan.tier === 1) {
      return '预览：与成品完全一致（原分辨率 ' + plan.origW + '×' + plan.origH +
        ' · 全部 ' + plan.total + ' 帧 · ' + fps + 'fps · ' + secs + ' 秒 · 内存约 ' + mem + ' MB）';
    }
    var why = [];
    var pct = Math.round(plan.scale * 1000) / 10;
    why.push('分辨率 ' + plan.origW + '×' + plan.origH + ' → ' + plan.tw + '×' + plan.th +
      '（原画质 ' + pct + '%）');
    if (plan.sampled) {
      why.push('抽样播放 ' + plan.shown + ' / ' + plan.total + ' 帧（仍覆盖完整 ' + secs + ' 秒）');
    } else {
      why.push('全部 ' + plan.total + ' 帧照常播放');
    }
    why.push('内存约 ' + mem + ' MB');
    return '预览已降级：' + why.join(' · ') +
      ' —— 成品不受影响（' + plan.origW + '×' + plan.origH + ' · ' + plan.total + ' 帧齐全）';
  }

  async function startPreview(frames, fps, w, h) {
    var wrap = $('previewWrap');
    if (!frames || !frames.length || typeof createImageBitmap === 'undefined') { wrap.style.display = 'none'; return; }
    stopPreview();

    var total = frames.length;
    var durationSec = total / fps;
    var plan = planPreview(total, w, h);

    /* 超出预算时"均匀抽样"而不是砍掉尾巴：覆盖整段时长 */
    var indices = [];
    for (var i = 0; i < plan.shown; i++) {
      indices.push(plan.shown === total ? i : Math.floor(i * total / plan.shown));
    }

    var canvas = $('preview');
    canvas.width = plan.tw;
    canvas.height = plan.th;
    var ctx = canvas.getContext('2d');

    try {
      for (var j = 0; j < indices.length; j++) {
        state.previewBitmaps.push(await createImageBitmap(frames[indices[j]], {
          resizeWidth: plan.tw, resizeHeight: plan.th, resizeQuality: 'high'
        }));
      }
    } catch (err) {
      console.log('PREVIEW_DECODE_FAIL ' + (err && err.message ? err.message : err));
      stopPreview();
      if ($('previewLabel')) $('previewLabel').textContent = '预览不可用（解码失败）——不影响成品';
      wrap.style.display = 'block';
      return;
    }

    wrap.style.display = 'block';
    ctx.drawImage(state.previewBitmaps[0], 0, 0, plan.tw, plan.th);   // 先把首帧画出来

    /* 抽样后按 "张数 / 总时长" 播放，预览时长与原动画一致（不截断） */
    var previewFps = state.previewBitmaps.length / durationSec;
    var label = $('previewLabel');
    if (label) {
      label.textContent = previewLabelText(plan, fps, durationSec);
      label.className = plan.tier === 1 ? '' : 'warn';
    }
    console.log('PREVIEW ' + JSON.stringify({
      total: total, shown: plan.shown, sourceFps: fps,
      previewFps: Math.round(previewFps * 100) / 100, sampled: plan.sampled,
      canvas: [plan.tw, plan.th], scale: Math.round(plan.scale * 1000) / 1000,
      tier: plan.tier, memMB: Math.round(plan.bytes / (1024 * 1024)), identical: plan.tier === 1,
      durationSec: Math.round(durationSec * 100) / 100
    }));

    var start = performance.now();
    // 用 setInterval 而不是 rAF：被遮挡/后台标签页里 rAF 会被节流到不触发
    state.previewTimer = setInterval(function () {
      var idx = Math.floor((performance.now() - start) / 1000 * previewFps) % state.previewBitmaps.length;
      ctx.drawImage(state.previewBitmaps[idx], 0, 0, plan.tw, plan.th);
    }, Math.max(1000 / previewFps / 2, 16));
  }

  /* ---------- 下载 ---------- */

  function download(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 10000);
  }

  /* 文件名里不能出现 \ / : * ? " < > |，其余（含中文、空格）都可以保留 */
  function safeFileNamePart(text) {
    return String(text || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  }

  /* 模块包命名：<模块显示名称>_<版本号>_<宽>x<高>_<fps>fps.zip */
  function moduleZipFileName(s) {
    var parts = [
      safeFileNamePart(s.module && s.module.name) || 'module',
      safeFileNamePart(s.module && s.module.version),
      s.w + 'x' + s.h,
      s.fps + 'fps'
    ].filter(function (p) { return p; });
    return parts.join('_') + '.zip';
  }

  /* ---------- 交互 ---------- */

  function setFile(file) {
    state.file = file;
    $('fileName').textContent = file
      ? file.name + '  ·  ' + fmtBytes(file.size) + '  ·  ' + (file.type || '未知类型')
      : '未选择文件';
    refreshPlacementSample();
  }

  function detectKind(file) {
    var t = (file.type || '').toLowerCase();
    var n = (file.name || '').toLowerCase();
    if (t === 'image/gif' || /\.gif$/.test(n)) return 'gif';
    if (IMAGE_TYPES.indexOf(t) >= 0 || /\.(png|jpe?g|webp|bmp|avif)$/.test(n)) return 'image';
    return 'video';
  }

  var IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/avif', 'image/gif'];
  function isImage(file) {
    var t = (file.type || '').toLowerCase();
    var n = (file.name || '').toLowerCase();
    if (IMAGE_TYPES.indexOf(t) >= 0) return true;
    /* 有些系统给不出 MIME，退回看扩展名 */
    return /\.(png|jpe?g|webp|bmp|avif|gif)$/.test(n);
  }

  /* 文件名自然排序：00/01/02、1/2/10、frame_9/frame_10 都能得到符合直觉的顺序 */
  function naturalCompare(a, b) {
    var ax = String(a).toLowerCase().match(/(\d+|\D+)/g) || [];
    var bx = String(b).toLowerCase().match(/(\d+|\D+)/g) || [];
    var n = Math.min(ax.length, bx.length);
    for (var i = 0; i < n; i++) {
      var aNum = /^\d/.test(ax[i]), bNum = /^\d/.test(bx[i]);
      if (aNum && bNum) {
        var d = parseInt(ax[i], 10) - parseInt(bx[i], 10);
        if (d !== 0) return d;
      } else if (ax[i] !== bx[i]) {
        return ax[i] < bx[i] ? -1 : 1;
      }
    }
    return ax.length - bx.length;
  }

  function fileKey(f) {
    return f.webkitRelativePath || f.name || '';
  }

  function sortImages(files) {
    return files.slice().sort(function (a, b) { return naturalCompare(fileKey(a), fileKey(b)); });
  }

  function numericWidths(files) {
    var widths = {};
    files.forEach(function (f) {
      var m = (f.name || '').match(/(\d+)\.\w+$/);
      if (m) widths[m[1].length] = true;
    });
    return Object.keys(widths);
  }

  function setFiles(list) {
    var images = sortImages(Array.prototype.filter.call(list, isImage));
    var skipped = list.length - images.length;
    state.files = images;
    if (!images.length) {
      $('fileName').textContent = list.length
        ? '选中的 ' + list.length + ' 个文件里没有可用图片（支持 PNG / JPG / WebP / BMP / AVIF / GIF）'
        : '未选择文件';
      return;
    }
    var head = images[0].name, tail = images[images.length - 1].name;
    var total = images.reduce(function (n, f) { return n + f.size; }, 0);
    var text = '共 ' + images.length + ' 张 · ' + fmtBytes(total) +
      ' · 顺序：' + head + ' → ' + tail;
    if (skipped > 0) text += '（已忽略 ' + skipped + ' 个非图片文件）';
    var widths = numericWidths(images);
    if (widths.length > 1) {
      text += '\n⚠ 文件名数字位数不一致（' + widths.map(function (w) { return w + ' 位'; }).join(' / ') +
        '）：顺序已按自然排序处理，请核对上面的首末张是否符合预期。';
    }
    $('fileName').textContent = text;
    refreshPlacementSample();
  }

  async function doBuild() {
    if (state.mode === 'images') {
      if (!state.files.length) {
        log('请先选择图片（多张一起选中，或把整个文件夹里的图片一次拖进来）。', 'status-err');
        return;
      }
      await execute({ kind: 'images', files: state.files, name: state.files.length + ' 张图片' });
      return;
    }
    if (!state.file) { log('请先选择 GIF 或视频文件（或点「用合成动画自检」）。', 'status-err'); return; }
    var kind = detectKind(state.file);
    if (kind === 'image') {
      log('这是静态图片：把「素材类型」切到「图片序列」再生成（单张图片 = 单帧动画）。', 'status-err');
      return;
    }
    await execute({ kind: kind, blob: state.file, name: state.file.name });
  }

  async function execute(source) {
    var s;
    try { s = readSettings(); } catch (e) { log(e.message, 'status-err'); return; }
    var btn = $('buildBtn');
    btn.disabled = true;
    btn.textContent = '处理中…';
    $('out').style.display = 'none';
    progress(0, 1);
    log('开始处理：' + s.w + '×' + s.h + ' @ ' + s.fps + 'fps…');
    try {
      var res = await runBuild(source, s);
      state.result = res;
      log(reportText(res.report), res.report.bootVerified && res.report.bootVerified.ok ? 'ok' : 'err');
      $('out').style.display = 'block';
      $('dlBoot').onclick = function () { download(res.bootBlob, 'bootanimation.zip'); };
      var moduleFileName = moduleZipFileName(s);
      $('dlModule').onclick = res.moduleBlob
        ? function () { download(res.moduleBlob, moduleFileName); }
        : null;
      $('dlModule').textContent = '下载模块 zip（' + moduleFileName + '）';
      $('dlModule').disabled = !res.moduleBlob;
      if (res.frames) await startPreview(res.frames, s.fps, s.w, s.h);
      else $('previewWrap').style.display = 'none';
      return res;
    } catch (e) {
      log('失败：' + (e && e.message ? e.message : e), 'status-err');
      throw e;
    } finally {
      btn.disabled = false;
      btn.textContent = '生成启动动画';
      $('bar').style.display = 'none';
    }
  }

  function syncPreset() {
    var v = $('preset').value;
    if (v === 'custom') return;
    var parts = v.split('x');
    $('width').value = parts[0];
    $('height').value = parts[1];
    /* 关键：分辨率变了，摆放画布必须跟着换尺寸，
     * 否则编辑器按旧画布显示、生成按新画布绘制，同一个像素坐标看起来位置就不同了。 */
    syncPlaceWrap();
    updatePlacementReadout();
    renderPlacement();
  }

  function applyMode() {
    state.mode = $('sourceMode').value;
    var isSeq = state.mode === 'images';
    $('drop').textContent = isSeq
      ? '点这里选图片（按住 Ctrl / Shift 多选），或把一堆图片一起拖进来\n' +
        '支持：PNG · JPG / JPEG · WebP · BMP · AVIF · GIF（动图只取首帧）'
      : '点这里选文件，或把文件拖进来\n' +
        '支持：GIF（动图）· MP4（H.264 / AV1）· WebM（VP8 / VP9 / AV1）\n' +
        'MKV 视内部编码而定；H.265 / HEVC、MOV、Ogg 不支持';
    $('fileInput').accept = isSeq ? 'image/*' : 'image/gif,video/*';
    $('fileInput').multiple = isSeq;
    $('seqHint').style.display = isSeq ? 'block' : 'none';
    $('seqFpsHint').style.display = isSeq ? 'block' : 'none';
    $('pickDir').style.display = isSeq ? 'inline-block' : 'none';
    $('pickDir').onclick = function () { $('dirInput').click(); };
    $('fileInput').value = '';
    $('dirInput').value = '';
    state.file = null;
    state.files = [];
    $('fileName').textContent = '未选择文件';
    refreshPlacementSample();   // 清掉上一个素材的首帧，避免编辑器显示过期画面
  }

  function syncModulePreview() {
    var s;
    try {
      s = readSettings();
    } catch (err) {
      $('modPreview').textContent = '（待修正：' + err.message + '）';
      return;
    }
    $('modPreview').textContent = modulePropText(s);
  }

  function syncMountPicker() {
    var sel = $('mountPath').value;
    $('mountCustomWrap').style.display = sel === 'custom' ? 'block' : 'none';
    syncCustomMount();
  }

  function syncCustomMount() {
    var el = $('mountResolved');
    if ($('mountPath').value !== 'custom') { el.textContent = ''; el.className = 'hint'; return; }
    var r = resolveCustomMount($('mountPathCustom').value);
    if (r.error) {
      el.className = 'hint warn';
      el.textContent = '⚠ ' + r.error;
    } else {
      el.className = 'hint';
      el.textContent = '模块内路径：' + r.modulePath + '　→　手机上生效于 /' + r.modulePath;
    }
  }

  function syncDescPreview() {
    var w = $('width').value || 'W', h = $('height').value || 'H', fps = $('fps').value || 'FPS';
    var line1 = w + ' ' + h + ' ' + fps + ($('descProgress').checked ? ' 1' : '');
    var line2 = $('partType').value + ' ' + ($('loopCount').value || '0') + ' ' +
      ($('pause').value || '0') + ' part0';
    $('descPreview').textContent = line1 + '\n' + line2;
    var risky = $('partType').value === 'c' && String($('loopCount').value) === '0';
    $('descWarn').style.display = risky ? 'block' : 'none';
  }

  function syncFpsHint() {
    var fps = parseInt($('fps').value, 10);
    var unlocked = $('fpsUnlock').checked;
    var el = $('fpsHint');
    if (!isFinite(fps)) {
      el.className = 'hint';
      el.textContent = '推荐 10–30 FPS：安卓开机时序卡得紧，超过 30 FPS 容易卡顿或动画冻结。';
      return;
    }
    if (unlocked && fps > FPS_MAX) {
      el.className = 'hint warn';
      el.textContent = '⚠ 已解除帧率限制：' + fps + ' FPS 远超推荐值，安卓开机极易卡顿或冻结。';
    } else if (fps > FPS_RECOMMEND_MAX) {
      el.className = 'hint warn';
      el.textContent = '⚠ ' + fps + ' FPS 超过推荐上限 ' + FPS_RECOMMEND_MAX +
        '：安卓开机时序容易卡顿或动画冻结，推荐 10–30。';
    } else {
      el.className = 'hint';
      el.textContent = '推荐 10–30 FPS：安卓开机时序卡得紧，超过 30 FPS 容易卡顿或动画冻结。' +
        (unlocked ? '（已解除帧率限制，可填更高）' : '上限 ' + FPS_MAX + ' FPS。');
    }
  }

  /* 解除帧率限制时去掉输入框的 max，让浏览器不再拦 */
  function syncFpsInputLimits() {
    var input = $('fps');
    if ($('fpsUnlock').checked) input.removeAttribute('max');
    else input.max = String(FPS_MAX);
  }

  function syncFramesHint() {
    var el = $('framesHint');
    if (!el) return;
    if ($('framesUnlock').checked) {
      el.className = 'hint warn';
      el.textContent = '⚠ 已解除帧数上限：帧数 = 时长 × FPS 不再受限，内存、产物体积与刷机风险都会显著上升，' +
        '浏览器也可能崩溃。';
    } else {
      el.className = 'hint';
      el.textContent = '帧数上限 ' + FRAMES_MAX + '（= 60fps × 30 秒）；视频/GIF 的帧数 = 时长 × FPS。';
    }
  }

  function wire() {
    var drop = $('drop'), input = $('fileInput');
    drop.onclick = function () { input.click(); };
    input.onchange = function () {
      if (!input.files || !input.files.length) return;
      if (state.mode === 'images') setFiles(input.files);
      else setFile(input.files[0]);
    };
    $('dirInput').onchange = function () {
      if ($('dirInput').files && $('dirInput').files.length) setFiles($('dirInput').files);
    };
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('hover'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('hover'); });
    });
    drop.addEventListener('drop', function (e) {
      var list = e.dataTransfer && e.dataTransfer.files;
      if (!list || !list.length) return;
      if (state.mode === 'images') setFiles(list);
      else setFile(list[0]);
    });
    $('sourceMode').onchange = applyMode;
    $('preset').onchange = function () { syncPreset(); syncDescPreview(); syncModulePreview(); };
    $('width').oninput = $('height').oninput = function () {
      $('preset').value = 'custom';
      syncDescPreview();
      syncPlaceWrap();
      renderPlacement();
    };
    $('fps').oninput = function () { syncFpsHint(); syncDescPreview(); };
    $('fpsUnlock').onchange = function () { syncFpsInputLimits(); syncFpsHint(); };
    $('framesUnlock').onchange = syncFramesHint;
    $('partType').onchange = syncDescPreview;
    $('loopCount').oninput = $('pause').oninput = syncDescPreview;
    $('descProgress').onchange = syncDescPreview;
    $('mountPath').onchange = syncMountPicker;
    $('mountPathCustom').oninput = syncCustomMount;
    $('fit').onchange = function () { syncPlaceWrap(); refreshPlacementSample(); };
    $('placeLock').onchange = function () { place.lock = $('placeLock').checked; updatePlacementReadout(); };
    $('placeReset').onclick = function () { resetPlacement(); };
    ['placeScale', 'placeW', 'placeH', 'placeX', 'placeY'].forEach(function (id) {
      $(id).oninput = function () { placeInputChanged(id); };
    });
    ['modId', 'modName', 'modVersion', 'modVersionCode', 'modAuthor', 'modDesc'].forEach(function (id) {
      $(id).oninput = syncModulePreview;
    });
    var pc = $('placeCanvas');
    if (pc) {
      pc.addEventListener('pointerdown', onPlaceDown);
      pc.addEventListener('pointermove', onPlaceMove);
      pc.addEventListener('pointerup', onPlaceUp);
      pc.addEventListener('pointercancel', onPlaceUp);
    }
    $('buildBtn').onclick = function () { doBuild().catch(function () { /* execute 里已记日志 */ }); };
    $('smokeBtn').onclick = function () {
      execute({ kind: 'synthetic', blob: null, name: 'synthetic' }).catch(function () { /* execute 里已记日志 */ });
    };
    syncFpsInputLimits();
    syncFpsHint();
    syncFramesHint();
    syncDescPreview();
    syncMountPicker();
    syncModulePreview();
    applyMode();
    place.lock = $('placeLock').checked;
    syncPlaceWrap();
    refreshPlacementSample();
  }

  /* ---------- 自检入口（?selftest=synthetic） ----------
   * 只保留不依赖任何外部素材的自检：合成动画走完整管线（取帧 -> 打包 -> 自检 -> 模块 zip）。
   * 其余素材需要你手动选择，无法自动化。 */
  async function selfTest(kind) {
    if (kind !== 'synthetic' && kind !== 'inline') {
      console.log('SELFTEST_SKIP ' + kind + ' 仅支持 synthetic / inline（其他素材请手动选择）');
      return;
    }
    try {
      var qs = new URLSearchParams(location.search);
      $('preset').value = '720x1600';
      syncPreset();

      /* res=宽x高：直接指定分辨率，走和手动输入一样的路径 */
      if (qs.get('res') && /^\d+x\d+$/.test(qs.get('res'))) {
        var rz = qs.get('res').split('x');
        $('width').value = rz[0];
        $('height').value = rz[1];
        $('preset').value = 'custom';
        syncPlaceWrap();
        updatePlacementReadout();
        renderPlacement();
      }

      /* inline：在内存里生成几张测试图（无需任何外部素材），用来验证摆放坐标 */
      if (kind === 'inline') {
        var shots = [];
        for (var n = 0; n < 4; n++) {
          var cv = document.createElement('canvas');
          cv.width = 400;
          cv.height = 600;
          var cx = cv.getContext('2d');
          cx.fillStyle = ['#ff0044', '#00ff88', '#0088ff', '#ffff00'][n];
          cx.fillRect(0, 0, 400, 600);
          var shotBlob = await new Promise(function (res) { cv.toBlob(res, 'image/png'); });
          shots.push(new File([shotBlob], String(n).padStart(2, '0') + '.png', { type: 'image/png' }));
        }
        $('sourceMode').value = 'images';
        applyMode();
        setFiles(shots);
        await refreshPlacementSample();
      }

      $('fps').value = '10';
      if (qs.get('fps')) $('fps').value = qs.get('fps');
      if (qs.get('unlock')) $('fpsUnlock').checked = true;
      if (qs.get('frames')) $('framesUnlock').checked = true;
      syncFpsInputLimits();
      syncFpsHint();
      syncFramesHint();
      if (qs.get('format')) $('format').value = qs.get('format') === 'jpeg' ? 'image/jpeg' : 'image/png';
      /* fit=cover|contain|native：切换画面适配方式，验证编辑器在三种模式下的渲染 */
      if (qs.get('fit') && ['native', 'cover', 'contain'].indexOf(qs.get('fit')) >= 0) {
        $('fit').value = qs.get('fit');
        syncPlaceWrap();
        await refreshPlacementSample();
        updatePlacementReadout();
        renderPlacement();
      }
      if (qs.get('part')) $('partType').value = qs.get('part') === 'c' ? 'c' : 'p';
      if (qs.get('count') !== null) $('loopCount').value = qs.get('count');
      if (qs.get('pause') !== null) $('pause').value = qs.get('pause');
      if (qs.get('progress')) $('descProgress').checked = true;
      if (qs.get('mount') && (MOUNT_PATHS[qs.get('mount')] || qs.get('mount') === 'custom')) {
        $('mountPath').value = qs.get('mount');
        if (qs.get('path')) $('mountPathCustom').value = qs.get('path');
      }
      [['modid', 'modId'], ['modname', 'modName'], ['modver', 'modVersion'],
        ['modcode', 'modVersionCode'], ['modauthor', 'modAuthor'], ['moddesc', 'modDesc']
      ].forEach(function (pair) {
        if (qs.get(pair[0]) !== null) $(pair[1]).value = qs.get(pair[0]);
      });
      syncDescPreview();
      syncMountPicker();
      syncModulePreview();

      /* tf=x,y,w,h：直接指定摆放坐标，用于回归校验"编辑器坐标 == 生成坐标" */
      if (qs.get('tf') && place.loaded) {
        var tfParts = qs.get('tf').split(',').map(function (v) { return parseInt(v, 10); });
        if (tfParts.length === 4 && tfParts.every(function (v) { return isFinite(v); })) {
          place.x = tfParts[0];
          place.y = tfParts[1];
          place.w = tfParts[2];
          place.h = tfParts[3];
          syncPlaceInputs();
          updatePlacementReadout();
          renderPlacement();
        }
      }

      var source = kind === 'inline'
        ? { kind: 'images', files: state.files, name: 'inline-images' }
        : { kind: 'synthetic', blob: null, name: 'synthetic' };
      var res = await execute(source);
      if (!res) throw new Error('被参数校验拦下，未生成产物（详情见页面日志）');
      console.log('SELFTEST_OK ' + kind + ' ' + JSON.stringify(res.report));

      /* 从产出的 zip 里读回第一帧，按摆放坐标采样像素：
       * 框内应是有内容的颜色、框外应是纯黑——以此校验"编辑器坐标 == 生成坐标"。 */
      if (kind === 'inline' && res.bootBlob) {
        var info = await BootanimZip.zipInfo(res.bootBlob);
        var firstFrame = info.entries.filter(function (e) {
          return /^part0\/frame_00001\./.test(e.name);
        })[0];
        if (firstFrame) {
          var frameBytes = await BootanimZip.readEntry(res.bootBlob, firstFrame);
          var bmp = await createImageBitmap(new Blob([frameBytes], { type: 'image/png' }));
          var tcan = document.createElement('canvas');
          tcan.width = bmp.width;
          tcan.height = bmp.height;
          var tctx = tcan.getContext('2d');
          tctx.drawImage(bmp, 0, 0);
          var sampleAt = function (x, y) {
            var px = Math.max(0, Math.min(tcan.width - 1, Math.round(x)));
            var py = Math.max(0, Math.min(tcan.height - 1, Math.round(y)));
            var d = tctx.getImageData(px, py, 1, 1).data;
            return [d[0], d[1], d[2]];
          };
          var tfp = res.report.transform;
          console.log('SELFTEST_PIXELS ' + JSON.stringify({
            frame: [tcan.width, tcan.height],
            transform: tfp,
            insideEdge: tfp ? sampleAt(tfp.x + 8, tfp.y + 8) : null,
            outsideEdge: tfp ? sampleAt(tfp.x - 12, tfp.y - 12) : null,
            corner: sampleAt(4, 4)
          }));
        }
      }
    } catch (e) {
      console.log('SELFTEST_FAIL ' + kind + ' ' + (e && e.message ? e.message : e));
    }
  }

  window.addEventListener('DOMContentLoaded', function () {
    wire();
    var q = new URLSearchParams(location.search);
    if (q.get('selftest')) {
      setTimeout(function () { selfTest(q.get('selftest')); }, 700);
    }
  });

  window.BootanimApp = { execute: execute, readSettings: readSettings };
})();
