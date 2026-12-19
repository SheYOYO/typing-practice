/* app.js —— 路由 + 主界面 + 导入 + 进度存储 + 串联引擎与结算
   依赖：util.js、pinyin.js、engine.js、result.js */
(function (global) {
  'use strict';

  var el = global.Util.el, esc = global.Util.esc;

  var P_KEY = 'nzd_progress_v1';
  var A_KEY = 'nzd_articles_v1';
  var CFG_KEY = 'nzd_cfg_v2';       // 与 engine.js 同一把钥匙（导出备份时带上设置）
  var BACKUP_APP = 'nzd';
  var BACKUP_VER = 1;               // 备份格式版本；将来改结构时递增，旧文件仍可读
  var BACKUP_MAX_BYTES = 20 * 1024 * 1024;

  /* 导入文章的字数上限
     硬上限 50000 字（远超「一万字以上」的要求），10000 字以内不再弹任何确认；
     超过 10000 字只给一次提示，不阻断导入。 */
  var MAX_CHARS = 50000;
  var WARN_CHARS = 10000;

  /* ---------------- 存储 ----------------
     writeJSON 必须把失败**报出来**：localStorage 写满时会抛 QuotaExceededError，
     以前这里 catch 掉什么都不做，结果就是「界面提示导入成功、其实一个字没存」。 */
  function readJSON(k, dft) {
    var raw;
    try { raw = localStorage.getItem(k); } catch (e) { return dft; }
    if (!raw) return dft;
    try {
      var v = JSON.parse(raw);
      return v == null ? dft : v;
    } catch (e) {
      // 存档损坏时不要直接丢掉：原文另存一份（键名 + _corrupt），
      // 这样后续任何写入都不会把唯一的原始数据覆盖掉，还有机会手工救回
      try { if (!localStorage.getItem(k + '_corrupt')) localStorage.setItem(k + '_corrupt', raw); } catch (e2) {}
      return dft;
    }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { return false; }
  }
  var STORAGE_FULL_MSG = '⚠ 浏览器存储空间已满，这次没有保存成功。请先删掉几篇不用的文章，或清理浏览器数据后再试。';

  function getProgress() {
    var v = readJSON(P_KEY, {});
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }
  function setProgress(p) { return writeJSON(P_KEY, p); }

  function getImported() {
    var v = readJSON(A_KEY, []);
    if (!Array.isArray(v)) return [];
    // 过滤掉结构残缺的条目，避免一条坏数据把整页渲染带崩
    return v.filter(function (a) {
      return a && typeof a === 'object' && typeof a.id === 'string' && a.id && typeof a.text === 'string';
    });
  }
  function saveImported(list) { return writeJSON(A_KEY, list); }

  /* 新文章 id：时间戳 + 随机后缀，并确认不与任何已有 id 撞车
     （旧写法只有 Date.now()，同一毫秒内连续建两篇会得到同一个 id → 互相覆盖/串进度） */
  function newArticleId() {
    var used = Object.create(null);
    getImported().forEach(function (a) { used[a.id] = 1; });
    (global.BUILTIN_ARTICLES || []).forEach(function (a) { used[a.id] = 1; });
    var id;
    do {
      id = 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    } while (used[id]);
    return id;
  }

  function allArticles() {
    // 自己导入的排在前面，方便找到
    return getImported().concat(global.BUILTIN_ARTICLES || []);
  }
  function findArticle(id) {
    var list = allArticles();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function countChars(text) {
    return global.Pinyin.splitLines(text).reduce(function (n, l) { return n + l.length; }, 0);
  }

  /* 删除若干篇导入的文章（同时清掉它们的练习进度，避免留下孤儿进度）
     删除内容会记进 lastDeleted，供「撤销」恢复（含原位置与原进度）。 */
  function deleteArticles(ids, silent) {
    var set = {};
    ids.forEach(function (id) { set[id] = 1; });
    var all = getImported();
    var removed = [];
    all.forEach(function (a, i) { if (set[a.id]) removed.push({ art: a, idx: i }); });
    if (!removed.length) return;
    var remain = all.filter(function (a) { return !set[a.id]; });

    var p = getProgress(), backup = {}, changed = false;
    removed.forEach(function (r) {
      if (p[r.art.id]) { backup[r.art.id] = p[r.art.id]; delete p[r.art.id]; changed = true; }
    });

    // 文章与进度两把钥匙一起改：任何一步写失败都回滚，
    // 避免「提示删了、刷新又回来」或进度删了文章还在
    function fail() {
      pendingImportUndo = null;
      pendingUndo = false;
      pendingNotice = '⚠ 删除失败：浏览器存储写入出错，文章还在，本机数据没有改动';
      if (!silent) viewHome();
    }
    if (!saveImported(remain)) { fail(); return; }
    if (changed && !setProgress(p)) {
      saveImported(all);   // 回滚文章
      fail();
      return;
    }

    lastDeleted = { items: removed, prog: backup };
    pendingImportUndo = null;   // 删除之后，旧的「撤销导入」快照作废
    pendingNotice = removed.length === 1
      ? '已删除「' + removed[0].art.title + '」'
      : '已删除 ' + removed.length + ' 篇文章';
    pendingUndo = true;
    if (!silent) viewHome();
  }

  /* 撤销上一次删除：插回原位置 + 恢复练习进度 */
  function undoDelete() {
    if (!lastDeleted || !lastDeleted.items.length) return;
    var before = getImported();
    var beforeJson = JSON.stringify(before);
    var list = before.slice();
    lastDeleted.items.forEach(function (r) {
      var at = r.idx < 0 || r.idx > list.length ? list.length : r.idx;
      list.splice(at, 0, r.art);
    });
    var p = getProgress();
    Object.keys(lastDeleted.prog || {}).forEach(function (k) { p[k] = lastDeleted.prog[k]; });
    if (!saveImported(list)) {
      pendingUndo = false;
      pendingNotice = '⚠ 撤销失败：浏览器存储写入出错，文章尚未恢复';
      viewHome();
      return;
    }
    if (!setProgress(p)) {
      saveImported(JSON.parse(beforeJson));   // 回滚文章
      pendingUndo = false;
      pendingNotice = '⚠ 撤销失败：浏览器存储写入出错，文章尚未恢复';
      viewHome();
      return;
    }
    var n = lastDeleted.items.length;
    var firstName = lastDeleted.items[0].art.title;
    lastDeleted = null;
    pendingImportUndo = null;
    pendingNotice = n === 1 ? '已恢复「' + firstName + '」' : '已恢复 ' + n + ' 篇文章';
    pendingUndo = false;
    viewHome();
  }

  /* ---------------- 删除确认 ----------------
     × 是「随手一点」的入口，删除模式下点卡片也一样，两处都先弹确认。
     弹窗本体在 util.js（全站唯一一套），这里只负责组织文案。 */
  function confirmDelete(article, onOk) {
    if (!article) return;
    global.Util.confirm({
      title: '删除《' + article.title + '》？',
      text: '这篇的练习进度与最好成绩会一起清除。删除后仍可在主页点「撤销」找回。',
      okText: '删除'
    }, onOk);
  }

  /* 练习中刷新/关标签页会丢本次进度，交给浏览器拦一道 */
  function unloadGuard(e) {
    var en = global.Engine;
    if (!en || !en.started || en.finished) return;
    e.preventDefault();
    e.returnValue = '';
    return '';
  }
  function setUnloadGuard(on) {
    window.removeEventListener('beforeunload', unloadGuard);
    if (on) window.addEventListener('beforeunload', unloadGuard);
  }

  var appEl, lastResult = null, currentId = null;
  var pendingNotice = '';    // 删除 / 导入后的一次性提示（viewHome 渲染后即清空）
  var pendingUndo = false;   // 提示里是否带「撤销」按钮（删除）
  var lastDeleted = null;    // 上一次删除的内容（用于撤销）
  var pendingImportUndo = null; // 上一次备份导入前的快照（用于「撤销导入」）
  var deleteMode = false;    // 删除模式：点「删除文章」激活，再点卡片即删除

  /* ---------------- 路由 ---------------- */
  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (e) { return String(s); }
  }

  function route() {
    try {
      var h = location.hash || '#/';
      var m;
      if ((m = h.match(/^#\/p\/(.+)$/))) { viewPractice(safeDecode(m[1])); return; }
      if ((m = h.match(/^#\/r\/(.+)$/))) {
        var rid = safeDecode(m[1]);
        if (!lastResult || lastResult.id !== rid) { location.hash = '#/'; return; }
        viewResult(rid); return;
      }
      viewHome();
    } catch (e) {
      // 任何渲染异常都不要让页面卡死：退回主页，避免用户看到半截白屏
      try { location.hash = '#/'; viewHome(); } catch (e2) {}
    }
  }

  /* ---------------- 主界面 ---------------- */
  function viewHome() {
    if (global.Engine) global.Engine.destroy();
    setUnloadGuard(false);
    closeEditor();           // 兜底：任何重绘前先收掉可能还开着的编辑弹层
    global.Util.closeConfirm();   // 同理，确认框也不能留到下一屏
    appEl.className = 'app_home';
    var prog = getProgress();
    var list = allArticles();

    var CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">' +
      '<path d="M2.5 7.4 5.6 10.4 11.5 3.9" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var EDIT_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="M11.2 2.4 13.6 4.8 5.6 12.8 2.4 13.6 3.2 10.4z" stroke="#fff" stroke-width="1.5" ' +
      'stroke-linejoin="round" stroke-linecap="round"/></svg>';

    /* 组块按钮用的内联 SVG 图标：一律 stroke="currentColor"，
       这样按钮在 hover / 危险 / 激活态换色时图标自动跟着变，不用再写颜色。 */
    function svgIco(paths) {
      return '<svg class="btn-ico" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
        paths.map(function (d) {
          return '<path d="' + d + '" stroke="currentColor" stroke-width="1.6" ' +
                 'stroke-linecap="round" stroke-linejoin="round"/>';
        }).join('') + '</svg>';
    }
    var ICO_PLUS  = svgIco(['M8 2.6v10.8', 'M2.6 8h10.8']);
    var ICO_DOC   = svgIco(['M3.9 1.8h4.9l3.3 3.3v9.1H3.9z', 'M8.8 1.8v3.3h3.3']);
    var ICO_TRASH = svgIco(['M2.6 4.3h10.8', 'M6.4 4.3V2.5h3.2v1.8',
                            'M4 4.3l.6 8.4h6.8l.6-8.4']);
    var ICO_BOLT  = svgIco(['M9.2 1.4 4.1 8.6h3.2l-1 6 5.1-7.2H8.2z']);
    var ICO_DOWN  = svgIco(['M8 2.2v8.6', 'M4.6 7.4 8 10.8 11.4 7.4', 'M2.6 13.4h10.8']);
    var ICO_UP    = svgIco(['M8 10.8V2.2', 'M4.6 5.6 8 2.2 11.4 5.6', 'M2.6 13.4h10.8']);

    var cards = list.map(function (a, i) {
      var p = prog[a.id];
      var done = p && p.done;
      var best = p && p.best;
      var n = countChars(a.text || '');
      var bestLine = best
        ? '<div class="a_best">最好 ' + best.speed + ' WPM · ' + best.accuracy + '% · ' + global.Util.fmtTime(best.duration) + '</div>'
        : '';
      var del = (a.builtin || deleteMode) ? ''
        : '<button class="a_del" data-del="' + esc(a.id) + '" title="删除这篇导入的文章" aria-label="删除">&times;</button>';
      // 编辑入口：与删除键并列（内置文章不可编辑）；删除模式下隐藏，避免两个入口打架
      var edit = (a.builtin || deleteMode) ? ''
        : '<button class="a_edit" data-edit="' + esc(a.id) + '" title="编辑这篇导入的文章" aria-label="编辑">' + EDIT_SVG + '</button>';
      var cls = 'a_card' + (done ? ' is_done' : '') + (deleteMode ? ' is_delmode' : '') +
        (deleteMode && a.builtin ? ' is_locked' : '');
      var aria = deleteMode
        ? (a.builtin ? '《' + esc(a.title) + '》是内置文章，不可删除' : '点击删除《' + esc(a.title) + '》')
        : '练习《' + esc(a.title) + '》';
      return '' +
        '<li class="' + cls + '" data-id="' + esc(a.id) + '"' +
        ' tabindex="0" role="button" aria-label="' + aria + '">' +
        '  <div class="a_cover">' +
        '    <div class="a_name" title="' + esc(a.title) + '">' + esc(a.title) + '</div>' +
        '    <div class="a_author">' + esc(a.author || '佚名') + '</div>' +
        '  </div>' +
        '  <div class="a_body">' +
        '    <div class="a_foot">' +
        '      <span class="a_meta">' + n + ' 字' + (p && p.attempts ? ' · 已练 ' + p.attempts + ' 次' : '') + '</span>' +
        '      <span class="a_bt" data-go="' + esc(a.id) + '">' + (done ? '再练一次' : '开始练习') + '</span>' +
        '    </div>' +
        '  </div>' +
        bestLine +
        (done ? '  <div class="a_check" title="已完成">' + CHECK_SVG + '</div>' : '') +
        '  <div class="a_no" title="第 ' + (i + 1) + ' 篇">' + (i + 1) + '</div>' +
        edit +
        del +
        '</li>';
    }).join('');

    appEl.innerHTML = '' +
      '<header class="home_header">' +
      '  <h1>哪吒打字 · 交互模式复刻</h1>' +
      '  <p class="sub">文章打字交互 Demo —— 看字打汉字，拼音仅为提示</p>' +
      '</header>' +
      '<main class="home_main">' +
      '  <section class="panel import_panel">' +
      '    <h2>导入我自己的文章</h2>' +
      '    <div class="imp_actions">' +
      '      <button class="btn btn-primary imp-block" id="imp_diy"' +
      '        title="打开编辑框，自己写或粘贴一篇文章">' + ICO_PLUS + '自定义文章</button>' +
      '      <button class="btn imp-block" id="imp_file_btn"' +
      '        title="从 .txt / .md / .docx 读取，自动抓标题与作者">' + ICO_DOC + '导入文档</button>' +
      '      <button class="btn btn-danger imp-block' + (deleteMode ? ' is_active' : '') + '" id="imp_delmode"' +
      '        title="进入删除模式：再点文章卡片即可删除导入的文章"' +
      '        aria-pressed="' + (deleteMode ? 'true' : 'false') + '">' +
      ICO_TRASH + (deleteMode ? '退出删除' : '删除') + '</button>' +
      '      <button class="btn imp-block" id="imp_sample"' +
      '        title="打开编辑框并填入一段示例文本">' + ICO_BOLT + '示例</button>' +
      '      <button class="btn imp-block" id="imp_export"' +
      '        title="把本机的文章、练习进度与最好成绩导出成一个 JSON 备份文件">' + ICO_DOWN + '导出备份</button>' +
      '      <button class="btn imp-block" id="imp_import"' +
      '        title="读取之前导出的 JSON 备份，把文章与成绩合并到本机（换浏览器迁移用）">' + ICO_UP + '导入备份</button>' +
      '      <span class="imp_tip" id="imp_tip"></span>' +
      '    </div>' +
      '    <input type="file" id="imp_file" accept=".txt,.text,.md,.markdown,.docx" hidden>' +
      '    <input type="file" id="imp_backup_file" accept=".json,application/json" hidden>' +
      '  </section>' +
      '  <section class="panel list_panel">' +
      '    <div class="list_head"><h2>选择要练习的文章</h2>' +
      (deleteMode ? '<span class="list_tip">删除模式已激活：点击文章卡片即可删除（内置文章不可删）</span>' : '') +
      '</div>' +
      '    <ul class="article_list">' + cards + '</ul>' +
      '  </section>' +
      '</main>' +
      '<footer class="home_footer">离线单机 Demo · 进度保存在本机浏览器 localStorage</footer>';

    /* 渲染删除后的提示（附「撤销」） */
    if (pendingNotice) {
      var tip = appEl.querySelector('#imp_tip');
      if (tip) {
        tip.className = /^⚠/.test(pendingNotice) ? 'imp_tip is_err' : 'imp_tip';
        tip.textContent = pendingNotice;
        if (pendingUndo && lastDeleted) {
          var ub = document.createElement('button');
          ub.className = 'undo';
          ub.id = 'undo_del';
          ub.textContent = '撤销';
          ub.addEventListener('click', undoDelete);
          tip.appendChild(ub);
        }
        if (pendingImportUndo) {
          var ib = document.createElement('button');
          ib.className = 'undo';
          ib.id = 'undo_import';
          ib.textContent = '撤销导入';
          ib.addEventListener('click', undoImport);
          tip.appendChild(ib);
        }
      }
    }
    pendingNotice = '';

    /* 「自定义文章」= 打开空白编辑框；「示例」= 打开编辑框并预填示例。
       两者都走同一个编辑器弹层（与卡片上的 ✎、导入文档解析结果共用） */
    appEl.querySelector('#imp_diy').addEventListener('click', function () {
      openEditor('import', null);
    });
    appEl.querySelector('#imp_sample').addEventListener('click', function () {
      openEditor('import', {
        title: '我的练习段落',
        author: '',
        text: '读书之法，在循序而渐进，熟读而精思。\n' +
              '凡读书，须要读得字字响亮，不可误一字，不可少一字，不可多一字，不可倒一字。'
      });
    });
    appEl.querySelector('#imp_file_btn').addEventListener('click', function () {
      var f = appEl.querySelector('#imp_file');
      if (f) f.click();
    });
    appEl.querySelector('#imp_file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) loadDocument(f);
      e.target.value = '';   // 允许连续选同一个文件
    });
    appEl.querySelector('#imp_export').addEventListener('click', exportBackup);
    appEl.querySelector('#imp_import').addEventListener('click', function () {
      var f = appEl.querySelector('#imp_backup_file');
      if (f) f.click();
    });
    appEl.querySelector('#imp_backup_file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) loadBackupFile(f);
    });

    /* 「删除文章」按钮：激活 / 退出删除模式 */
    appEl.querySelector('#imp_delmode').addEventListener('click', function () {
      deleteMode = !deleteMode;
      if (!deleteMode) setTip('已退出删除模式');
      viewHome();
      if (deleteMode) setTip('删除模式已激活：点击下面的文章卡片即可删除');
    });
    document.removeEventListener('keydown', escDeleteMode);   // 防重复绑定
    document.addEventListener('keydown', escDeleteMode);

    function enterArticle(id) { location.hash = '#/p/' + encodeURIComponent(id); }
    function removeArticle(id) {
      var a0 = findArticle(id);
      if (!a0) return;
      if (a0.builtin) { setTip('「' + a0.title + '」是内置文章，不可删除'); return; }
      // 删除模式下点卡片也先确认：误点一下不该直接没了
      confirmDelete(a0, function () { deleteArticles([a0.id]); });
    }
    appEl.querySelector('.article_list').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var card = e.target.closest && e.target.closest('.a_card');
      if (!card || e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      if (deleteMode) removeArticle(card.dataset.id); else enterArticle(card.dataset.id);
    });
    appEl.querySelector('.article_list').addEventListener('click', function (e) {
      var t = e.target;
      // 一律用 closest 解析，而不是直接读 e.target.dataset：
      // 按钮里可能有 <svg> 子元素（如 ✎ 图标），e.target 会是 svg 而不是 button
      var goBtn = t.closest && t.closest('[data-go]');
      if (goBtn) {
        if (deleteMode) return;          // 删除模式下不进练习
        location.hash = '#/p/' + encodeURIComponent(goBtn.getAttribute('data-go'));
        return;
      }
      var delBtn = t.closest && t.closest('[data-del]');
      if (delBtn) {
        var delArt = findArticle(delBtn.getAttribute('data-del'));
        if (delArt) confirmDelete(delArt, function () { deleteArticles([delArt.id]); });
        return;
      }
      var editBtn = t.closest && t.closest('[data-edit]');
      if (editBtn) {
        openEditor('edit', findArticle(editBtn.getAttribute('data-edit')));
        return;
      }
      var card = t.closest && t.closest('.a_card');
      if (!card || (t.closest && t.closest('button'))) return;
      if (deleteMode) removeArticle(card.dataset.id); else enterArticle(card.dataset.id);
    });
    window.scrollTo(0, 0);
  }

  /* Esc：弹层优先关闭；否则退出删除模式（只在主界面生效） */
  function escDeleteMode(e) {
    if (e.key !== 'Escape') return;
    if (editorEl) { closeEditor(); return; }   // 编辑弹层打开时，Esc 只关弹层
    if (!deleteMode) return;
    if (!appEl || appEl.className !== 'app_home') return;
    deleteMode = false;
    viewHome();
  }

  function exitDeleteMode() {
    document.removeEventListener('keydown', escDeleteMode);
    if (deleteMode) deleteMode = false;
  }

  function setTip(msg) {
    var e = appEl.querySelector('#imp_tip');
    if (!e) return;
    var m = msg || '';
    e.className = /^⚠/.test(m) ? 'imp_tip is_err' : 'imp_tip';
    e.textContent = m;
  }

  /* ---------------- 备份导出 / 导入（换浏览器 / 清缓存迁移） ----------------
     为什么需要：localStorage 按「浏览器 + 源」隔离，换浏览器就是一份空库。
     导出 = 一个 UTF-8 的 JSON 文件（不含 BOM）；导入 = 校验后做「合并」，
     绝不覆盖本机已有的文章正文，同 id 时只把更好的成绩并进来。
     全有或全无：任何一处校验不过就整份拒绝，本机数据一个字节都不动。 */
  function backupDateStamp() {
    var d = new Date();
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }

  function cleanCfg(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var c = {};
    if (raw.hint === 'always' || raw.hint === 'error' || raw.hint === 'off') c.hint = raw.hint;
    if (raw.sound === 0 || raw.sound === 1 || raw.sound === true || raw.sound === false) c.sound = raw.sound ? 1 : 0;
    if (isFiniteNum(raw.sound_volume) && raw.sound_volume <= 10) c.sound_volume = Math.floor(raw.sound_volume);
    if (typeof raw.sound_theme === 'string' && /^[0-3]$/.test(raw.sound_theme)) c.sound_theme = raw.sound_theme;
    if (typeof raw.sound2_theme === 'string' && /^[0-3]$/.test(raw.sound2_theme)) c.sound2_theme = raw.sound2_theme;
    if (typeof raw.bg === 'string' && /^[0-9a]?$/.test(raw.bg)) c.bg = raw.bg;
    if (typeof raw.dark === 'boolean') c.dark = raw.dark;
    if (isFiniteNum(raw.fontSize) && raw.fontSize === Math.floor(raw.fontSize) &&
        raw.fontSize >= 1 && raw.fontSize <= 9) c.fontSize = raw.fontSize;
    c.__font_scale = 'label';
    return c;
  }

  function exportBackup() {
    var imp = getImported(), prog = getProgress();
    var nProg = Object.keys(prog).length;
    if (!imp.length && !nProg) {
      setTip('本机还没有文章或练习记录，没有可导出的内容');
      return;
    }
    var payload = {
      app: BACKUP_APP, version: BACKUP_VER,
      exportedAt: new Date().toISOString(),
      articles: imp, progress: prog
    };
    var cfg = readJSON(CFG_KEY, null);
    if (cfg && typeof cfg === 'object') payload.cfg = cfg;

    var json = JSON.stringify(payload);
    var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    var name = '哪吒打字-备份-' + backupDateStamp() + '.json';
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    setTip('已导出 ' + imp.length + ' 篇文章、' + nProg + ' 条练习记录 →「' + name + '」');
  }

  function loadBackupFile(file) {
    if (file.size > BACKUP_MAX_BYTES) {
      pendingImportUndo = null;
      pendingNotice = '⚠ 备份文件超过 20MB，已拒绝导入（本机数据没有改动）';
      viewHome();
      return;
    }
    setTip('正在读取备份 ' + file.name + ' …');
    // 与导入 txt 同一套解码：UTF-8 严格解（自动去 BOM）→ 失败回退 GB18030（防记事本另存 ANSI）
    readPlain(file).then(function (text) {
      importBackup(text);
    }).catch(function (err) {
      pendingImportUndo = null;
      pendingNotice = '⚠ 读取备份失败：' + ((err && err.message) || err || '未知错误') + '（本机数据没有改动）';
      viewHome();
    });
  }

  function isFiniteNum(n) { return typeof n === 'number' && isFinite(n) && n >= 0; }

  function validBackupId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= 64 &&
      id !== '__proto__' && id !== 'constructor' && id !== 'prototype';
  }

  /* 文章：字段类型、字数上限、id 合法性全部校验；builtin 强制为 false（备份只装导入的文章） */
  function cleanBackupArticles(raw) {
    if (!Array.isArray(raw)) return null;
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var a = raw[i];
      if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
      if (!validBackupId(a.id) || typeof a.text !== 'string') return null;
      if (countChars(a.text) > MAX_CHARS) return null;
      var title = (typeof a.title === 'string' && a.title.trim()) ? a.title.trim().slice(0, 40) : '我的文章';
      var author = (typeof a.author === 'string' && a.author.trim()) ? a.author.trim().slice(0, 20) : '佚名';
      var source = (typeof a.source === 'string' && a.source.trim()) ? a.source.trim().slice(0, 20) : '自选导入';
      out.push({ id: a.id, title: title, author: author, source: source, builtin: false, text: a.text });
    }
    return out;
  }

  /* 进度记录：{ [id]: { done?, attempts?, best?: { speed, accuracy, duration, stars? } } } */
  function cleanBackupProgress(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var out = {};
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      var id = keys[i], rec = raw[id];
      if (!validBackupId(id)) return null;
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
      var r = {};
      if (rec.done !== undefined) {
        if (typeof rec.done !== 'boolean') return null;
        r.done = rec.done;
      }
      if (rec.attempts !== undefined) {
        if (!isFiniteNum(rec.attempts)) return null;
        r.attempts = Math.floor(rec.attempts);
      }
      if (rec.best !== undefined && rec.best !== null) {
        var b = rec.best;
        if (!b || typeof b !== 'object' || Array.isArray(b) ||
            !isFiniteNum(b.speed) || !isFiniteNum(b.accuracy) || !isFiniteNum(b.duration)) return null;
        var nb = { speed: b.speed, accuracy: b.accuracy, duration: b.duration };
        if (isFiniteNum(b.stars)) nb.stars = b.stars;
        r.best = nb;
      }
      out[id] = r;
    }
    return out;
  }

  function parseBackupText(text) {
    var s = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
    if (!s) return { error: '文件是空的' };
    var data;
    try { data = JSON.parse(s); }
    catch (e) { return { error: '文件内容不是有效的 JSON —— 可能没下载完整、被改坏了，或不是 UTF-8 编码' }; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: '这不是哪吒打字导出的备份文件' };
    if (data.app !== BACKUP_APP) return { error: '这不是哪吒打字导出的备份文件' };
    if (typeof data.version !== 'number' || data.version < 1 || data.version !== Math.floor(data.version)) {
      return { error: '备份文件缺少有效的版本信息' };
    }
    if (data.version > BACKUP_VER) {
      return { error: '备份来自更新版本的哪吒打字（格式 v' + data.version + '），当前版本读不了' };
    }
    var arts = cleanBackupArticles(data.articles === undefined ? [] : data.articles);
    if (!arts) return { error: '备份里的文章数据不完整或已损坏' };
    var prog = cleanBackupProgress(data.progress === undefined ? {} : data.progress);
    if (!prog) return { error: '备份里的练习记录格式不对' };
    return { data: { articles: arts, progress: prog, cfg: cleanCfg(data.cfg) } };
  }

  /* 合并规则（不破坏本机数据）：
       · 文章按 id 合并：本机已有的同 id 文章保留本机正文，不覆盖；只追加本机没有的
       · 进度按 id 合并：attempts 取较大值，done 取或，best 取成绩更好的一份
       · 设置只在「本机从未保存过设置」时套用备份里的
       · 写入失败（配额满）时回滚已写入的部分，并如实报错 */
  function importBackup(text) {
    var parsed = parseBackupText(text);
    if (parsed.error) {
      pendingImportUndo = null;
      pendingNotice = '⚠ 导入失败：' + parsed.error + '（本机数据没有改动）';
      viewHome();
      return;
    }
    var inc = parsed.data;
    var curArts = getImported(), curProg = getProgress();
    var beforeArts = JSON.stringify(curArts), beforeProg = JSON.stringify(curProg);

    var builtin = Object.create(null);
    (global.BUILTIN_ARTICLES || []).forEach(function (a) { builtin[a.id] = 1; });
    var have = Object.create(null);
    curArts.forEach(function (a) { have[a.id] = 1; });

    var merged = curArts.slice();
    var added = 0, dup = 0, skipped = 0;
    inc.articles.forEach(function (a) {
      if (have[a.id]) { dup++; return; }
      if (builtin[a.id]) { skipped++; return; }
      have[a.id] = 1;
      merged.push(a);
      added++;
    });

    var prog = {};
    Object.keys(curProg).forEach(function (k) { prog[k] = curProg[k]; });
    var newRec = 0, betterCnt = 0;
    Object.keys(inc.progress).forEach(function (id) {
      var rec = inc.progress[id], old = prog[id];
      if (!old) { prog[id] = rec; newRec++; return; }
      var oldBest = old.best, newBest = rec.best;
      var takeNew = !!newBest && (!oldBest || newBest.speed > oldBest.speed ||
        (newBest.speed === oldBest.speed && newBest.accuracy > oldBest.accuracy));
      var next = {
        done: !!(old.done || rec.done),
        attempts: Math.max(old.attempts || 0, rec.attempts || 0)
      };
      var best = takeNew ? newBest : oldBest;
      if (best) next.best = best;
      if (takeNew && oldBest) betterCnt++;
      if (JSON.stringify(next) !== JSON.stringify(old)) prog[id] = next;
    });

    // 清掉孤儿进度（文章已不在、也不是内置文章），避免越积越多
    var alive = Object.create(null);
    merged.forEach(function (a) { alive[a.id] = 1; });
    Object.keys(builtin).forEach(function (k) { alive[k] = 1; });
    Object.keys(prog).forEach(function (k) { if (!alive[k]) delete prog[k]; });

    if (!writeJSON(A_KEY, merged)) {
      pendingImportUndo = null;
      pendingNotice = '⚠ 导入失败：' + STORAGE_FULL_MSG.replace(/^⚠\s*/, '') + ' 本机数据没有改动';
      viewHome();
      return;
    }
    if (!writeJSON(P_KEY, prog)) {
      writeJSON(A_KEY, JSON.parse(beforeArts));   // 回滚文章
      pendingImportUndo = null;
      pendingNotice = '⚠ 导入失败：' + STORAGE_FULL_MSG.replace(/^⚠\s*/, '') + ' 本机数据没有改动';
      viewHome();
      return;
    }

    // 设置：本机从未保存过才套用
    if (inc.cfg && !readJSON(CFG_KEY, null)) writeJSON(CFG_KEY, inc.cfg);

    pendingImportUndo = (added || newRec || betterCnt) ? { articles: beforeArts, progress: beforeProg } : null;
    pendingUndo = false;
    if (!added && !newRec && !betterCnt) {
      pendingNotice = '备份与本机内容一致，没有需要合并的新内容';
      viewHome();
      return;
    }
    var parts = ['新增 ' + added + ' 篇'];
    if (dup) parts.push('已有 ' + dup + ' 篇保持不变');
    if (skipped) parts.push('跳过 ' + skipped + ' 篇');
    if (newRec) parts.push('新增练习记录 ' + newRec + ' 条');
    if (betterCnt) parts.push('刷新最好成绩 ' + betterCnt + ' 条');
    pendingNotice = '✅ 已从备份导入：' + parts.join('，');
    viewHome();
  }

  function undoImport() {
    if (!pendingImportUndo) return;
    var u = pendingImportUndo;
    pendingImportUndo = null;
    var ok1 = writeJSON(A_KEY, JSON.parse(u.articles));
    var ok2 = writeJSON(P_KEY, JSON.parse(u.progress));
    pendingUndo = false;
    pendingNotice = (ok1 && ok2)
      ? '已撤销导入，文章与练习记录恢复到导入前'
      : '⚠ 撤销没有完全成功：浏览器存储写入出错';
    viewHome();
  }

  /* ---------------- 文档导入（.txt / .md / .docx） ----------------
     读完直接打开编辑器弹层并预填解析结果，用户在弹层里校对后点「确认导入」入库。 */

  function loadDocument(file) {
    // 先挡住超大文件：读进内存再解析会把页面冻住很久（正常 5 万字文章不足 0.2MB）
    var isDocx = /\.docx$/i.test(String(file.name || ''));
    var limit = isDocx ? 20 * 1024 * 1024 : 5 * 1024 * 1024;
    if (file.size > limit) {
      setTip('⚠ 读取失败：文件太大（超过 ' + (limit / 1024 / 1024) + 'MB），已取消');
      return;
    }
    setTip('正在读取 ' + file.name + ' …');
    readArticleFile(file).then(function (r) {
      var got = [];
      if (r.title) got.push('标题《' + r.title + '》');
      if (r.author) got.push('作者 ' + r.author);
      setTip('已读取 ' + file.name + '：' +
        (got.length ? '自动抓到 ' + got.join('、') : '没识别出标题和作者') +
        '。可在编辑框里改，点「确认导入」入库。');
      openEditor('import', { title: r.title, author: r.author, text: r.body });
    }).catch(function (err) {
      setTip('⚠ 读取失败：' + ((err && err.message) || err || '未知错误'));
    });
  }

  function readArticleFile(file) {
    var name = String(file.name || '').toLowerCase();
    var p = /\.docx$/.test(name) ? readDocx(file) : readPlain(file);
    return p.then(guessMeta);
  }

  /* 纯文本：先按 UTF-8 严格解，失败则回退 GB18030（中文 txt 常见） */
  function readPlain(file) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onerror = function () { rej(new Error('文件读取失败')); };
      fr.onload = function () { res(decodeText(new Uint8Array(fr.result))); };
      fr.readAsArrayBuffer(file);
    });
  }

  function decodeText(buf) {
    if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(buf.subarray(3));
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
    catch (e) { /* 不是 UTF-8，往下走 */ }
    try { return new TextDecoder('gb18030').decode(buf); }
    catch (e2) { return new TextDecoder('utf-8').decode(buf); }
  }

  /* docx = zip；不引第三方库，用浏览器原生 DecompressionStream 解压 word/document.xml */
  function readDocx(file) {
    return file.arrayBuffer().then(function (ab) {
      var buf = new Uint8Array(ab);
      var entry = findZipEntry(buf, 'word/document.xml');
      if (!entry) throw new Error('不是有效的 .docx 文件');
      if (entry.method === 0) return new TextDecoder('utf-8').decode(entry.data);
      if (entry.method !== 8) throw new Error('不支持的压缩方式（' + entry.method + '）');
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('当前浏览器不支持解压 docx，请改用 .txt');
      }
      return new Response(new Blob([entry.data]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw')))
        .arrayBuffer().then(function (out) { return new TextDecoder('utf-8').decode(out); });
    }).then(docxXmlToText);
  }

  /* 极简 ZIP 定位：从 EOCD 找到中央目录，按名字取一条记录的原始数据 */
  function findZipEntry(buf, want) {
    var dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    var eocd = -1, min = Math.max(0, buf.length - 65558);
    for (var i = buf.length - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    var count = dv.getUint16(eocd + 10, true);
    var p = dv.getUint32(eocd + 16, true);
    for (var n = 0; n < count; n++) {
      if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true);
      var csize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var cmtLen = dv.getUint16(p + 32, true);
      var lOff = dv.getUint32(p + 42, true);
      var name = new TextDecoder('utf-8').decode(buf.subarray(p + 46, p + 46 + nameLen));
      if (name === want) {
        var lp = lOff;
        if (lp + 30 > buf.length) return null;
        var dataStart = lp + 30 + dv.getUint16(lp + 26, true) + dv.getUint16(lp + 28, true);
        return { method: method, data: buf.subarray(dataStart, dataStart + csize) };
      }
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return null;
  }

  function docxXmlToText(xml) {
    var s = String(xml || '')
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n');
    var out = s.split('\n').map(function (line) {
      var ts = line.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [];
      return ts.map(function (t) {
        return t.replace(/^<w:t[^>]*>/, '').replace(/<\/w:t>$/, '')
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      }).join('');
    }).join('\n');
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  /* 自动抓取标题 / 作者：
     规则 —— 首个非空行若「不太长（≤40）且不以句末标点结尾」视为标题；
     紧接着的下一个非空行若「更短（≤24）且同样不以句末标点结尾」视为作者；
     其余全部作为正文。识别不出来就整体当正文，标题作者留空由用户填。 */
  var NO_END = /[。！？；…!?;,.，、：:]$/;
  function guessMeta(raw) {
    var text = String(raw || '').replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var idx = [];
    for (var i = 0; i < lines.length && idx.length < 6; i++) {
      if (lines[i].trim()) idx.push(i);
    }
    var title = '', author = '', start = 0;
    var l1 = idx.length ? lines[idx[0]].trim() : '';
    var l2 = idx.length > 1 ? lines[idx[1]].trim() : '';
    if (l1 && l1.replace(/\s/g, '').length <= 40 && !NO_END.test(l1)) {
      title = cleanTitle(l1);
      start = idx[0] + 1;
      if (l2 && l2.replace(/\s/g, '').length <= 24 && !NO_END.test(l2) && !/^\d+/.test(l2)) {
        author = cleanAuthor(l2);
        start = idx[1] + 1;
      }
    }
    var body = lines.slice(start).join('\n').trim();
    if (!body) { body = text.trim(); title = ''; author = ''; }
    return { title: title, author: author, body: body };
  }

  function cleanTitle(s) {
    return s.replace(/^\s*[#>*\-\s]+/, '')
      .replace(/^\s*(标题|题目|文章名|篇名)\s*[:：]\s*/, '')
      .replace(/^《/, '').replace(/》$/, '')
      .trim().slice(0, 40);
  }

  function cleanAuthor(s) {
    return s.replace(/^\s*[#>*\-\s]+/, '')
      .replace(/^\s*(作者|作\s*者|文\/|by)\s*[:：]?\s*/i, '')
      .replace(/^[—–\-]{1,}\s*/, '').replace(/\s*[—–\-]{1,}$/, '')
      .replace(/^\s*\[/, '').replace(/\]\s*$/, '')
      .trim().slice(0, 20);
  }

  /* 四个组块按钮里的「自定义文章 / 示例 / 导入文档」都直接开这个弹层，
     真正的入库动作发生在弹层的「确认导入」上 —— 那是入库前最后一次校对/编辑的机会。 */

  /* ---------------- 文章编辑弹层（导入确认 / 列表内编辑 共用一套） ----------------
     mode='import'：src 为 null → 空白（自定义文章）；src 有值 → 预填（示例 / 导入文档解析结果）
     mode='edit'  ：src = 要编辑的文章，保存后原地更新（id 不变 → 进度与最好成绩都保留） */
  var editorEl = null, editorMode = null, editorId = null;

  function openEditor(mode, src) {
    closeEditor();
    editorMode = mode;
    var isEdit = (mode === 'edit');
    editorId = (isEdit && src) ? src.id : null;

    var title = src ? (src.title || '') : '';
    var author = src ? (src.author || '') : '';
    var text = src ? (src.text || '') : '';

    var mask = el('div', 'editor_mask');
    mask.id = 'editor_mask';
    mask.innerHTML =
      '<div class="editor_box" role="dialog" aria-modal="true" aria-label="' +
        (isEdit ? '编辑文章' : '确认导入') + '">' +
      '  <div class="editor_head">' +
      '    <h3>' + (isEdit ? '编辑文章' : '确认导入') + '</h3>' +
      '    <button class="editor_close" id="ed_close" title="关闭（Esc）" aria-label="关闭">&times;</button>' +
      '  </div>' +
      '  <div class="editor_body">' +
      '    <div class="editor_row">' +
      '      <input id="ed_title" placeholder="标题（可留空）" maxlength="40">' +
      '      <input id="ed_author" placeholder="作者（可留空）" maxlength="20">' +
      '    </div>' +
      '    <textarea id="ed_text" class="editor_text" spellcheck="false"' +
      '      placeholder="文章正文，用换行分段……"></textarea>' +
      '    <div class="editor_meta">' +
      '      <span class="imp_count" id="ed_count">0 字</span>' +
      '      <span class="editor_hint">' +
             (isEdit ? '保存后练习进度与最好成绩都会保留' : '入库前最后一次校对的机会')
           + '</span>' +
      '    </div>' +
      '    <div class="editor_note" id="ed_note"></div>' +
      '    <div class="editor_err" id="ed_err"></div>' +
      '  </div>' +
      '  <div class="editor_foot">' +
      '    <button class="btn btn-quiet" id="ed_strip" type="button"' +
      '      title="把半角符号转成中文全角，并删掉键盘打不出来的字符（箭头、★、①②、emoji、零宽字符等）">' +
      '      <svg class="btn-ico" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '        <path d="M6.6 2.4 7.6 5.6 10.8 6.6 7.6 7.6 6.6 10.8 5.6 7.6 2.4 6.6 5.6 5.6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>' +
      '        <path d="M12.2 9.4 12.7 11 14.3 11.5 12.7 12 12.2 13.6 11.7 12 10.1 11.5 11.7 11Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>' +
      '      </svg>清理特殊符号</button>' +
      '    <button class="btn" id="ed_cancel">取消</button>' +
      '    <button class="btn btn-primary" id="ed_save">' + (isEdit ? '保存修改' : '确认导入') + '</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(mask);
    editorEl = mask;

    mask.querySelector('#ed_title').value = title || '';
    mask.querySelector('#ed_author').value = author || '';
    var ta = mask.querySelector('#ed_text');
    ta.value = text || '';
    updateEditorCount();
    refreshEditorNote();   // 导入的文档里若已有打不出的符号，打开就提醒

    ta.addEventListener('input', onEditorInput);
    mask.querySelector('#ed_close').addEventListener('click', closeEditor);
    mask.querySelector('#ed_cancel').addEventListener('click', closeEditor);
    mask.querySelector('#ed_save').addEventListener('click', saveEditor);
    mask.querySelector('#ed_strip').addEventListener('click', stripEditor);
    mask.addEventListener('keydown', function (e) { global.Util.trapTab(mask, e); });

    setTimeout(function () {
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
    }, 30);
  }

  function closeEditor() {
    clearTimeout(noteTimer);
    if (editorEl && editorEl.parentNode) editorEl.parentNode.removeChild(editorEl);
    editorEl = null;
    editorMode = null;
    editorId = null;
    stripUndo = null;
  }

  function updateEditorCount() {
    if (!editorEl) return;
    var ta = editorEl.querySelector('#ed_text');
    var n = countChars(global.Util.toChinesePunct(ta.value || ''));
    var c = editorEl.querySelector('#ed_count');
    c.textContent = n + ' 字' + (n > WARN_CHARS ? '（长文）' : '');
    c.className = 'imp_count' + (n > MAX_CHARS ? ' over' : (n > WARN_CHARS ? ' warn' : ''));
  }

  /* ---------------- 「清理符号」----------------
     一次做两件事，顺序不能反：
       ① 半角符号 → 中文全角（复用入库时那套 toChinesePunct，规则唯一、幂等）
       ② 删掉键盘打不出来的字符（箭头 / ★ / ①② / emoji / 零宽字符…）
     为什么需要②：判分是逐位比对，文章里只要混进一个 →，这一位就永远打不对，整篇卡死。
     为什么先①后②：① 会把 `...` 变成 `……`、`--` 变成 `——`，先转完再按白名单过一遍才干净。 */
  var stripUndo = null;   // { text, start, end } —— 只保留最近一次，供「撤销」
  var noteTimer = null;   // 实时检测的防抖定时器

  function onEditorInput() {
    // 手动改过正文就不再允许「撤销清理」，否则会盖掉用户新输入的内容
    stripUndo = null;
    updateEditorCount();
    clearTimeout(noteTimer);
    noteTimer = setTimeout(refreshEditorNote, 300);   // 防抖：长文每次按键都扫全文太贵
  }

  /* 主动提示：正文里一旦有键盘打不出来的字符，就在提示行里喊一声，
     否则用户根本不知道该去点「清理特殊符号」。 */
  function refreshEditorNote() {
    if (!editorEl || stripUndo) return;    // 有清理结果待撤销时不要盖掉它
    var note = editorEl.querySelector('#ed_note');
    if (!note) return;
    var bad = global.Util.countUntypeable(editorEl.querySelector('#ed_text').value || '');
    if (!bad) { note.className = 'editor_note'; note.textContent = ''; return; }
    note.className = 'editor_note is_warn';
    note.textContent = '检测到 ' + bad + ' 个键盘打不出来的符号，点下方「清理特殊符号」一键处理';
  }

  function stripEditor() {
    if (!editorEl) return;
    clearTimeout(noteTimer);
    var ta = editorEl.querySelector('#ed_text');
    var note = editorEl.querySelector('#ed_note');
    var src = ta.value || '';

    var halfN = global.Util.countHalfPunct(src);
    var converted = global.Util.toChinesePunct(src);
    var res = global.Util.stripUntypeable(converted);

    if (!halfN && !res.count) {
      stripUndo = null;
      note.className = 'editor_note is_empty';
      note.textContent = '正文里没有半角符号，也没有键盘打不出来的字符';
      return;
    }

    stripUndo = { text: src, start: ta.selectionStart, end: ta.selectionEnd };
    ta.value = res.text;
    updateEditorCount();

    var parts = [];
    if (halfN) parts.push('半角符号转中文全角 ' + halfN + ' 个');
    if (res.count) parts.push('清除打不出的符号 ' + res.count + ' 个：' + describeRemoved(res.removed));
    note.className = 'editor_note is_ok';
    note.textContent = parts.join('；');

    var b = document.createElement('button');
    b.className = 'editor_undo';
    b.id = 'ed_strip_undo';
    b.type = 'button';
    b.textContent = '撤销';
    b.addEventListener('click', undoStrip);
    note.appendChild(b);
  }

  function describeRemoved(list) {
    var parts = list.slice(0, 8).map(function (r) {
      return fmtChar(r.ch) + (r.count > 1 ? '×' + r.count : '');
    });
    if (list.length > 8) parts.push('…等 ' + list.length + ' 种');
    return parts.join(' ');
  }

  /* 不可见字符（零宽 / BOM / 控制符）直接显示会像「什么都没删」，改显码位 */
  function fmtChar(ch) {
    var p = ch.codePointAt(0);
    var invisible = p < 0x20 || (p >= 0x7F && p <= 0xA0) ||
      (p >= 0x200B && p <= 0x200F) || p === 0x2060 || p === 0xFEFF;
    return invisible ? 'U+' + p.toString(16).toUpperCase() : ch;
  }

  function undoStrip() {
    if (!editorEl || !stripUndo) return;
    clearTimeout(noteTimer);
    var ta = editorEl.querySelector('#ed_text');
    ta.value = stripUndo.text;
    try { ta.setSelectionRange(stripUndo.start, stripUndo.end); } catch (e) {}
    stripUndo = null;
    updateEditorCount();
    var note = editorEl.querySelector('#ed_note');
    note.className = 'editor_note is_empty';
    note.textContent = '已恢复清理前的内容';
  }

  function saveEditor() {
    if (!editorEl) return;
    var errEl = editorEl.querySelector('#ed_err');
    var titleEl = editorEl.querySelector('#ed_title');
    var authorEl = editorEl.querySelector('#ed_author');
    var ta = editorEl.querySelector('#ed_text');

    var title = (titleEl.value || '').trim().slice(0, 40);
    var author = (authorEl.value || '').trim().slice(0, 20);
    var text = (ta.value || '').replace(/\r\n?/g, '\n').replace(/\n{2,}/g, '\n').trim();
    text = global.Util.toChinesePunct(text);   // 与导入同一套规则（幂等）

    if (text.replace(/\s/g, '').length < 2) {
      errEl.textContent = '⚠ 正文至少 2 个字';
      ta.focus();
      return;
    }
    var n = countChars(text);
    if (n > MAX_CHARS) {
      errEl.textContent = '⚠ 共 ' + n + ' 字，超出上限 ' + MAX_CHARS + ' 字，请拆分后再导入';
      return;
    }
    errEl.textContent = '';

    if (editorMode === 'edit') {
      var cur = findArticle(editorId);
      if (!cur || cur.builtin) { errEl.textContent = '⚠ 这篇文章不可编辑'; return; }
      var list = getImported();
      var found = false;
      for (var i = 0; i < list.length; i++) {
        if (list[i].id !== editorId) continue;
        list[i].title = title || list[i].title || ('我的文章 ' + new Date().toLocaleDateString());
        list[i].author = author || list[i].author || '佚名';
        list[i].text = text;
        found = true;
        break;
      }
      if (!found) { errEl.textContent = '⚠ 找不到这篇文章，可能已被删除；请关闭后重试'; return; }
      // 存不进去就别关弹层、别报「已保存」——配额满时必须让用户看得见
      if (!saveImported(list)) { errEl.textContent = STORAGE_FULL_MSG; return; }
      pendingImportUndo = null;
      closeEditor();
      viewHome();
      setTip('已保存「' + (title || cur.title) + '」，' + n + ' 字；练习进度与最好成绩都保留');
      return;
    }

    var art = {
      id: newArticleId(),
      title: title || ('我的文章 ' + new Date().toLocaleDateString()),
      author: author || '佚名',
      source: '自选导入',
      builtin: false,
      text: text
    };
    var imp = getImported();
    imp.unshift(art);
    if (!saveImported(imp)) { errEl.textContent = STORAGE_FULL_MSG; return; }
    pendingImportUndo = null;
    closeEditor();
    viewHome();
    setTip('已导入「' + art.title + '」，' + n + ' 字' +
           (n > WARN_CHARS ? '（长文，练习时间较长，可随时退出）' : ''));
  }

  /* ---------------- 练习界面 ---------------- */
  function viewPractice(id) {
    closeEditor();
    var art = findArticle(id);
    if (!art) { location.hash = '#/'; return; }
    exitDeleteMode();          // 进入练习页时清掉删除模式状态与监听
    currentId = id;
    appEl.className = 'app_level';
    appEl.innerHTML = '';
    var root = el('div', 'level_wrap');
    appEl.appendChild(root);

    global.Engine.mount(root, art, {
      // 底栏「上一关 / 下一关」= 列表里相邻的文章（对齐原站底栏按钮文案与位置）
      onPrev: (function () {
        var l = allArticles(), i = l.findIndex(function (a) { return a.id === id; });
        var p = i > 0 ? l[i - 1] : null;
        return p ? function () { location.hash = '#/p/' + encodeURIComponent(p.id); } : null;
      })(),
      onNext: (function () {
        var l = allArticles(), i = l.findIndex(function (a) { return a.id === id; });
        var n = i >= 0 && i < l.length - 1 ? l[i + 1] : null;
        return n ? function () { location.hash = '#/p/' + encodeURIComponent(n.id); } : null;
      })(),
      onFinish: function (stats) {
        var prog = getProgress();
        var rec = prog[id] || { attempts: 0 };
        rec.done = true;
        rec.attempts = (rec.attempts || 0) + 1;
        var stars = global.Result.starsOf(stats);
        if (!rec.best || stats.speed > rec.best.speed ||
            (stats.speed === rec.best.speed && stats.accuracy > rec.best.accuracy)) {
          rec.best = { speed: stats.speed, accuracy: stats.accuracy, duration: stats.duration, stars: stars };
        }
        prog[id] = rec;
        var saved = setProgress(prog);
        lastResult = { stats: stats, id: id, storageWarn: !saved };
        location.hash = '#/r/' + encodeURIComponent(id);
      },
      onExit: function () { location.hash = '#/'; }
    });

    // 首次交互解锁音频（只在启动时挂一次，别每次进练习都堆一对全局监听）
    setUnloadGuard(true);      // 练习中刷新/关页先拦一道
    window.scrollTo(0, 0);
  }

  /* ---------------- 结算界面 ---------------- */
  function viewResult(id) {
    if (global.Engine) global.Engine.destroy();
    setUnloadGuard(false);
    var art = findArticle(id);
    if (!art || !lastResult) { location.hash = '#/'; return; }
    var stats = lastResult.stats;

    var list = allArticles();
    var idx = list.findIndex(function (a) { return a.id === id; });
    var next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;

    appEl.className = 'app_result';
    appEl.innerHTML = '';
    var box = el('div', 'result_host');
    appEl.appendChild(box);
    box.style.maxWidth = '1100px';
    box.style.margin = '0 auto';

    global.Result.render(box, art, stats, { hasNext: !!next });

    // 成绩没存进去（存储写满）时必须明说，否则用户以为已经记录
    if (lastResult.storageWarn) {
      box.insertBefore(
        el('div', 'result_warn', '⚠ 浏览器存储空间已满，这次的成绩没能保存。建议先回主页删掉几篇不用的文章。'),
        box.firstChild);
    }

    appEl.querySelector('#rs_next').addEventListener('click', function () {
      if (next) location.hash = '#/p/' + encodeURIComponent(next.id);
    });
    appEl.querySelector('#rs_retry').addEventListener('click', function () {
      location.hash = '#/p/' + encodeURIComponent(id);
    });
    appEl.querySelector('#rs_home').addEventListener('click', function () {
      location.hash = '#/';
    });
    window.scrollTo(0, 0);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    appEl = document.getElementById('app');
    // 首次用户手势时创建/恢复 AudioContext（挂一次即可，避免随进出练习页重复累积监听）
    var unlock = function () {
      global.Sfx.unlock();
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
    };
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
    // 同一个浏览器开了多个标签页时：别的标签改了文章/进度/设置，主页跟着刷新，
    // 避免这边显示旧列表（编辑/导入/删除前都会重读最新数据，不会互相覆盖）。
    // 弹层打开期间不打断；练习页不打断。
    window.addEventListener('storage', function (e) {
      if (!e || (e.key !== A_KEY && e.key !== P_KEY && e.key !== CFG_KEY)) return;
      if (editorEl || global.Util.isConfirmOpen()) return;
      if (appEl && appEl.className === 'app_home') viewHome();
    });
    window.addEventListener('hashchange', route);
    route();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  global.App = { route: route, allArticles: allArticles, getProgress: getProgress };
})(window);
