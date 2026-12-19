/* probe_v017.cjs —— v0.17 四项隐患修复的验证
   ① 组字期间 ←/→/Esc 不再被抢（不跳行、不弹退出）
   ② 存储写满时导入必须报错、不关弹层、不写假成功
   ③ 练习中刷新有拦截（beforeunload）
   ④ 退出练习改用自定义确认框（不再用原生 confirm）
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v017.cjs */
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

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✅ ' + name); }
  else { FAIL++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  const dialogs = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('dialog', d => { dialogs.push(d.type() + ':' + d.message()); d.dismiss(); });

  const art = [{ id: 'a1', title: '《豁达》', author: '符江', source: '散文', builtin: false, text: TEXT }];

  console.log('\n=== ① 输入法组字期间 ←/→/Esc 不被抢 ===');
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(l => { localStorage.clear(); localStorage.setItem('nzd_articles_v1', JSON.stringify(l)); }, art);
  await page.reload({ waitUntil: 'load' });
  await page.goto(BASE + '#/p/a1', { waitUntil: 'load' });
  await page.waitForSelector('#level_para_lines .level_para_line');
  await page.waitForTimeout(500);

  await page.evaluate(() => {
    const inp = document.querySelectorAll('.input_box')[0];
    const n = document.querySelectorAll('.level_para_line')[0].querySelectorAll('.word_box').length;
    inp.value = '中'.repeat(n);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(350);

  const cdp = await ctx.newCDPSession(page);
  await page.click('.level_para_line:nth-child(2) .input_box');
  await page.waitForTimeout(120);
  const before = await page.evaluate(() =>
    [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')));
  await cdp.send('Input.imeSetComposition', { text: 'shenghuo', selectionStart: 8, selectionEnd: 8 });
  await page.waitForTimeout(120);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(250);
  const afterLeft = await page.evaluate(() => {
    const on = [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on'));
    return { on, composing: document.querySelector('.level_para_line.on .input_box').getAttribute('data-composing') };
  });
  ok('组字中按 ← 不跳行（当前行仍是第 ' + (before + 1) + ' 行）', afterLeft.on === before, 'on=' + afterLeft.on);
  ok('组字状态未被破坏（data-composing 仍在）', afterLeft.composing === '1', String(afterLeft.composing));

  await cdp.send('Input.imeSetComposition', { text: 'shenghuo', selectionStart: 8, selectionEnd: 8 });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  const afterRight = await page.evaluate(() =>
    [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')));
  ok('组字中按 → 也不跳行', afterRight === before, 'on=' + afterRight);

  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const escWhileComposing = await page.evaluate(() => ({
    mask: !!document.querySelector('.confirm_mask'),
    hash: location.hash
  }));
  ok('组字中按 Esc 不弹「退出练习」', !escWhileComposing.mask && dialogs.length === 0, JSON.stringify(escWhileComposing) + ' dialogs=' + JSON.stringify(dialogs));
  ok('组字中按 Esc 仍停留在练习页', escWhileComposing.hash.indexOf('#/p/') === 0, escWhileComposing.hash);

  console.log('\n=== ④ 退出练习 = 自定义确认框 ===');
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  ok('出现自定义确认框（.confirm_mask）', (await page.$('.confirm_mask')) !== null);
  ok('没有使用原生 confirm', dialogs.length === 0, JSON.stringify(dialogs));
  ok('标题是「退出练习？」', (await page.textContent('.confirm_box h3')).indexOf('退出练习') >= 0);
  ok('默认焦点在「取消」', await page.evaluate(() => {
    const a = document.activeElement;
    return !!a && a.getAttribute('data-cf') === 'cancel';
  }));

  await page.click('.confirm_box [data-cf="cancel"]');
  await page.waitForTimeout(250);
  ok('点「取消」→ 弹窗关闭且仍在练习页',
    (await page.$('.confirm_mask')) === null && (await page.evaluate(() => location.hash)).indexOf('#/p/') === 0);

  console.log('\n=== ③ 练习中刷新拦截 ===');
  ok('练习中 beforeunload 被拦截', await page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  }));

  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.click('.confirm_box [data-cf="ok"]');
  await page.waitForTimeout(400);
  ok('点「退出练习」→ 回到主页', (await page.evaluate(() => location.hash)) === '#/' || (await page.evaluate(() => location.hash)) === '');
  ok('主页不再拦截刷新', await page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented === false;
  }));

  console.log('\n=== ② 存储写满：导入必须报错 ===');
  const fill = await page.evaluate(() => {
    const sizes = [100000, 10000, 1000, 100, 10, 1];
    let i = 0;
    for (const sz of sizes) {
      let guard = 0;
      while (guard++ < 2000) {
        try { localStorage.setItem('junk_' + (i++), 'x'.repeat(sz)); } catch (e) { break; }
      }
    }
    let free = 0;
    try { localStorage.setItem('__probe', 'x'.repeat(50)); free = 50; } catch (e) { free = 0; }
    return free;
  });
  console.log('    剩余可用字节：' + fill);

  await page.click('#imp_diy');
  await page.waitForSelector('#ed_text');
  await page.fill('#ed_title', '配额测试');
  await page.fill('#ed_text', '这是一段用于测试存储配额是否静默失败的短文。');
  await page.click('#ed_save');
  await page.waitForTimeout(400);

  const quota = await page.evaluate(() => ({
    err: (document.querySelector('#ed_err') || {}).textContent || '',
    modalOpen: !!document.querySelector('#ed_text'),
    tip: (document.querySelector('#imp_tip') || {}).textContent || '',
    stored: (localStorage.getItem('nzd_articles_v1') || '').indexOf('配额测试') >= 0
  }));
  ok('弹层里报「存储空间已满」', /存储空间已满/.test(quota.err), quota.err);
  ok('弹层没有关闭（内容还在，可先删文章）', quota.modalOpen);
  ok('没有写假成功提示', !/已导入/.test(quota.tip), quota.tip);
  ok('确实没有写进存储', quota.stored === false);

  await page.click('#ed_cancel');
  await page.waitForTimeout(200);
  ok('取消后列表里没有这篇', await page.evaluate(() =>
    ![...document.querySelectorAll('.a_card .a_name')].some(n => n.textContent.indexOf('配额测试') >= 0)));

  console.log('\n=== 控制台 ===');
  ok('0 个错误', errors.length === 0, errors.join(' | '));

  console.log('\n——————————————————————');
  console.log('通过 ' + PASS + ' 项，失败 ' + FAIL + ' 项');
  await browser.close();
  process.exit(FAIL ? 1 : 0);
})();
