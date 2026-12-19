/* probe_v016.cjs —— v0.16 两项新功能的行为验证
   ① 编辑弹窗「清理符号」：半角→全角 + 删除打不出的字符 + 撤销
   ② 删除前确认弹窗：× 与删除模式都弹，取消/Esc 都不删
   用法：先在根目录起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v016.cjs */
const { chromium } = require('playwright-core');
const path = require('path');

const EXE = (function () {
  var p = path.join(process.env.HOME || '', 'AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe');
  if (require('fs').existsSync(p)) return p;
  var cand = [process.env.NZD_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  for (var i = 0; i < cand.length; i++) if (cand[i] && require('fs').existsSync(cand[i])) return cand[i];
  return p;
})();
const BASE = 'http://127.0.0.1:8899/index.html';

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✅ ' + name); }
  else { FAIL++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

const DIRTY = '第一步 → 打开设置, 温度 25℃ ±2。\n箭头★①和 emoji🎉以及零宽\u200b字符。';

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'u_del_me', title: '待删文章', author: '测试', source: '自选导入', builtin: false, text: '这是一段用来测试删除确认的正文。' }
    ]));
  });
  await page.reload({ waitUntil: 'load' });

  console.log('\n=== 1. 编辑弹窗：清理符号 ===');
  await page.click('#imp_diy');
  await page.waitForSelector('#ed_text', { timeout: 5000 });
  await page.fill('#ed_text', DIRTY);
  const beforeCount = await page.textContent('#ed_count');

  ok('按钮在「取消」左侧且同属底部按钮组',
    await page.evaluate(() => {
      const strip = document.querySelector('#ed_strip');
      const cancel = document.querySelector('#ed_cancel');
      if (!strip || !cancel) return false;
      return strip.parentNode === cancel.parentNode &&
        strip.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING;
    }));
  ok('按钮文案 = 清理特殊符号', (await page.textContent('#ed_strip')).trim() === '清理特殊符号');
  ok('按钮有图标', (await page.$('#ed_strip .btn-ico')) !== null);

  // 输入脏文本后应主动提醒（防抖 300ms）
  await page.waitForTimeout(450);
  const warn = await page.textContent('#ed_note');
  ok('自动检测并提醒「检测到 N 个键盘打不出来的符号」', /检测到 \d+ 个键盘打不出来的符号/.test(warn), warn);

  await page.click('#ed_strip');
  await page.waitForTimeout(150);
  const after = await page.inputValue('#ed_text');
  const note = await page.textContent('#ed_note');
  const afterCount = await page.textContent('#ed_count');

  ok('箭头 → 已清除', after.indexOf('→') < 0);
  ok('★ ① emoji 已清除', !/[★①🎉]/.test(after));
  ok('零宽字符 U+200B 已清除', after.indexOf('\u200b') < 0);
  ok('℃ ± 已清除', after.indexOf('℃') < 0 && after.indexOf('±') < 0);
  ok('半角逗号 , → 中文全角 ，', after.indexOf('，') >= 0 && after.indexOf(',') < 0);
  ok('半角句号 . → 中文全角 。', after.indexOf('。') >= 0);
  ok('汉字与数字原样保留', after.indexOf('第一步') >= 0 && after.indexOf('25') >= 0);
  ok('提示里报告了数量与撤销', /半角符号转中文全角 \d+ 个/.test(note) && /清除打不出的符号 \d+ 个/.test(note) && (await page.$('#ed_strip_undo')) !== null, note);
  ok('字数已同步刷新（' + beforeCount.trim() + ' → ' + afterCount.trim() + '）', beforeCount !== afterCount);
  console.log('    提示：' + note.replace(/\s+/g, ' ').trim());

  await page.click('#ed_strip_undo');
  await page.waitForTimeout(120);
  ok('「撤销」能恢复清理前的原文', (await page.inputValue('#ed_text')) === DIRTY);

  await page.click('#ed_strip');
  await page.waitForTimeout(120);
  await page.click('#ed_strip');
  await page.waitForTimeout(120);
  ok('再点一次提示「没有需要处理的」且不改内容',
    /没有半角符号/.test(await page.textContent('#ed_note')));
  await page.click('#ed_cancel');
  await page.waitForTimeout(120);
  ok('取消后弹层关闭、未入库', (await page.$('#ed_text')) === null);

  console.log('\n=== 2. 点 × 删除：先弹确认 ===');
  await page.hover('.a_card[data-id="u_del_me"]');
  await page.click('.a_card[data-id="u_del_me"] .a_del');
  await page.waitForTimeout(200);
  ok('出现了确认弹窗', (await page.$('.confirm_mask')) !== null);
  ok('标题点名了文章', (await page.textContent('.confirm_box h3')).indexOf('待删文章') >= 0);
  ok('默认焦点在「取消」',
    await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-cf') === 'cancel'));

  await page.click('.confirm_box [data-cf="cancel"]');
  await page.waitForTimeout(150);
  ok('点「取消」→ 弹窗关闭', (await page.$('.confirm_mask')) === null);
  ok('点「取消」→ 文章还在', (await page.$('.a_card[data-id="u_del_me"]')) !== null);

  await page.hover('.a_card[data-id="u_del_me"]');
  await page.click('.a_card[data-id="u_del_me"] .a_del');
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  ok('按 Esc → 弹窗关闭且文章还在',
    (await page.$('.confirm_mask')) === null && (await page.$('.a_card[data-id="u_del_me"]')) !== null);

  await page.hover('.a_card[data-id="u_del_me"]');
  await page.click('.a_card[data-id="u_del_me"] .a_del');
  await page.waitForTimeout(150);
  await page.click('.confirm_box [data-cf="ok"]');
  await page.waitForTimeout(250);
  ok('点「删除」→ 文章真的没了', (await page.$('.a_card[data-id="u_del_me"]')) === null);
  ok('删除后仍有「撤销」入口', (await page.$('#undo_del')) !== null);

  console.log('\n=== 3. 删除模式下点卡片：也弹确认 ===');
  await page.evaluate(() => {
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'u_del2', title: '第二篇', author: '测试', source: '自选导入', builtin: false, text: '删除模式测试正文。' }
    ]));
  });
  await page.reload({ waitUntil: 'load' });
  await page.click('#imp_delmode');
  await page.waitForTimeout(150);
  await page.click('.a_card[data-id="u_del2"] .a_cover');
  await page.waitForTimeout(200);
  ok('删除模式下点卡片也弹确认', (await page.$('.confirm_mask')) !== null);
  await page.click('.confirm_box [data-cf="cancel"]');
  await page.waitForTimeout(150);
  ok('取消后文章仍在', (await page.$('.a_card[data-id="u_del2"]')) !== null);

  console.log('\n=== 4. 控制台 ===');
  ok('0 个错误', errors.length === 0, errors.join(' | '));

  console.log('\n——————————————————————');
  console.log('通过 ' + PASS + ' 项，失败 ' + FAIL + ' 项');
  await browser.close();
  process.exit(FAIL ? 1 : 0);
})();
