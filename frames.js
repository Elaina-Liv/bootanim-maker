/* Bootanim Maker - 取帧管线：把 GIF / 视频 / 图片序列 变成「屏幕尺寸的图片帧序列」。
 * 缩放语义：
 * 铺满模式 = 等比放大到铺满后居中裁掉多余部分；完整模式 = 等比缩到整幅可见并补黑边。 */
var BootanimFrames = (function () {
  'use strict';

  var MAX_FRAMES = 1800;
  var PAINT_INTERVAL_MS = 60;   // 最多每 60ms 让出一次，避免拖慢取帧

  /* 让浏览器有机会重绘：setTimeout(0) 会回到宏任务队列 */
  function releaseToBrowser() {
    return new Promise(function (res) { setTimeout(res, 0); });
  }

  /* 按时间节流地让出：state = { t: 上次让出的时间戳 } */
  function maybeRelease(state) {
    var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (now - state.t < PAINT_INTERVAL_MS) return Promise.resolve();
    state.t = now;
    return releaseToBrowser();
  }

  function createCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function toBlobAsync(canvas, type, quality) {
    if (canvas.convertToBlob) return canvas.convertToBlob({ type: type, quality: quality });
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) { b ? res(b) : rej(new Error('图像编码失败')); }, type, quality);
    });
  }

  /* fit='cover'：等比放大铺满后居中裁切
   * fit='contain'：整幅完整显示，多余部分补黑边（居中）
   * fit='native'：按 tf（原尺寸/位置，由摆放编辑器给出）直接贴到画布上，超出部分自然被裁 */
  /* 角度归一到 [0, 360) */
  function normalizeAngle(deg) {
    var a = Number(deg);
    if (!isFinite(a)) return 0;
    a = a % 360;
    if (a < 0) a += 360;
    return a;
  }

  /* rot（或 tf.angle）：绕绘制矩形中心顺时针旋转的角度（度）
   * flipH = 左右镜像，flipV = 上下翻转（都在旋转之后、以矩形中心为原点做） */
  function drawFrame(ctx, src, sw, sh, w, h, fit, tf, rot, flipH, flipV) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    var angle = normalizeAngle(rot === undefined ? (tf && tf.angle) : rot);
    var rad = angle * Math.PI / 180;
    var fx = flipH ? -1 : 1, fy = flipV ? -1 : 1;

    /* 有编辑器变换就以它为准（编辑器已经把"一键贴合"算成了具体数值）；
     * 只有拿不到变换时才按 fit 兜底计算（例如合成自检素材） */
    if (tf) {
      var t = tf || { x: Math.round((w - sw) / 2), y: Math.round((h - sh) / 2), w: sw, h: sh };
      if (!angle && fx === 1 && fy === 1) { ctx.drawImage(src, t.x, t.y, t.w, t.h); return; }
      ctx.save();
      ctx.translate(t.x + t.w / 2, t.y + t.h / 2);
      if (angle) ctx.rotate(rad);
      if (fx < 0 || fy < 0) ctx.scale(fx, fy);
      ctx.drawImage(src, -t.w / 2, -t.h / 2, t.w, t.h);
      ctx.restore();
      return;
    }

    /* 无变换时的兜底（例如合成自检素材）：先按"旋转后的外接框"决定缩放，再旋转绘制 */
    var cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    var bw = sw * cos + sh * sin;
    var bh = sw * sin + sh * cos;
    var scale = fit === 'contain' ? Math.min(w / bw, h / bh) : Math.max(w / bw, h / bh);
    var dw = sw * scale, dh = sh * scale;
    if (!angle && fx === 1 && fy === 1) { ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh); return; }
    ctx.save();
    ctx.translate(w / 2, h / 2);
    if (angle) ctx.rotate(rad);
    if (fx < 0 || fy < 0) ctx.scale(fx, fy);
    ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  /* maxFrames 为 Infinity 表示"已解除帧数上限" */
  function planFrameCount(durationSec, fps, maxFrames) {
    var n = Math.round(durationSec * fps);
    if (!isFinite(n) || n < 1) n = 1;
    var cap = (maxFrames === undefined) ? MAX_FRAMES : maxFrames;
    if (isFinite(cap) && n > cap) {
      throw new Error('按 ' + fps + ' FPS 需要 ' + n + ' 帧，超过上限 ' + cap +
        ' 帧（内存/体积会失控）；请降低 FPS，或勾选「解除帧数上限」');
    }
    return n;
  }

  function extFor(mime) {
    return mime === 'image/jpeg' ? 'jpg' : 'png';
  }

  async function extractGif(blob, opts) {
    if (typeof ImageDecoder === 'undefined') {
      throw new Error('当前浏览器不支持 ImageDecoder，无法在浏览器内解码 GIF（请用 Chrome / Edge 94+ / Via）');
    }
    var dec = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type || 'image/gif' });
    await dec.tracks.ready;
    var track = dec.tracks.selectedTrack;
    var count = track.frameCount || 0;
    if (!count) throw new Error('GIF 中没有可用的帧');

    // 第一遍：读出每帧时长，算出目标 FPS 下要抽多少帧
    // 这一遍占进度条前 35%，让用户一开始就能看到进度在动（原实现这一段完全不更新）
    var paint = { t: 0 };
    await releaseToBrowser();          // 先把 0% 画出来，再开始干活
    var durations = [], total = 0, i, r;
    for (i = 0; i < count; i++) {
      r = await dec.decode({ frameIndex: i });
      var d = (r.image.duration || 0) / 1e6;
      if (!d || d <= 0) d = 1 / 12;   // 损坏/缺时长的 GIF 兜底
      durations.push(d);
      total += d;
      r.image.close();
      if (opts.onProgress) opts.onProgress((i + 1) / count * 0.35, 1);
      await maybeRelease(paint);
    }

    var want = planFrameCount(total, opts.fps, opts.maxFrames);
    var canvas = createCanvas(opts.w, opts.h);
    var ctx = canvas.getContext('2d', { alpha: false });
    var frames = [], next = 0, elapsed = 0;
    paint.t = 0;

    // 第二遍：顺序解码，t ∈ [elapsed, elapsed+duration) 的采样点都用这一帧
    for (i = 0; i < count && frames.length < want; i++) {
      r = await dec.decode({ frameIndex: i });
      var end = elapsed + durations[i];
      while (frames.length < want && next / opts.fps < end) {
        drawFrame(ctx, r.image, r.image.displayWidth, r.image.displayHeight, opts.w, opts.h, opts.fit, opts.transform, opts.rotation, opts.flipH, opts.flipV);
        frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
        next++;
        if (opts.onProgress) opts.onProgress(0.35 + frames.length / want * 0.65, 1);
        await maybeRelease(paint);
      }
      elapsed = end;
      r.image.close();
    }
    while (frames.length < want) {   // 四舍五入造成的尾差，重复最后一帧
      frames.push(frames[frames.length - 1]);
    }
    if (!frames.length) throw new Error('没有取到任何帧');
    return { frames: frames, durationSec: total, ext: extFor(opts.mime) };
  }

  function seekTo(video, t) {
    return new Promise(function (res, rej) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        video.removeEventListener('seeked', onSeeked);
        rej(new Error('视频定位超时（seek）'));
      }, 20000);
      function onSeeked() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        res();
      }
      video.addEventListener('seeked', onSeeked);
      video.currentTime = t;
    });
  }

  /* 播放取帧：不逐帧 seek，而是播放视频，用 requestVideoFrameCallback 在时间推进到
   * 采样点时 pause → 抓帧 → 编码 → resume。Android WebView 上一次 seek 要 200–500ms，
   * 播放路径把总时长压到"视频时长 ÷ 倍速"，在手机上快数倍；PC 上则由调用方选路避开。 */
  function extractVideoByPlayback(video, opts, dur, want, canvas, ctx, frames, paint) {
    return new Promise(function (resolve, reject) {
      var k = 0, stopped = false, handle = 0, timer = 0;

      function clearWatchdog() { if (timer) { clearTimeout(timer); timer = 0; } }
      function armWatchdog() {
        clearWatchdog();
        timer = setTimeout(function () { finish(new Error('播放取帧超时（可能页面在后台）')); }, 20000);
      }
      function finish(err) {
        if (stopped) return;
        stopped = true;
        clearWatchdog();
        if (handle && video.cancelVideoFrameCallback) { try { video.cancelVideoFrameCallback(handle); } catch (e) { /* ignore */ } }
        video.onended = null;
        try { video.pause(); } catch (e) { /* ignore */ }
        if (err) reject(err); else resolve();
      }
      function schedule() {
        if (stopped) return;
        try { handle = video.requestVideoFrameCallback(onFrame); } catch (e) { finish(e); }
      }
      function drawNow() {
        drawFrame(ctx, video, video.videoWidth, video.videoHeight, opts.w, opts.h,
          opts.fit, opts.transform, opts.rotation, opts.flipH, opts.flipV);
      }

      function onFrame(now, meta) {
        if (stopped) return;
        var t = (meta && typeof meta.mediaTime === 'number') ? meta.mediaTime : video.currentTime;
        if (k >= want) { finish(); return; }
        if (t + 1e-4 < k / opts.fps) { armWatchdog(); schedule(); return; }

        /* 到点了：先暂停锁住这一帧，再异步抓帧编码（暂停期间画面不会变） */
        try { video.pause(); } catch (e) { /* ignore */ }
        clearWatchdog();
        (async function () {
          try {
            var guard = 0;
            while (k < want && k / opts.fps <= t + 1e-4 && guard++ < 2000) {
              drawNow();
              frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
              k++;
              if (opts.onProgress) opts.onProgress(frames.length, want);
            }
            await maybeRelease(paint);
            if (k >= want) { finish(); return; }
            var p = video.play();
            if (p && p.catch) p.catch(function (e) { finish(e); });
            armWatchdog();
            schedule();
          } catch (e) { finish(e); }
        })();
      }

      video.onended = function () {
        /* 四舍五入造成的尾差：用最后一帧补齐 */
        (async function () {
          try {
            while (k < want && !stopped) {
              drawNow();
              frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
              k++;
              if (opts.onProgress) opts.onProgress(frames.length, want);
            }
            finish();
          } catch (e) { finish(e); }
        })();
      };

      armWatchdog();
      schedule();
      var pr = video.play();
      if (pr && pr.catch) pr.catch(function (e) { finish(e); });
    });
  }

  async function extractVideo(blob, opts) {
    var url = URL.createObjectURL(blob);
    var video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    try {
      await new Promise(function (res, rej) {
        video.onloadedmetadata = function () { res(); };
        video.onerror = function () {
          rej(new Error('浏览器无法解码该视频编码'));
        };
      });
      var dur = video.duration;
      if (!isFinite(dur) || dur <= 0) throw new Error('读不到视频时长');

      var want = planFrameCount(dur, opts.fps, opts.maxFrames);
      var canvas = createCanvas(opts.w, opts.h);
      var ctx = canvas.getContext('2d', { alpha: false });
      var frames = [];
      var paintVideo = { t: 0 };
      var nowMs = function () {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      };
      await releaseToBrowser();          // 先画出 0%

      /* ---- 选路：seek 每帧一次跳转；播放取帧受"实时播放"限制 ----
       * PC 上单次 seek 只要 10–30ms → seek 更快；Android WebView 上 200–500ms → 播放更快。
       * 先用 2 次 seek 实测，再按两条路径的预估总时长选路（?video=seek|play 可强制）。 */
      var mode = opts.videoMode || 'auto';
      var hasRVFC = typeof video.requestVideoFrameCallback === 'function';
      var perSeek = 0;
      if (hasRVFC && mode !== 'seek') {
        /* 探针要在整条时间轴上跳，才会测到真实的 seek 成本：
         * 只测相邻位置会严重低估（实测手机相邻 seek 66ms，跨段 seek 186ms）。 */
        var probe0 = nowMs();
        var marks = [
          Math.min(dur * 0.4, Math.max(0, dur - 0.001)),
          Math.min(dur * 0.85, Math.max(0, dur - 0.001)),
          0                                   // 最后回到起点，顺手让解码器回到干净状态
        ];
        for (var pi = 0; pi < marks.length; pi++) await seekTo(video, marks[pi]);
        perSeek = (nowMs() - probe0) / marks.length;
      }
      /* 播放倍速：真机实测 1×/2×/4×/6× = 7817/5332/3701/3014ms，
       * 4× 时 50 帧里仍有 46 帧互不相同，6× 掉到 29 帧（明显卡顿），故默认 4× */
      var RATE = opts.playbackRate || 4;
      var seekEstimate = want * perSeek;
      var playEstimate = dur / RATE * 1000 + 500;     // 起播/收尾开销按 0.5s 估
      var usePlayback = false;
      if (mode === 'play') usePlayback = hasRVFC;
      else if (mode === 'auto' && hasRVFC && perSeek > 0) usePlayback = playEstimate < seekEstimate;
      if (opts.onMode) {
        opts.onMode({
          mode: mode, perSeek: Math.round(perSeek),
          seekEstimate: Math.round(seekEstimate), playEstimate: Math.round(playEstimate),
          usePlayback: usePlayback
        });
      }

      if (usePlayback) {
        try {
          await seekTo(video, 0);
          video.playbackRate = RATE;
          await extractVideoByPlayback(video, opts, dur, want, canvas, ctx, frames, paintVideo);
        } catch (e) {
          /* 播放取帧失败（页面在后台被节流 / 超时等）→ 清空后走 seek 路径重来 */
          frames.length = 0;
          usePlayback = false;
          try { video.pause(); } catch (e2) { /* ignore */ }
          if (opts.onMode) opts.onMode({ fallback: true, reason: e && e.message ? e.message : String(e) });
        }
      }

      if (!usePlayback) {
        for (var k = 0; k < want; k++) {
          await seekTo(video, Math.min(k / opts.fps, Math.max(0, dur - 0.001)));
          drawFrame(ctx, video, video.videoWidth, video.videoHeight, opts.w, opts.h, opts.fit, opts.transform, opts.rotation, opts.flipH, opts.flipV);
          frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
          if (opts.onProgress) opts.onProgress(frames.length, want);
          await maybeRelease(paintVideo);
        }
      }
      return { frames: frames, durationSec: dur, ext: extFor(opts.mime) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /* 不用选文件的自检素材：纯 canvas 合成的 2 秒动画 */
  async function extractSynthetic(opts) {
    var dur = 2;
    var want = planFrameCount(dur, opts.fps);
    var canvas = createCanvas(opts.w, opts.h);
    var ctx = canvas.getContext('2d', { alpha: false });
    var frames = [];
    for (var k = 0; k < want; k++) {
      var p = k / want;
      var g = ctx.createLinearGradient(0, 0, opts.w, opts.h);
      g.addColorStop(0, 'hsl(' + Math.round(360 * p) + ',80%,45%)');
      g.addColorStop(1, 'hsl(' + Math.round(360 * p + 120) + ',80%,20%)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, opts.w, opts.h);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      var label = 'Bootanim ' + (k + 1) + '/' + want;
      // 字号先按高度取，再收敛到画布宽度内，避免竖屏下文字被切掉
      var fontSize = Math.round(opts.h / 12);
      ctx.font = 'bold ' + fontSize + 'px sans-serif';
      var maxTextWidth = opts.w * 0.86;
      var textWidth = ctx.measureText(label).width;
      if (textWidth > maxTextWidth) {
        fontSize = Math.max(10, Math.floor(fontSize * maxTextWidth / textWidth));
        ctx.font = 'bold ' + fontSize + 'px sans-serif';
      }
      ctx.fillText(label, opts.w / 2, opts.h / 2);
      // 贴边细框：一眼看出画面是否被裁
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = Math.max(2, Math.round(Math.min(opts.w, opts.h) / 160));
      ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2,
        opts.w - ctx.lineWidth, opts.h - ctx.lineWidth);
      ctx.beginPath();
      ctx.arc(opts.w / 2 + Math.cos(p * 6.28) * opts.w / 4, opts.h / 2 + Math.sin(p * 6.28) * opts.h / 6,
        Math.min(opts.w, opts.h) / 16, 0, 6.2832);
      ctx.fill();
      frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
      if (opts.onProgress) opts.onProgress(frames.length, want);
    }
    return { frames: frames, durationSec: dur, ext: extFor(opts.mime) };
  }

  /* 图片序列：一张图 = 一帧，不按 FPS 重采样（FPS 只决定 desc.txt 里播多快） */
  async function extractImages(files, opts) {
    if (!files || !files.length) throw new Error('没有可用的图片');
    var imgCap = (opts.maxFrames === undefined) ? MAX_FRAMES : opts.maxFrames;
    if (isFinite(imgCap) && files.length > imgCap) {
      throw new Error('图片共 ' + files.length + ' 张，超过上限 ' + imgCap + ' 张；可勾选「解除帧数上限」');
    }
    var canvas = createCanvas(opts.w, opts.h);
    var ctx = canvas.getContext('2d', { alpha: false });
    var frames = [];
    var paintImages = { t: 0 };
    await releaseToBrowser();          // 先画出 0%
    for (var i = 0; i < files.length; i++) {
      var bitmap;
      try {
        bitmap = await createImageBitmap(files[i]);
      } catch (e) {
        throw new Error('第 ' + (i + 1) + ' 张图片无法解码：' + (files[i].name || ''));
      }
      drawFrame(ctx, bitmap, bitmap.width, bitmap.height, opts.w, opts.h, opts.fit, opts.transform, opts.rotation, opts.flipH, opts.flipV);
      frames.push(await toBlobAsync(canvas, opts.mime, opts.quality));
      if (bitmap.close) bitmap.close();
      if (opts.onProgress) opts.onProgress(frames.length, files.length);
      await maybeRelease(paintImages);
    }
    return { frames: frames, durationSec: files.length / opts.fps, ext: extFor(opts.mime) };
  }

  return {
    MAX_FRAMES: MAX_FRAMES,
    normalizeAngle: normalizeAngle,
    extractGif: extractGif,
    extractVideo: extractVideo,
    extractImages: extractImages,
    extractSynthetic: extractSynthetic,
    planFrameCount: planFrameCount
  };
})();
