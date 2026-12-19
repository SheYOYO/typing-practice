/* util.js —— 公共工具函数（engine.js / app.js / result.js 共用）
   消除各处重复的 el / esc / pad2 / fmtTime。 */
(function (global) {
  'use strict';

  function el(tag, cls, html) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (html != null) d.innerHTML = html;
    return d;
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }

  /* 打字页计时显示：原站 student.js 的定时器只拼「分:秒」（小时那段被注释掉了），
     所以运行中的时间形如 00:03、01:12 —— 不是 00:00:03。 */
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
  }

  /* 把文章里的半角标点统一成中文（全角）标点。
     内置文章、导入文章、以及历史上已经存在本机 localStorage 的文章，
     在渲染时都会过一遍 —— 本身就是幂等的（中文标点不会被二次改动）。

     会转换：, . ! ? ; : ( ) [ ] < > ~ " '  以及 ... 与 --
     刻意不碰（避免误伤）：
       · 数字中间的 . 与 ,（3.14 / 1,000 保持原样）
       · 单个连字符 -（人名、复合词里的连字符），只有 -- / --- 才变破折号 ——
       · 代码味符号 \ / | ` { } ^ $ # @ % * & _ + = 一律保持原样 */
  function toChinesePunct(s) {
    if (s == null) return s;
    var t = String(s);
    if (!t) return t;

    t = t.replace(/\.{2,}/g, '……');     // ... / …… → 省略号
    t = t.replace(/-{2,}/g, '——');      // -- / --- → 破折号
    t = t.replace(/~/g, '～');

    // 数字里的小数点/千分位不动
    t = t.replace(/\./g, function (m, i, str) {
      return (/[0-9]/.test(str.charAt(i - 1)) && /[0-9]/.test(str.charAt(i + 1))) ? '.' : '。';
    });
    t = t.replace(/,/g, function (m, i, str) {
      return (/[0-9]/.test(str.charAt(i - 1)) && /[0-9]/.test(str.charAt(i + 1))) ? ',' : '，';
    });

    t = t.replace(/!/g, '！').replace(/\?/g, '？')
         .replace(/;/g, '；').replace(/:/g, '：');
    t = t.replace(/[(\[]/g, function (m) { return m === '(' ? '（' : '【'; })
         .replace(/[)\]]/g, function (m) { return m === ')' ? '）' : '】'; });
    t = t.replace(/</g, '《').replace(/>/g, '》');

    // 成对的直引号按出现顺序改成中文弯引号
    var dq = 0, sq = 0;
    t = t.replace(/"/g, function () { return (dq++ % 2 === 0) ? '“' : '”'; });
    t = t.replace(/'/g, function () { return (sq++ % 2 === 0) ? '‘' : '’'; });

    return t;
  }

  /* ===== 清除「键盘打不出来的字符」 =====
     为什么必须有这个功能：判分是逐位比对（typed[i] === target[i]），
     文章里混进一个 → 或 emoji，这一位就**永远**打不对，整篇卡在那一行；
     零宽字符（U+200B）更隐蔽 —— 看不见、删不掉、还白差一位。
     策略用白名单而不是黑名单：黑名单永远列不全，白名单才能保证「留下来的都能打出来」。
     刻意保留、不做归一化：全角字符 U+FF00–FFEF（输入法全角模式可打）、全角空格 U+3000。 */
  function isTypeableChar(ch) {
    var p = ch.codePointAt(0);
    if (p >= 0x20 && p <= 0x7E) return true;        // ASCII 可打印
    if (p === 0x09 || p === 0x0A) return true;      // 制表 / 换行
    if (p >= 0x4E00 && p <= 0x9FFF) return true;    // 汉字
    if (p >= 0x3400 && p <= 0x4DBF) return true;    // 汉字扩展 A
    if (p >= 0x3000 && p <= 0x303F) return true;    // 中文标点 、。《》「」【】
    if (p >= 0xFF00 && p <= 0xFFEF) return true;    // 全角 ，！？：；（）￥１２
    return '…—“”‘’·'.indexOf(ch) >= 0;               // 中文排版常用的散装标点
  }

  /* 只数个数、不生成新字符串 —— 给「实时提示」用，避免每次输入都多分配一份全文 */
  function countUntypeable(text) {
    var src = String(text == null ? '' : text), n = 0;
    for (var i = 0; i < src.length;) {
      var ch = String.fromCodePoint(src.codePointAt(i));
      i += ch.length;
      if (!isTypeableChar(ch)) n++;
    }
    return n;
  }

  /* 返回 { text: 清洗后的文本, removed: [{ch, count}]（按首次出现排序）, count: 共删掉几个 }
     顺带把 \r\n / \r 归一成 \n，且不把它计入 removed（换行不是「符号」）。 */
  function stripUntypeable(text) {
    var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var out = '', removed = [], seen = Object.create(null), count = 0;
    // 按码点走，避免 emoji 这类代理对被拆成两个「半个字符」
    for (var i = 0; i < src.length;) {
      var ch = String.fromCodePoint(src.codePointAt(i));
      i += ch.length;
      if (isTypeableChar(ch)) { out += ch; continue; }
      if (!seen[ch]) { seen[ch] = { ch: ch, count: 0 }; removed.push(seen[ch]); }
      seen[ch].count++;
      count++;
    }
    return { text: out, removed: removed, count: count };
  }

  /* 数一数 toChinesePunct 会改动几个半角字符（只用于给用户一个「转了几个」的反馈）。
     ⚠ 必须与 toChinesePunct 的规则保持一致：数字里的小数点/千分位不算。 */
  function countHalfPunct(s) {
    var n = 0;
    String(s == null ? '' : s).replace(/[,.!?;:()\[\]<>~"']/g, function (m, i, str) {
      if ((m === '.' || m === ',') &&
          /[0-9]/.test(str.charAt(i - 1)) && /[0-9]/.test(str.charAt(i + 1))) return m;
      n++;
      return m;
    });
    return n;
  }

  /* ---------------- 通用确认弹窗 ----------------
     全站唯一一套：删除文章、退出练习都走这里，避免再出现原生 confirm()
     （原生 confirm 会卡住输入法，而且风格与页面不一致）。
     防误触约定：默认焦点在「取消」、Esc 取消、点蒙层取消、不把回车绑成危险操作。
     opts.title / opts.text 传**纯文本**，内部统一 esc，调用方不要自己转义。 */
  var confirmEl = null;

  function onConfirmKey(e) {
    if (!confirmEl) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();   // 别再触发页面上的 Esc（退出练习 / 退出删除模式）
      closeConfirm();
    }
  }

  function closeConfirm() {
    if (confirmEl && confirmEl.parentNode) confirmEl.parentNode.removeChild(confirmEl);
    confirmEl = null;
    document.removeEventListener('keydown', onConfirmKey, true);
  }

  function confirmDialog(opts, onOk) {
    opts = opts || {};
    closeConfirm();
    var mask = el('div', 'editor_mask confirm_mask');
    mask.innerHTML =
      '<div class="confirm_box" role="alertdialog" aria-modal="true">' +
      '  <h3>' + esc(opts.title || '确认操作') + '</h3>' +
      (opts.text ? '<p>' + esc(opts.text) + '</p>' : '') +
      '  <div class="confirm_actions">' +
      '    <button class="btn" data-cf="cancel" type="button">' + esc(opts.cancelText || '取消') + '</button>' +
      '    <button class="btn ' + (opts.danger === false ? 'btn-primary' : 'btn-danger-solid') +
      '" data-cf="ok" type="button">' + esc(opts.okText || '确定') + '</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(mask);
    confirmEl = mask;
    document.addEventListener('keydown', onConfirmKey, true);

    mask.querySelector('[data-cf="cancel"]').addEventListener('click', closeConfirm);
    mask.querySelector('[data-cf="ok"]').addEventListener('click', function () {
      closeConfirm();
      if (onOk) onOk();
    });
    // 点蒙层空白 = 取消（这里没有会丢失的内容，取消是安全方向）
    mask.addEventListener('click', function (e) { if (e.target === mask) closeConfirm(); });
    mask.addEventListener('keydown', function (e) { trapTab(mask, e); });

    setTimeout(function () {
      var c = mask.querySelector('[data-cf="cancel"]');
      if (c) c.focus();
    }, 20);
  }

  function isConfirmOpen() { return !!confirmEl; }

  /* 弹窗内 Tab 循环：焦点只在弹窗里的可交互元素之间转，不跑到背后的页面（可访问性）
     到最后一个再 Tab 回第一个；到第一个再 Shift+Tab 回最后一个 */
  function trapTab(container, e) {
    if (e.key !== 'Tab' || !container) return;
    var nodes = container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
      'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (typeof n.getClientRects === 'function' && n.getClientRects().length === 0) continue;
      list.push(n);
    }
    if (!list.length) return;
    var first = list[0], last = list[list.length - 1], active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !container.contains(active)) { e.preventDefault(); last.focus(); }
    } else {
      if (active === last || !container.contains(active)) { e.preventDefault(); first.focus(); }
    }
  }

  global.Util = {
    el: el, esc: esc, pad2: pad2, fmtTime: fmtTime, fmtClock: fmtClock,
    toChinesePunct: toChinesePunct, countHalfPunct: countHalfPunct,
    isTypeableChar: isTypeableChar, stripUntypeable: stripUntypeable,
    countUntypeable: countUntypeable,
    confirm: confirmDialog, closeConfirm: closeConfirm, isConfirmOpen: isConfirmOpen,
    trapTab: trapTab
  };
})(window);
