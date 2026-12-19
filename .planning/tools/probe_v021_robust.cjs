/* probe_v021_robust.cjs —— v0.21「长期稳定 / 数据不丢」专项验证
   ① 多打/同长度替换：records 正确同步，不把多打的字算成错误
   ② 完成回调泄漏：finish 后 220ms 内离开 → 不再被硬拽去结算页
   ③ 结算页标题转义：<img onerror> 不执行（XSS）
   ④ 存档损坏：不崩、不丢原文（_corrupt 另存），类型不对也不崩
   ⑤ 删除 / 撤销写入失败：回滚并如实报错，文章与进度都还在
   ⑥ 新文章 id 不撞车（同一毫秒连建两篇也能共存）
   ⑦ 弹窗焦点圈定：Tab 不跑到背后页面
   ⑧ 畸形 hash 容错：不白屏
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v021_robust.cjs */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const EXE = (function () {
  var p = path.join(process.env.HOME || '', 'AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe');
  if (require('fs').existsSync(p)) return p;
  var cand = [process.env.NZD_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  for (var i = 0; i < cand.length; i++) if (cand[i] && require('fs').existsSync(cand[i])) return cand[i];
  return p;
})();
const BASE = 'http://127.0.0.1:8899/index.html';
const TEXT = '春眠不觉晓，处处闻啼鸟。\n夜来风雨声，花落知多少。';

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✅ ' + name); }
  else { FAIL++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

async function fresh(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  return { ctx, page, errors };
}

async function seedAndEnter(page, text) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(t => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'u_r1', title: '测试文', author: '佚名', source: '自选导入', builtin: false, text: t }
    ]));
  }, text);
  await page.goto(BASE + '#/p/u_r1', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.level_para_line', { timeout: 10000 });
  await page.waitForTimeout(300);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });

  /* ============ ① 多打 / 同长度替换 ============ */
  console.log('\n=== ① 多打字符 / 同长度替换 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await seedAndEnter(page, TEXT);
    const n0 = await page.evaluate(() => ({
      perLine: window.Engine.viewLines[0].length,
      line: window.Engine.viewLines[0].map(u => u.ch).join('')
    }));
    const res = await page.evaluate(([line]) => {
      const inp = document.querySelectorAll('.level_para_line .input_box')[0];
      inp.focus();
      inp.value = line + '多余';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const recs = window.Engine.records[0] || [];
      return {
        recLen: recs.length,
        allOk: recs.every(r => r.ok),
        good: recs.filter(r => r.ok).length,
        wrong: recs.filter(r => !r.ok).length
      };
    }, [n0.line]);
    ok('多打的字不写进本行记录（记录长度 = 本行字数）', res.recLen === n0.perLine, JSON.stringify(res) + ' per=' + n0.perLine);
    ok('本行记录全部判对、没有把多打的字算成错', res.allOk && res.good === n0.perLine && res.wrong === 0, JSON.stringify(res));
    await page.waitForTimeout(120);
    const carried = await page.evaluate(() => {
      const ins = document.querySelectorAll('.level_para_line .input_box');
      return { next: ins[1] ? ins[1].value : null, cur: ins[0].value };
    });
    ok('多打的「多余」只带进下一行空行，本行只留刚好打满的内容',
      carried.next === '多余' && carried.cur === n0.line, JSON.stringify(carried));
    ok('控制台 0 报错（多打）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await fresh(browser);
    await seedAndEnter(page, TEXT);
    const res = await page.evaluate(() => {
      const inp = document.querySelectorAll('.level_para_line .input_box')[0];
      inp.focus();
      inp.value = '秋';                       // 错字（汉字，不会被「拉丁字母结尾」跳过）
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const before = JSON.parse(JSON.stringify(window.Engine.records[0]));
      inp.value = '春';                       // 同长度改成正确的字
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const after = JSON.parse(JSON.stringify(window.Engine.records[0]));
      const s = window.Engine.stats();
      return { before, after, wrong: s.wrong, correct: s.correct };
    });
    ok('同长度改成正确的字后 records 同步更新', res.after.length === 1 && res.after[0].ok === true && res.after[0].ch === '春',
      JSON.stringify(res));
    ok('统计里的错误数归零（旧实现仍记 1 错）', res.wrong === 0 && res.correct === 1, JSON.stringify({ w: res.wrong, c: res.correct }));
    ok('控制台 0 报错（替换）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ② 完成回调泄漏 ============ */
  console.log('\n=== ② finish 后立刻离开不被拽回结算页 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await seedAndEnter(page, TEXT);
    await page.evaluate(() => {
      window.Engine.beginIfNeeded();
      window.Engine.finish();          // 正常会在 220ms 后跳 #/r/u_r1
      location.hash = '#/';            // 220ms 内用户自己返回主页
    });
    await page.waitForTimeout(450);
    const st = await page.evaluate(() => ({ hash: location.hash, home: !!document.querySelector('#imp_export') }));
    ok('留在主页，没有被 220ms 后的 onFinish 拽去结算页', st.hash === '#/' && st.home, JSON.stringify(st));
    ok('控制台 0 报错（finish）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ③ 结算页标题转义 ============ */
  console.log('\n=== ③ 结算页标题转义 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    const r = await page.evaluate(() => {
      const box = document.createElement('div');
      document.body.appendChild(box);
      window.Result.render(box, { title: '<img src=x onerror="window.__xss=1">' },
        { accuracy: 90, speed: 50, duration: 12, total: 100 }, { hasNext: false });
      return {
        img: box.querySelectorAll('img').length,
        xss: window.__xss || 0,
        text: box.querySelector('.result_sub') ? box.querySelector('.result_sub').textContent : '',
        html: box.querySelector('.result_sub') ? box.querySelector('.result_sub').innerHTML : ''
      };
    });
    ok('标题里的 <img> 不会变成真实元素 / 不执行脚本', r.img === 0 && r.xss === 0, JSON.stringify(r));
    ok('标题按纯文本显示，UI 结构不被注入打断', r.text.includes('<img src=x') && r.html.includes('&lt;img'), r.html);
    ok('控制台 0 报错（转义）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ④ 存档损坏 ============ */
  console.log('\n=== ④ 存档损坏 / 类型不对 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    const nBuiltin = await page.evaluate(() => (globalThis.BUILTIN_ARTICLES || []).length);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('nzd_articles_v1', '{坏掉的 JSON');
      localStorage.setItem('nzd_progress_v1', '"not-an-object"');
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.article_list');
    const r1 = await page.evaluate(() => ({
      cards: document.querySelectorAll('.a_card').length,
      corrupt: localStorage.getItem('nzd_articles_v1_corrupt'),
      rawKept: localStorage.getItem('nzd_articles_v1')
    }));
    ok('损坏存档不崩，内置文章照常显示', r1.cards === nBuiltin, JSON.stringify(r1));
    ok('损坏原文被另存到 _corrupt，且原键也没被清掉', r1.corrupt === '{坏掉的 JSON' && r1.rawKept === '{坏掉的 JSON', JSON.stringify(r1));

    await page.evaluate(() => {
      localStorage.setItem('nzd_articles_v1', '{"not":"array"}');
      localStorage.setItem('nzd_progress_v1', 'null');
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.article_list');
    const r2 = await page.evaluate(() => ({ cards: document.querySelectorAll('.a_card').length }));
    ok('类型不对（数组位置是对象 / null）也不崩', r2.cards === nBuiltin, JSON.stringify(r2));
    ok('控制台 0 报错（损坏存档）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ⑤ 删除 / 撤销写入失败回滚 ============ */
  console.log('\n=== ⑤ 删除 / 撤销写入失败回滚 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(t => {
      localStorage.clear();
      localStorage.setItem('nzd_articles_v1', JSON.stringify([
        { id: 'u_d1', title: '要删的文', author: '佚名', source: '自选导入', builtin: false, text: t }
      ]));
      localStorage.setItem('nzd_progress_v1', JSON.stringify({ u_d1: { done: true, attempts: 1, best: { speed: 50, accuracy: 90, duration: 20 } } }));
    }, TEXT);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.a_card[data-id="u_d1"]');

    // (a) 写文章失败 → 直接失败，文章/进度原样
    await page.evaluate(() => {
      window.__origSet = Storage.prototype.setItem;
      window.__failKey = 'nzd_articles_v1';
      Storage.prototype.setItem = function (k, v) {
        if (k === window.__failKey) throw new DOMException('quota', 'QuotaExceededError');
        return window.__origSet.call(this, k, v);
      };
    });
    await page.click('.a_card[data-id="u_d1"] [data-del]');
    await page.waitForSelector('.confirm_mask');
    await page.click('.confirm_mask [data-cf="ok"]');
    await page.waitForTimeout(150);
    const a = await page.evaluate(() => ({
      arts: JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]').map(x => x.id),
      prog: Object.keys(JSON.parse(localStorage.getItem('nzd_progress_v1') || '{}')),
      tip: (document.querySelector('#imp_tip') || {}).textContent || '',
      cards: document.querySelectorAll('.a_card[data-id="u_d1"]').length
    }));
    ok('写文章失败：提示删除失败、文章进度都还在', /删除失败/.test(a.tip) && a.arts.includes('u_d1') && a.prog.includes('u_d1') && a.cards === 1, JSON.stringify(a));

    // (b) 写文章成功、写进度失败 → 文章要回滚
    await page.evaluate(() => { window.__failKey = 'nzd_progress_v1'; });
    await page.click('.a_card[data-id="u_d1"] [data-del]');
    await page.waitForSelector('.confirm_mask');
    await page.click('.confirm_mask [data-cf="ok"]');
    await page.waitForTimeout(150);
    const b = await page.evaluate(() => ({
      arts: JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]').map(x => x.id),
      prog: Object.keys(JSON.parse(localStorage.getItem('nzd_progress_v1') || '{}')),
      tip: (document.querySelector('#imp_tip') || {}).textContent || '',
      cards: document.querySelectorAll('.a_card[data-id="u_d1"]').length
    }));
    ok('进度写失败：文章回滚、进度未删、如实报错', /删除失败/.test(b.tip) && b.arts.includes('u_d1') && b.prog.includes('u_d1') && b.cards === 1, JSON.stringify(b));

    // 恢复正常，确认正常删除仍可用
    await page.evaluate(() => { Storage.prototype.setItem = window.__origSet; });
    await page.click('.a_card[data-id="u_d1"] [data-del]');
    await page.waitForSelector('.confirm_mask');
    await page.click('.confirm_mask [data-cf="ok"]');
    await page.waitForTimeout(150);
    const c = await page.evaluate(() => ({
      arts: JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]').length,
      undo: !!document.querySelector('#undo_del')
    }));
    ok('恢复后正常删除成功并带撤销', c.arts === 0 && c.undo, JSON.stringify(c));

    // (c) 撤销时写入失败 → 提示撤销失败，文章仍处于已删除状态（不谎报恢复）
    await page.evaluate(() => {
      window.__failKey = 'nzd_articles_v1';
      Storage.prototype.setItem = function (k, v) {
        if (k === window.__failKey) throw new DOMException('quota', 'QuotaExceededError');
        return window.__origSet.call(this, k, v);
      };
    });
    await page.click('#undo_del');
    await page.waitForTimeout(150);
    const d = await page.evaluate(() => ({
      arts: JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]').length,
      tip: (document.querySelector('#imp_tip') || {}).textContent || ''
    }));
    ok('撤销写入失败：如实报「撤销失败」，不谎报已恢复', /撤销失败/.test(d.tip) && d.arts === 0, JSON.stringify(d));
    await page.evaluate(() => { Storage.prototype.setItem = window.__origSet; });
    ok('控制台 0 报错（删除回滚）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ⑥ 新文章 id 不撞车 ============ */
  console.log('\n=== ⑥ 同一毫秒连建两篇 id 不撞车 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#imp_diy');
    const ids = [];
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => { Date.now = () => 1700000000000; });   // 冻住时间
      await page.click('#imp_diy');
      await page.waitForSelector('#editor_mask');
      await page.fill('#ed_title', '并发测试' + i);
      await page.fill('#ed_text', '第一行测试文本内容\n第二行测试文本内容');
      await page.click('#ed_save');
      await page.waitForSelector('#imp_diy');
      const list = await page.evaluate(() => JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]').map(a => a.id));
      ids.push(list[0]);
    }
    ok('同一毫秒建的两篇文章 id 不同、都保存下来了', ids.length === 2 && ids[0] !== ids[1] && /^u_/.test(ids[0]) && /^u_/.test(ids[1]), JSON.stringify(ids));
    const cnt = await page.evaluate(() => JSON.parse(localStorage.getItem('nzd_articles_v1')).length);
    ok('两篇都在库里', cnt === 2, String(cnt));
    ok('控制台 0 报错（id）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ⑦ 弹窗焦点圈定 ============ */
  console.log('\n=== ⑦ 弹窗焦点圈定 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(t => {
      localStorage.clear();
      localStorage.setItem('nzd_articles_v1', JSON.stringify([
        { id: 'u_f1', title: '焦点测试', author: '佚名', source: '自选导入', builtin: false, text: t }
      ]));
    }, TEXT);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#imp_diy');
    await page.click('#imp_diy');
    await page.waitForSelector('#editor_mask');
    await page.waitForTimeout(80);
    // 最后一个按钮 Tab → 回到弹窗第一个可聚焦元素
    await page.focus('#ed_save');
    await page.keyboard.press('Tab');
    const t1 = await page.evaluate(() => ({ id: document.activeElement.id, inMask: !!document.activeElement.closest('#editor_mask') }));
    ok('编辑弹层：末尾 Tab 回卷到弹层内第一个元素', t1.inMask && t1.id === 'ed_close', JSON.stringify(t1));
    await page.focus('#ed_close');
    await page.keyboard.press('Shift+Tab');
    const t2 = await page.evaluate(() => ({ id: document.activeElement.id, inMask: !!document.activeElement.closest('#editor_mask') }));
    ok('编辑弹层：开头 Shift+Tab 回卷到弹层内最后一个元素', t2.inMask && t2.id === 'ed_save', JSON.stringify(t2));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
    ok('Esc 仍能正常关闭编辑弹层', !(await page.$('#editor_mask')));

    // 确认弹窗
    await page.click('.a_card[data-id="u_f1"] [data-del]');
    await page.waitForSelector('.confirm_mask');
    await page.waitForTimeout(60);
    await page.focus('.confirm_mask [data-cf="cancel"]');
    await page.keyboard.press('Shift+Tab');
    const t3 = await page.evaluate(() => ({ cf: document.activeElement.getAttribute('data-cf'), inMask: !!document.activeElement.closest('.confirm_mask') }));
    ok('确认弹窗：Shift+Tab 在弹窗内回卷（不跑到背后页面）', t3.inMask && t3.cf === 'ok', JSON.stringify(t3));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
    ok('Esc 仍能取消确认弹窗（文章未删）', !(await page.$('.confirm_mask')) && !!(await page.$('.a_card[data-id="u_f1"]')));
    ok('控制台 0 报错（焦点圈定）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ⑧ 畸形 hash 容错 ============ */
  console.log('\n=== ⑧ 畸形 hash 容错 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE + '#/p/%E0%A4%A', { waitUntil: 'load' });
    await page.waitForTimeout(350);
    const r1 = await page.evaluate(() => ({ hash: location.hash, home: !!document.querySelector('.article_list') }));
    ok('畸形 URL 编码的练习地址不崩、自动回主页', r1.home && r1.hash === '#/', JSON.stringify(r1));
    await page.goto(BASE + '#/r/not-exist', { waitUntil: 'load' });
    await page.waitForTimeout(300);
    const r2 = await page.evaluate(() => ({ hash: location.hash, home: !!document.querySelector('.article_list') }));
    ok('直接访问不存在的结算地址回主页', r2.home && r2.hash === '#/', JSON.stringify(r2));
    await page.goto(BASE + '#/p/no-such-article', { waitUntil: 'load' });
    await page.waitForTimeout(300);
    const r3 = await page.evaluate(() => ({ hash: location.hash, home: !!document.querySelector('.article_list') }));
    ok('不存在的文章 id 回主页', r3.home && r3.hash === '#/', JSON.stringify(r3));
    ok('控制台 0 报错（hash）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ============ ⑨ 设置稳健性 / 多标签同步 ============ */
  console.log('\n=== ⑨ 设置稳健性 / 多标签同步 ===');
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(t => {
      localStorage.clear();
      localStorage.setItem('nzd_articles_v1', JSON.stringify([{ id: 'u_s1', title: '设置测试', author: '佚名', source: '自选导入', builtin: false, text: t }]));
      localStorage.setItem('nzd_cfg_v2', JSON.stringify({ hint: '乱写', sound: 5, sound_volume: 999, sound_theme: '9', sound2_theme: 'x', bg: 'zzz', dark: 'yes', fontSize: 99 }));
    }, TEXT);
    await page.goto(BASE + '#/p/u_s1', { waitUntil: 'load' });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.level_para_line');
    const c = await page.evaluate(() => ({
      cfg: JSON.parse(localStorage.getItem('nzd_cfg_v2')),
      cls: document.querySelector('.level_wrap').className
    }));
    ok('损坏/越界的设置被收进合法范围（不崩、可纠正）',
      c.cfg.hint === 'always' && c.cfg.sound_volume === 10 && c.cfg.fontSize === 3 && c.cfg.bg === '4' &&
      c.cfg.sound_theme === '0' && c.cfg.sound2_theme === '0' && c.cfg.dark === true &&
      /font_label_size3/.test(c.cls), JSON.stringify(c));
    ok('控制台 0 报错（设置归一）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#imp_import');
    const bak = {
      app: 'nzd', version: 1, exportedAt: new Date().toISOString(),
      articles: [{ id: 'u_s2', title: '设置备份', author: '佚名', source: '自选导入', builtin: false, text: TEXT }],
      progress: {},
      cfg: { hint: 'always', sound: 1, sound_volume: 5, sound_theme: '0', sound2_theme: '0', bg: '6', dark: false, fontSize: 7 }
    };
    const tmp = path.join(require('os').tmpdir(), 'nzd_cfg_' + Date.now() + '.json');
    fs.writeFileSync(tmp, JSON.stringify(bak), 'utf8');
    await page.setInputFiles('#imp_backup_file', tmp);
    await page.waitForFunction(() => /已从备份导入/.test((document.querySelector('#imp_tip') || {}).textContent || ''));
    try { fs.unlinkSync(tmp); } catch (e) {}
    await page.evaluate(() => { location.hash = '#/p/u_s2'; });
    await page.waitForSelector('.level_para_line', { timeout: 10000 });
    const r = await page.evaluate(() => ({
      fs: window.Engine.cfg.fontSize, bg: window.Engine.cfg.bg,
      cls: document.querySelector('.level_wrap').className
    }));
    ok('导入备份套用的设置，进练习立即生效（无需刷新）',
      r.fs === 7 && r.bg === '6' && /font_label_size7/.test(r.cls) && /bg6/.test(r.cls), JSON.stringify(r));
    ok('控制台 0 报错（设置生效）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await fresh(browser);
    await seedAndEnter(page, TEXT);
    const w = await page.evaluate(() => {
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'nzd_cfg_v2') throw new DOMException('quota', 'QuotaExceededError');
        return orig.call(this, k, v);
      };
      document.querySelector('#bt_dark').click();
      const tip = document.querySelector('.answer_tip');
      const txt = tip ? tip.textContent : '';
      Storage.prototype.setItem = orig;
      return { txt };
    });
    ok('设置写入失败有可见警告（不静默吞掉）', /设置没有保存成功/.test(w.txt), JSON.stringify(w));
    ok('控制台 0 报错（设置写入失败）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.article_list');
    const page2 = await ctx.newPage();
    await page2.goto(BASE, { waitUntil: 'load' });
    await page2.waitForSelector('.article_list');
    await page2.evaluate(t => {
      localStorage.setItem('nzd_articles_v1', JSON.stringify([{ id: 'u_tab', title: '另一标签加的', author: '佚名', source: '自选导入', builtin: false, text: t }]));
    }, TEXT);
    await page.waitForTimeout(300);
    const sync = await page.evaluate(() => ({ has: !!document.querySelector('.a_card[data-id="u_tab"]') }));
    ok('另一个标签新增文章，本标签主页自动同步出新卡片', sync.has, JSON.stringify(sync));
    ok('控制台 0 报错（多标签）', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  await browser.close();
  console.log('\n===== v0.21 稳定性 结果：PASS ' + PASS + ' / FAIL ' + FAIL + ' =====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
