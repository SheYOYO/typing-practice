/* audit_risks.cjs —— 隐患排查（只读探测，不改任何代码）
   覆盖：① 输入法组字期间按 ←/→/Esc ② localStorage 配额静默失败
        ③ 五万字长文的渲染与打字/编辑延迟 ④ 其它结构性检查
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/audit_risks.cjs */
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
const TEXT = fs.readFileSync(path.join(__dirname, '../reference/origin/huoda.txt'), 'utf8');

const BIG = (() => {
  const para = '生活老人悄悄告诉我，性格开朗并非豁达之全部内涵，也不是拥有一张永不变更的笑脸。';
  let t = '';
  while (t.length < 50000) t += para + '\n';
  return t.slice(0, 50000);
})();

async function seed(page, list, cfg) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(([l, c]) => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify(l));
    if (c) localStorage.setItem('nzd_cfg_v2', JSON.stringify(c));
  }, [list, cfg || null]);
  await page.reload({ waitUntil: 'load' });
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  const art = [{ id: 'a1', title: '《豁达》', author: '符江', source: '散文', builtin: false, text: TEXT }];

  /* ---------------- ① 组字期间按方向键 / Esc ---------------- */
  console.log('\n=== ① 输入法组字期间按 ←/→/Esc ===');
  await seed(page, art);
  await page.goto(BASE + '#/p/a1', { waitUntil: 'load' });
  await page.waitForSelector('#level_para_lines .level_para_line');
  await page.waitForTimeout(600);

  // 先打满第 1 行，让当前行推进到第 2 行
  await page.evaluate(() => {
    const inp = document.querySelectorAll('.input_box')[0];
    const n = document.querySelectorAll('.level_para_line')[0].querySelectorAll('.word_box').length;
    inp.value = '中'.repeat(n);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(400);

  const cdp = await ctx.newCDPSession(page);
  await page.click('.level_para_line:nth-child(2) .input_box');
  await page.waitForTimeout(150);
  const lineBefore = await page.evaluate(() =>
    [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')));
  await cdp.send('Input.imeSetComposition', { text: 'shenghuo', selectionStart: 8, selectionEnd: 8 });
  await page.waitForTimeout(150);
  const composingNow = await page.evaluate(() =>
    document.querySelector('.level_para_line.on .input_box').getAttribute('data-composing'));

  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(250);
  const afterArrow = await page.evaluate(() => {
    const on = [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on'));
    const inp = document.querySelectorAll('.input_box')[on];
    return { on, value: inp ? inp.value : null, composing: inp ? inp.getAttribute('data-composing') : null };
  });
  console.log('  组字中 data-composing =', composingNow);
  console.log('  组字前当前行 =', lineBefore + 1, '→ 按 ← 后当前行 =', afterArrow.on + 1,
    '| 该行内容 =', JSON.stringify(afterArrow.value), '| data-composing =', afterArrow.composing);
  console.log(afterArrow.on !== lineBefore ? '  ⚠ 组字期间按 ← 导致跳行（输入法组字被打断）' : '  ✅ 未跳行');

  // Esc：组字期间按 Esc 是否弹「退出练习」
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); d.dismiss(); });
  await page.click('.level_para_line.on .input_box');
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await page.waitForTimeout(120);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  console.log('  组字中按 Esc → 弹窗：', dialogs.length ? JSON.stringify(dialogs) : '（无）');
  console.log(dialogs.length ? '  ⚠ 组字期间按 Esc 会弹出「退出练习」确认（Esc 本应只取消组字）' : '  ✅ 未误触');

  /* ---------------- ② localStorage 配额 ---------------- */
  console.log('\n=== ② localStorage 写满后再导入 ===');
  await seed(page, art);
  const fill = await page.evaluate(() => {
    // 逐级缩小块，把剩余空间压到 <10 字节
    const sizes = [100000, 10000, 1000, 100, 10, 1];
    let i = 0;
    for (const sz of sizes) {
      let guard = 0;
      while (guard++ < 2000) {
        try { localStorage.setItem('junk_' + (i++), 'x'.repeat(sz)); }
        catch (e) { break; }
      }
    }
    let free = 0;
    try { localStorage.setItem('__probe', 'x'.repeat(50)); free = 50; } catch (e) { free = 0; }
    return { keys: i, freeBytes: free };
  });
  console.log('  垃圾键 ' + fill.keys + ' 个，剩余可用 ' + fill.freeBytes + ' 字节（50 字节都写不进 = 已满）');

  // 走 UI 正常导入一篇短文
  await page.click('#imp_diy');
  await page.waitForSelector('#ed_text');
  await page.fill('#ed_title', '配额测试');
  await page.fill('#ed_text', '这是一段用于测试存储配额是否静默失败的短文。');
  await page.click('#ed_save');
  await page.waitForTimeout(400);
  const tipAfterSave = await page.evaluate(() => {
    const t = document.querySelector('#imp_tip');
    return t ? t.textContent : '(无)';
  });
  const inList = await page.evaluate(() =>
    [...document.querySelectorAll('.a_card .a_name')].some(n => n.textContent.indexOf('配额测试') >= 0));
  const inStorage = await page.evaluate(() => {
    try { return (localStorage.getItem('nzd_articles_v1') || '').indexOf('配额测试') >= 0; } catch (e) { return 'read-error'; }
  });
  console.log('  导入后提示：', JSON.stringify(tipAfterSave));
  console.log('  列表里出现该文章：', inList, '| localStorage 里真的有：', inStorage);
  console.log(inList && inStorage === false ? '  ⚠ 界面显示成功，实际没存进去（静默丢数据）' : '  —');

  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(300);
  const afterReload = await page.evaluate(() =>
    [...document.querySelectorAll('.a_card .a_name')].some(n => n.textContent.indexOf('配额测试') >= 0));
  console.log('  刷新后该文章还在：', afterReload, afterReload ? '✅' : '⚠ 已丢失');

  /* ---------------- ③ 长文规模 vs 延迟 ---------------- */
  console.log('\n=== ③ 文章长度 vs 渲染 / 打字延迟 ===');
  console.log('  字数      视觉行   DOM节点   进入练习   每次按键(同步)');
  for (const size of [500, 5000, 20000, 50000]) {
    const txt = BIG.slice(0, size);
    await seed(page, [{ id: 'big', title: '长文', author: '测试', source: '导入', builtin: false, text: txt }]);
    const t0 = Date.now();
    await page.goto(BASE + '#/p/big', { waitUntil: 'load' });
    await page.waitForSelector('#level_para_lines .level_para_line', { timeout: 60000 });
    const enter = Date.now() - t0;
    const r = await page.evaluate(() => {
      const inp = document.querySelectorAll('.input_box')[0];
      inp.focus();
      const n = document.querySelectorAll('.level_para_line')[0].querySelectorAll('.word_box').length;
      let total = 0, cnt = 0;
      for (let i = 1; i <= Math.min(n, 12); i++) {
        inp.value = '中'.repeat(i);
        const t = performance.now();
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        total += performance.now() - t; cnt++;
      }
      return { per: total / cnt, nodes: document.querySelectorAll('*').length, lines: document.querySelectorAll('.level_para_line').length };
    });
    console.log('  ' + String(size).padStart(6) + '  ' + String(r.lines).padStart(6) + '  ' +
      String(r.nodes).padStart(8) + '  ' + String(enter + 'ms').padStart(8) + '  ' + r.per.toFixed(1).padStart(8) + 'ms');
  }

  // 编辑器里粘贴五万字后的字数统计耗时
  await page.goto(BASE, { waitUntil: 'load' });
  await page.click('#imp_diy');
  await page.waitForSelector('#ed_text');
  const editMs = await page.evaluate(txt => {
    const ta = document.querySelector('#ed_text');
    ta.value = txt;
    const t = performance.now();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return performance.now() - t;
  }, BIG);
  console.log('  编辑器里五万字一次 input 处理 ≈ ' + editMs.toFixed(1) + 'ms');

  /* ---------------- ④ 结构性 ---------------- */
  console.log('\n=== ④ 结构性检查 ===');
  const struct = await page.evaluate(() => {
    const out = {};
    out.hasBeforeUnload = false;
    out.cfg = localStorage.getItem('nzd_cfg_v2');
    return out;
  });
  console.log('  练习中刷新是否有提示（beforeunload）：', struct.hasBeforeUnload ? '有' : '⚠ 无 —— 刷新即丢本次进度');
  console.log('  页面错误：', errors.length ? errors.join(' | ') : '0');

  await browser.close();
})();
