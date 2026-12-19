/* probe_v018.cjs —— v0.18 长文性能优化（content-visibility）的验证
   ① 五万字：进入练习页耗时、DOM 节点、首末行高一致、滚动高度零变化
   ② 逐格对齐不受 content-visibility 影响（含 90px 大字号）
   ③ 拼音浮标：可见行跟随、滚出视口隐藏、滚回来重新出现
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v018.cjs */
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
const para = '生活老人悄悄告诉我，性格开朗并非豁达之全部内涵，也不是拥有一张永不变更的笑脸。';
let BIG = '';
while (BIG.length < 50000) BIG += para + '\n';
BIG = BIG.slice(0, 50000);

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✅ ' + name); }
  else { FAIL++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

async function seed(page, text, fontSize) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(([t, f]) => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'big', title: '长文', author: '测试', source: '导入', builtin: false, text: t }
    ]));
    localStorage.setItem('nzd_cfg_v2', JSON.stringify({
      hint: 'always', sound: 0, sound_volume: 5, sound_theme: '0', sound2_theme: '0',
      bg: '', dark: false, fontSize: f, __font_scale: 'label'
    }));
  }, [text, fontSize || 3]);
  const t0 = Date.now();
  await page.goto(BASE + '#/p/big', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.level_para_lines .level_para_line', { timeout: 60000 });
  const enter = Date.now() - t0;      // 只算「导航 → 首屏渲染出来」，不含后面固定等待
  await page.waitForTimeout(500);
  return enter;
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  console.log('\n=== ① 五万字长文 ===');
  const enter = await seed(page, BIG, 3);
  const r = await page.evaluate(async () => {
    const main = document.querySelector('.level_main');
    const cards = [...document.querySelectorAll('.level_para_lines .level_para_line')];
    const h0 = main.scrollHeight;
    const firstH = Math.round(cards[0].getBoundingClientRect().height);
    main.scrollTop = main.scrollHeight;
    await new Promise(x => requestAnimationFrame(() => requestAnimationFrame(x)));
    const lastH = Math.round(cards[cards.length - 1].getBoundingClientRect().height);
    main.scrollTop = 0;
    await new Promise(x => requestAnimationFrame(() => requestAnimationFrame(x)));
    return {
      lines: cards.length,
      nodes: document.querySelectorAll('*').length,
      h0, h1: main.scrollHeight, firstH, lastH,
      lineVar: getComputedStyle(document.querySelector('.level_para_lines')).getPropertyValue('--line-h').trim()
    };
  });
  console.log('    进入 ' + enter + 'ms | ' + r.lines + ' 行 | DOM ' + r.nodes + ' 节点 | --line-h=' + r.lineVar);
  ok('五万字进入练习页 < 900ms（原 1481ms）', enter < 900, enter + 'ms');
  ok('渲染出全部 2500 行', r.lines === 2500, String(r.lines));
  ok('首行与末行等高（占位高度准确）', r.firstH === r.lastH, r.firstH + ' vs ' + r.lastH);
  ok('滚到底再滚回，总高度不变（滚动条不跳）', r.h0 === r.h1, r.h0 + ' vs ' + r.h1);

  const frame = await page.evaluate(async () => {
    const inp = document.querySelectorAll('.input_box')[0];
    inp.focus();
    const n = document.querySelectorAll('.level_para_line')[0].querySelectorAll('.word_box').length;
    let f = 0, c = 0;
    for (let i = 1; i <= Math.min(n, 10); i++) {
      inp.value = '中'.repeat(i);
      const t = performance.now();
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(res => requestAnimationFrame(() => res()));
      f += performance.now() - t; c++;
    }
    return f / c;
  });
  ok('五万字每次按键到下一帧 < 20ms（原 38ms）', frame < 20, frame.toFixed(1) + 'ms');

  console.log('\n=== ② 逐格对齐（content-visibility 下） ===');
  for (const fs of [3, 9]) {
    await seed(page, BIG.slice(0, 3000), fs);
    const a = await page.evaluate(() => {
      const lines = [...document.querySelectorAll('#level_para_lines .level_para_line')].filter(l => l.querySelector('.words_box'));
      const line = lines.reduce((x, y) =>
        x.querySelectorAll('.word_box').length >= y.querySelectorAll('.word_box').length ? x : y);
      const input = line.querySelector('.input_box');
      const boxes = [...line.querySelectorAll('.word_box')];
      const text = boxes.map(b => b.textContent).join('');
      input.value = text;
      const cs = getComputedStyle(input);
      const ir = input.getBoundingClientRect();
      const host = document.createElement('div');
      host.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;white-space:pre;' +
        'font-family:' + cs.fontFamily + ';font-size:' + cs.fontSize + ';letter-spacing:' + cs.letterSpacing + ';';
      document.body.appendChild(host);
      const h0 = host.getBoundingClientRect().left;
      const spans = [...text].map(c => { const s = document.createElement('span'); s.textContent = c; host.appendChild(s); return s; });
      const x0 = ir.left + parseFloat(cs.borderLeftWidth || 0);
      let worst = 0, at = -1;
      spans.forEach((s, i) => {
        const d = Math.abs(x0 + (s.getBoundingClientRect().left - h0) - boxes[i].getBoundingClientRect().left);
        if (d > worst) { worst = d; at = i; }
      });
      host.remove();
      input.value = '';
      return { worst: Math.round(worst * 100) / 100, at, n: boxes.length };
    });
    ok('档' + fs + '：最长行 ' + a.n + ' 格，最大偏移 ' + a.worst + 'px', a.worst <= 0.6, 'worst=' + a.worst + '@' + a.at);
  }

  console.log('\n=== ③ 拼音浮标跟随滚动 ===');
  await seed(page, BIG.slice(0, 5000), 3);
  const tipVisible = await page.evaluate(async () => {
    const inp = document.querySelectorAll('.input_box')[0];
    inp.focus();
    inp.value = '生';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 200));
    const tip = document.querySelector('#notify_para');
    return { display: getComputedStyle(tip).display, text: tip.textContent.trim() };
  });
  ok('可见行：浮标显示且内容是下一个字的拼音', tipVisible.display !== 'none' && tipVisible.text.length > 0,
    JSON.stringify(tipVisible));

  const tipAfterScroll = await page.evaluate(async () => {
    const main = document.querySelector('.level_main');
    main.scrollTop = main.scrollHeight;
    await new Promise(r => setTimeout(r, 300));
    return getComputedStyle(document.querySelector('#notify_para')).display;
  });
  ok('滚出视口后浮标隐藏（不再贴在顶上）', tipAfterScroll === 'none', tipAfterScroll);

  const tipBack = await page.evaluate(async () => {
    const main = document.querySelector('.level_main');
    main.scrollTop = 0;
    await new Promise(r => setTimeout(r, 300));
    const tip = document.querySelector('#notify_para');
    return getComputedStyle(tip).display;
  });
  ok('滚回原处后浮标重新出现', tipBack !== 'none', tipBack);

  console.log('\n=== ④ 控制台 ===');
  ok('0 个错误', errors.length === 0, errors.join(' | '));

  console.log('\n——————————————————————');
  console.log('通过 ' + PASS + ' 项，失败 ' + FAIL + ' 项');
  await browser.close();
  process.exit(FAIL ? 1 : 0);
})();
