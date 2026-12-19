/* probe_p0_bugs.cjs —— 复现 3 个 P0 缺陷（只读探测，不改代码）
   用法：先在根目录起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_p0_bugs.cjs */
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

async function enter(page, fontSize) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(([txt, fs]) => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify([
      { id: 'huoda_test', title: '《豁达》', author: '符江', source: '散文一百篇', builtin: false, text: txt }
    ]));
    localStorage.setItem('nzd_cfg_v2', JSON.stringify({
      hint: 'always', sound: 0, sound_volume: 5, sound_theme: '0', sound2_theme: '0',
      bg: '', dark: false, fontSize: fs, __font_scale: 'label'
    }));
  }, [TEXT, fontSize]);
  // 只改 hash 不会重新加载页面（Engine 的 cfg 只在脚本加载时读一次），必须 reload
  await page.goto(BASE + '#/p/huoda_test', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#level_para_lines .level_para_line', { timeout: 15000 });
  await page.waitForTimeout(700);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  console.log('\n=== A. 字号档位 vs 行卡片 / 输入框是否装得下 27 字 ===');
  for (const fs of [3, 4, 5, 9]) {
    await enter(page, fs);
    const r = await page.evaluate(() => {
      // 取「字数最多」的那一行，才测得出 27 字满行的真实宽度
      const cards = [...document.querySelectorAll('.level_para_line')];
      let card = cards[0], best = 0;
      cards.forEach(c => { const k = c.querySelectorAll('.word_box').length; if (k > best) { best = k; card = c; } });
      const wb = card.querySelector('.words_box');
      const inp = card.querySelector('.input_box');
      const label = card.querySelector('.word_label');
      const boxes = card.querySelectorAll('.word_box');
      const n = boxes.length;
      inp.value = '中'.repeat(n);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const cs = getComputedStyle(card);
      const lastBox = boxes[n - 1];
      const main = document.querySelector('.level_main');
      return {
        n: n,
        fontPx: getComputedStyle(label).fontSize,
        cardW: Math.round(card.getBoundingClientRect().width),
        cardMaxW: cs.maxWidth,
        cardLeft: Math.round(card.getBoundingClientRect().left),
        wordsW: Math.round(wb.scrollWidth),
        spill: Math.round(lastBox.getBoundingClientRect().right - card.getBoundingClientRect().right),
        mainScroll: main.scrollWidth,
        mainClient: main.clientWidth,
        inputClient: inp.clientWidth,
        inputScroll: inp.scrollWidth,
        hiddenChars: Math.round((inp.scrollWidth - inp.clientWidth) / parseFloat(getComputedStyle(inp).fontSize))
      };
    });
    console.log(`  档${fs} ${r.fontPx.padEnd(5)} 每行 ${String(r.n).padStart(2)} 字 | 卡片宽 ${String(r.cardW).padStart(4)} 左边界 ${String(r.cardLeft).padStart(4)}` +
      ` | 溢出卡片 ${String(r.spill).padStart(5)}px | 输入框可见 ${r.inputClient} / 需要 ${r.inputScroll} → 看不到约 ${r.hiddenChars} 字` +
      ` | 主区可横向滚动 ${r.mainScroll} > ${r.mainClient}`);
  }

  console.log('\n=== B. 「重来」后上一关 / 下一关 ===');
  await enter(page, 3);
  const before = await page.evaluate(() => ({
    pre: getComputedStyle(document.querySelector('#bt_pre')).display,
    next: getComputedStyle(document.querySelector('#bt_next')).display
  }));
  await page.click('#bt_restart');
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({
    pre: getComputedStyle(document.querySelector('#bt_pre')).display,
    next: getComputedStyle(document.querySelector('#bt_next')).display
  }));
  console.log(`  重来前 pre=${before.pre} next=${before.next}`);
  console.log(`  重来后 pre=${after.pre} next=${after.next}`);

  console.log('\n=== C. 点回上一行改错字：下划线 / 拼音提示是否跟随 ===');
  await enter(page, 3);
  const focusRes = await page.evaluate(async () => {
    const cards = [...document.querySelectorAll('.level_para_line')];
    const inp0 = cards[0].querySelector('.input_box');
    const n0 = cards[0].querySelectorAll('.word_box').length;
    inp0.value = '中'.repeat(n0);
    inp0.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 400));
    const onAfterAdvance = cards.findIndex(c => c.classList.contains('on'));
    const inp0b = cards[0].querySelector('.input_box');
    const disabled0 = inp0b.disabled;
    cards[0].querySelector('.input_box').focus();
    cards[0].querySelector('.input_box').click();
    await new Promise(r => setTimeout(r, 200));
    const onAfterClick = cards.findIndex(c => c.classList.contains('on'));
    return { onAfterAdvance, onAfterClick, disabled0, focused: document.activeElement === inp0b };
  });
  console.log(`  打满第 1 行后 .on 在 第 ${focusRes.onAfterAdvance + 1} 行（预期 2）`);
  console.log(`  第 1 行输入框 disabled=${focusRes.disabled0}（true = 根本点不回去）`);
  console.log(`  尝试点第 1 行后 .on 在 第 ${focusRes.onAfterClick + 1} 行，实际获得焦点=${focusRes.focused}`);

  console.log('\n=== D. 改宽度后，大字号下的逐格对齐（应仍 ≤0.6px） ===');
  for (const fs of [3, 5, 9]) {
    await enter(page, fs);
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
    console.log(`  档${fs} 最长行 ${a.n} 格 → 最大偏移 ${a.worst}px @第${a.at + 1}格`);
  }

  await browser.close();
})();
