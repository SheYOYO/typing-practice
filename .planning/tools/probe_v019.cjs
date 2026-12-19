/* probe_v019.cjs —— v0.19「点击回改已打过的行」验证
   ① 只有到达过的行可输入，未到达的行仍禁用（不能靠点鼠标跳到未来行）
   ② 打满一行后，之前的行不再变灰、可以点回去
   ③ 回头改错字：补满后**不跳行**，原地停留
   ④ ←/→ 前进后同样可以点回
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v019.cjs */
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

async function enter(page) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(t => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'a1', title: '《豁达》', author: '符江', source: '散文', builtin: false, text: t }
    ]));
  }, TEXT);
  await page.goto(BASE + '#/p/a1', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.level_para_lines .level_para_line', { timeout: 15000 });
  await page.waitForTimeout(500);
}

const fill = (page, idx) => page.evaluate(i => {
  const card = document.querySelectorAll('.level_para_line')[i];
  const inp = card.querySelector('.input_box');
  const n = card.querySelectorAll('.word_box').length;
  inp.focus();
  inp.value = '中'.repeat(n);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  return n;
}, idx);

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  console.log('\n=== ① 未到达的行仍然不可点 ===');
  await enter(page);
  const initial = await page.evaluate(() => {
    const ins = [...document.querySelectorAll('.input_box')];
    return { enabled: ins.slice(0, 3).map(i => !i.disabled), total: ins.length };
  });
  ok('开局只有第 1 行可输入', JSON.stringify(initial.enabled) === '[true,false,false]', JSON.stringify(initial.enabled));

  console.log('\n=== ② 打满第 1 行后可以点回去 ===');
  const n0 = await fill(page, 0);
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.level_para_line')];
    const ins = cards.map(c => c.querySelector('.input_box'));
    return {
      on: cards.findIndex(c => c.classList.contains('on')),
      enabled: ins.slice(0, 3).map(i => !i.disabled),
      grayColor: getComputedStyle(ins[0]).color,
      disabledColor: getComputedStyle(ins[2]).color
    };
  });
  ok('当前行推进到第 2 行', after.on === 1, String(after.on));
  ok('第 1 行不再禁用（可以点回去）', after.enabled[0] === true, JSON.stringify(after.enabled));
  ok('第 3 行仍禁用（不能跳到未到达的行）', after.enabled[2] === false);
  ok('第 1 行文字不再变灰', after.grayColor !== after.disabledColor,
    after.grayColor + ' vs ' + after.disabledColor);

  const clicked = await page.evaluate(() => {
    const inp = document.querySelectorAll('.level_para_line')[0].querySelector('.input_box');
    inp.focus();
    inp.click();
    return { focused: document.activeElement === inp };
  });
  await page.waitForTimeout(200);
  const onAfterClick = await page.evaluate(() =>
    [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')));
  ok('点第 1 行能获得焦点', clicked.focused);
  ok('下划线跟着回到第 1 行', onAfterClick === 0, String(onAfterClick));

  console.log('\n=== ③ 回头改错字：补满后不跳行 ===');
  const fix = await page.evaluate(async () => {
    const cards = [...document.querySelectorAll('.level_para_line')];
    const inp = cards[0].querySelector('.input_box');
    const n = cards[0].querySelectorAll('.word_box').length;
    // 删掉一个字（模拟改错）
    inp.value = '中'.repeat(n - 1);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    // 再补回来，使本行重新打满
    inp.value = '中'.repeat(n);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 300));
    return {
      on: cards.findIndex(c => c.classList.contains('on')),
      focused: document.activeElement === inp,
      val: inp.value.length
    };
  });
  ok('补满后仍停在第 1 行（没被甩到第 2 行）', fix.on === 0, 'on=' + fix.on);
  ok('焦点仍在第 1 行输入框', fix.focused);

  console.log('\n=== ④ 键盘 → 前进后也能点回 ===');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const jumped = await page.evaluate(() =>
    [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')));
  ok('按 → 前进到下一行', jumped === 1, String(jumped));
  const back = await page.evaluate(async () => {
    const inp = document.querySelectorAll('.level_para_line')[0].querySelector('.input_box');
    inp.click();
    inp.focus();
    await new Promise(r => setTimeout(r, 150));
    return {
      on: [...document.querySelectorAll('.level_para_line')].findIndex(c => c.classList.contains('on')),
      focused: document.activeElement === inp
    };
  });
  ok('再点回第 1 行仍有效', back.focused && back.on === 0, JSON.stringify(back));

  console.log('\n=== ⑤ 正常推进仍照旧（多打的字带到下一行） ===');
  await enter(page);
  const carry = await page.evaluate(async () => {
    const cards = [...document.querySelectorAll('.level_para_line')];
    const inp = cards[0].querySelector('.input_box');
    const n = cards[0].querySelectorAll('.word_box').length;
    inp.focus();
    inp.value = '中'.repeat(n + 2);       // 多打 2 个字
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 350));
    const next = cards[1].querySelector('.input_box');
    return { nextVal: next.value.length, on: cards.findIndex(c => c.classList.contains('on')), focused: document.activeElement === next };
  });
  ok('多打的 2 个字带到下一行', carry.nextVal === 2, 'nextVal=' + carry.nextVal);
  ok('当前行推进到第 2 行并聚焦', carry.on === 1 && carry.focused, JSON.stringify(carry));

  console.log('\n=== 控制台 ===');
  ok('0 个错误', errors.length === 0, errors.join(' | '));

  console.log('\n——————————————————————');
  console.log('通过 ' + PASS + ' 项，失败 ' + FAIL + ' 项');
  await browser.close();
  process.exit(FAIL ? 1 : 0);
})();
