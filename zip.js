/* Bootanim Maker - STORE-only ZIP 写入/读取，页面与 dev/test 的自检脚本共用同一份实现。
 * bootanimation.zip 的规范要求条目以「存储」方式打包（压缩率 0），所以这里只实现 method 0。 */
var BootanimZip = (function () {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* 增量 CRC：crc 传上一片的中间值（初始 0xFFFFFFFF），返回新的中间值 */
  function crc32Update(crc, u8) {
    var c = crc;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return c;
  }

  function crc32Finish(crc) {
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* 让出线程（浏览器可重绘；Node 下同样可用） */
  function yieldToUI() {
    return new Promise(function (res) { setTimeout(res, 0); });
  }

  function utf8(s) {
    return new TextEncoder().encode(s);
  }

  function dosDateTime(d) {
    var time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
    var date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time: time, date: date };
  }

  function localHeader(name, crc, size, dt) {
    var b = new Uint8Array(30 + name.length);
    var v = new DataView(b.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);      // version needed
    v.setUint16(6, 0, true);       // flags: 无 data descriptor
    v.setUint16(8, 0, true);       // method 0 = STORE
    v.setUint16(10, dt.time, true);
    v.setUint16(12, dt.date, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, size, true);   // compressed == uncompressed
    v.setUint32(22, size, true);
    v.setUint16(26, name.length, true);
    v.setUint16(28, 0, true);      // 无 extra field（对应 zip -X）
    b.set(name, 30);
    return b;
  }

  function centralHeader(e, dt) {
    var b = new Uint8Array(46 + e.name.length);
    var v = new DataView(b.buffer);
    v.setUint32(0, 0x02014b50, true);
    v.setUint16(4, 20, true);      // version made by
    v.setUint16(6, 20, true);      // version needed
    v.setUint16(8, 0, true);
    v.setUint16(10, 0, true);      // method 0
    v.setUint16(12, dt.time, true);
    v.setUint16(14, dt.date, true);
    v.setUint32(16, e.crc, true);
    v.setUint32(20, e.size, true);
    v.setUint32(24, e.size, true);
    v.setUint16(28, e.name.length, true);
    v.setUint16(30, 0, true);
    v.setUint16(32, 0, true);
    v.setUint16(34, 0, true);
    v.setUint16(36, 0, true);
    v.setUint32(38, e.isDir ? 0x10 : 0, true); // external attr: 目录位
    v.setUint32(42, e.offset, true);
    b.set(e.name, 46);
    return b;
  }

  function eocd(count, cdSize, cdOffset) {
    var b = new Uint8Array(22);
    var v = new DataView(b.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(4, 0, true);
    v.setUint16(6, 0, true);
    v.setUint16(8, count, true);
    v.setUint16(10, count, true);
    v.setUint32(12, cdSize, true);
    v.setUint32(16, cdOffset, true);
    v.setUint16(20, 0, true);
    return b;
  }

  function concat(arrays) {
    var total = 0, i;
    for (i = 0; i < arrays.length; i++) total += arrays[i].length;
    var out = new Uint8Array(total), off = 0;
    for (i = 0; i < arrays.length; i++) { out.set(arrays[i], off); off += arrays[i].length; }
    return out;
  }

  function asBytes(data) {
    return data instanceof Uint8Array ? data : new Uint8Array(data);
  }

  /* entries: [{name, blob?, data?, isDir?}]
   * 返回 {parts, size, entries, method}: parts 给浏览器 new Blob(parts)，Node 用 Buffer.concat。 */
  async function zipStore(entries, onProgress) {
    var dt = dosDateTime(new Date());
    var parts = [], central = [], offset = 0;
    var CHUNK = 4 * 1024 * 1024;   // 4 MB 一片：内存峰值与让步粒度都按这个走
    var lastYield = 0;
    var nowMs = function () {
      return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    };
    var totalBytes = 0, doneBytes = 0, i;
    for (i = 0; i < entries.length; i++) {
      totalBytes += entries[i].data !== undefined
        ? asBytes(entries[i].data).length
        : (entries[i].blob ? entries[i].blob.size : 0);
    }
    for (i = 0; i < entries.length; i++) {
      var e = entries[i], size, crc, name, lh;
      if (e.data !== undefined) {
        var bytes = asBytes(e.data);
        size = bytes.length;
        crc = crc32(bytes);
        doneBytes += size;
        if (onProgress) onProgress(doneBytes, totalBytes);
        name = utf8(e.name);
        lh = localHeader(name, crc, size, dt);
        parts.push(lh);
        parts.push(bytes);
        central.push({ name: name, crc: crc, size: size, offset: offset, isDir: !!e.isDir });
        offset += lh.length + size;
        continue;
      }
      /* Blob 条目（帧 / 整份 boot zip）：分片读、逐片算 CRC、片间让出线程。
         这样避免"整包读入 + 整包同步 CRC"在移动端造成秒级卡顿和内存峰值。 */
      size = e.blob.size;
      var acc = 0xFFFFFFFF;
      for (var off = 0; off < size; off += CHUNK) {
        var part = new Uint8Array(await e.blob.slice(off, Math.min(off + CHUNK, size)).arrayBuffer());
        acc = crc32Update(acc, part);
        doneBytes += part.length;
        if (onProgress) onProgress(doneBytes, totalBytes);
        /* 按时间让步：进度条照样刷新，但不再每片都付一次事件循环开销
         * （真机实测 100 MB 单条目"每片都让步"累计多花约 300 ms） */
        if (nowMs() - lastYield >= 60) {
          lastYield = nowMs();
          await yieldToUI();
        }
      }
      crc = crc32Finish(acc);
      name = utf8(e.name);
      lh = localHeader(name, crc, size, dt);
      parts.push(lh);
      parts.push(e.blob);           // Blob 仍然只引用，不驻留内存
      central.push({ name: name, crc: crc, size: size, offset: offset, isDir: !!e.isDir });
      offset += lh.length + size;
    }
    var cdOffset = offset;
    var cdBytes = concat(central.map(function (c) { return centralHeader(c, dt); }));
    var end = eocd(central.length, cdBytes.length, cdOffset);
    return {
      parts: parts.concat([cdBytes, end]),
      size: cdOffset + cdBytes.length + end.length,
      entries: central,
      method: 0
    };
  }

  async function readSlice(src, start, end) {
    if (src.byteLength !== undefined) return src.subarray(start, end);
    return new Uint8Array(await src.slice(start, end).arrayBuffer());
  }

  /* 解析中央目录，返回条目表；用于产出后的自校验（不必把整包读进内存）。 */
  async function zipInfo(src) {
    var size = src.byteLength !== undefined ? src.byteLength : src.size;
    var tailLen = Math.min(size, 65557);
    var tail = await readSlice(src, size - tailLen, size);
    var tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    var eocdAt = -1;
    for (var i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === 0x06054b50) { eocdAt = i; break; }
    }
    if (eocdAt < 0) throw new Error('ZIP 结构损坏：找不到 EOCD');
    var count = tv.getUint16(eocdAt + 10, true);
    var cdSize = tv.getUint32(eocdAt + 12, true);
    var cdOffset = tv.getUint32(eocdAt + 16, true);
    var cd = await readSlice(src, cdOffset, cdOffset + cdSize);
    var cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    var entries = [], p = 0;
    for (var n = 0; n < count; n++) {
      if (cv.getUint32(p, true) !== 0x02014b50) throw new Error('中央目录第 ' + n + ' 条记录损坏');
      var nameLen = cv.getUint16(p + 28, true);
      var extraLen = cv.getUint16(p + 30, true);
      var commentLen = cv.getUint16(p + 32, true);
      entries.push({
        name: new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen)),
        method: cv.getUint16(p + 10, true),
        crc: cv.getUint32(p + 16, true),
        csize: cv.getUint32(p + 20, true),
        usize: cv.getUint32(p + 24, true),
        localOffset: cv.getUint32(p + 42, true)
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { size: size, entries: entries };
  }

  /* 按中央目录里的本地头偏移定位真实数据段 */
  async function readEntry(src, entry) {
    var lh = await readSlice(src, entry.localOffset, entry.localOffset + 30);
    var lv = new DataView(lh.buffer, lh.byteOffset, lh.byteLength);
    if (lv.getUint32(0, true) !== 0x04034b50) throw new Error('本地头损坏: ' + entry.name);
    var dataStart = entry.localOffset + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    return readSlice(src, dataStart, dataStart + entry.csize);
  }

  /* expect: {descBytes?: Uint8Array, frameCount?: number, frameRegex?: RegExp} */
  async function verify(src, expect) {
    expect = expect || {};
    var problems = [], info;
    try { info = await zipInfo(src); }
    catch (e) { return { ok: false, problems: [e.message], entries: [] }; }

    info.entries.forEach(function (e) {
      if (e.method !== 0) problems.push(e.name + ' 用了压缩存储 (method=' + e.method + ')，启动动画必须 STORE');
      if (e.csize !== e.usize) problems.push(e.name + ' 压缩前后大小不一致');
    });

    var desc = info.entries.filter(function (e) { return e.name === 'desc.txt'; })[0];
    if (!desc) {
      if (expect.descBytes || expect.requireDesc) problems.push('缺少 desc.txt');
    } else if (expect.descBytes) {
      var got = await readEntry(src, desc);
      if (got.length !== expect.descBytes.length) problems.push('desc.txt 长度不符');
      else for (var i = 0; i < got.length; i++) {
        if (got[i] !== expect.descBytes[i]) { problems.push('desc.txt 内容不符（字节 ' + i + '）'); break; }
      }
    }

    var frames = info.entries.filter(function (e) {
      return !e.name.endsWith('/') && e.name.indexOf('part0/frame_') === 0;
    });
    if (expect.frameCount !== undefined && frames.length !== expect.frameCount) {
      problems.push('帧数不符：期望 ' + expect.frameCount + '，实际 ' + frames.length);
    }
    if (expect.frameRegex) {
      frames.forEach(function (e) { if (!expect.frameRegex.test(e.name)) problems.push('帧命名不符: ' + e.name); });
    }
    return { ok: problems.length === 0, problems: problems, entries: info.entries, size: info.size };
  }

  return {
    crc32: crc32,
    crc32Update: crc32Update,
    crc32Finish: crc32Finish,
    zipStore: zipStore,
    zipInfo: zipInfo,
    readEntry: readEntry,
    verify: verify
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = BootanimZip;
