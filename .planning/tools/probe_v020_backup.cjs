/* probe_v020_backup.cjs —— v0.20「导出备份 / 导入备份（换浏览器迁移）」验证
   ① 导出：内容完整（中文、换行、标点、成绩、设置），UTF-8 无 BOM，JSON 结构正确
   ② 干净浏览器导入：文章/正文逐字节一致、进度与最好成绩一致、设置被套用
   ③ 撤销导入：恢复到导入前
   ④ 重复导入 / 合并：同 id 不覆盖本机正文、不产生重复卡片、更好成绩会刷新
   ⑤ 坏文件全部拒绝且本机数据不动：截断、空、非 nzd、版本过高、文章缺字段、进度格式错
   ⑥ BOM 文件（记事本另存 UTF-8）可正常导入
   ⑦ 写入中途配额失败：文章回滚、进度不变、提示报错
   用法：先起 8899 静态服务，再
   NODE_PATH=<含 playwright-core 的 node_modules> node .planning/tools/probe_v020_backup.cjs */
const { chromium } = require('playwright-core');
const fs = require('fs');
const os = require('os');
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

const ART1 = {
  id: 'u_test_a', title: '春望（测试）', author: '杜甫', source: '自选导入', builtin: false,
  text: '国破山河在，城春草木深。\n感时花溅泪，恨别鸟惊心！\r\n"引号"与‘弯引号’、emoji😀、零宽\u200b都在。'
};
const ART2 = {
  id: 'u_test_b', title: 'English & 数字 123', author: '佚名', source: '自选导入', builtin: false,
  text: 'Line one with 3.14 and 1,000.\n第二行\t带制表符，结尾空格   \n  行首空格'
};
const PROG = {
  u_test_a: { done: true, attempts: 3, best: { speed: 88, accuracy: 96, duration: 61, stars: 3 } },
  jingyesi: { done: true, attempts: 2, best: { speed: 120, accuracy: 99, duration: 40, stars: 4 } }
};
const CFG = { hint: 'always', sound: 1, sound_volume: 5, sound_theme: '0', sound2_theme: '0', bg: '4', dark: false, fontSize: 5, __font_scale: 'label' };

async function newPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  return { ctx, page, errors };
}

async function seed(page, arts, prog, cfg) {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(([a, p, c]) => {
    localStorage.clear();
    localStorage.setItem('nzd_articles_v1', JSON.stringify(a));
    localStorage.setItem('nzd_progress_v1', JSON.stringify(p));
    if (c) localStorage.setItem('nzd_cfg_v2', JSON.stringify(c));
  }, [arts, prog, cfg || null]);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#imp_export');
}

async function doImport(page, filePath) {
  await page.setInputFiles('#imp_backup_file', filePath);
  await page.waitForFunction(() => {
    const t = document.querySelector('#imp_tip');
    return t && /导入|备份|失败|一致/.test(t.textContent);
  }, null, { timeout: 5000 });
  return (await page.textContent('#imp_tip')) || '';
}

const snap = page => page.evaluate(() => ({
  arts: JSON.parse(localStorage.getItem('nzd_articles_v1') || '[]'),
  prog: JSON.parse(localStorage.getItem('nzd_progress_v1') || '{}'),
  cfg: JSON.parse(localStorage.getItem('nzd_cfg_v2') || 'null'),
  cards: document.querySelectorAll('.a_card').length
}));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nzd-bak-'));
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'] });

  /* ============ ① 导出 ============ */
  console.log('\n=== ① 导出 ===');
  const A = await newPage(browser);
  await seed(A.page, [ART1, ART2], PROG, CFG);
  const [dl] = await Promise.all([
    A.page.waitForEvent('download', { timeout: 5000 }),
    A.page.click('#imp_export')
  ]);
  const fileName = dl.suggestedFilename();
  const bakPath = path.join(tmp, 'backup.json');
  await dl.saveAs(bakPath);
  const raw = fs.readFileSync(bakPath);
  ok('下载文件名符合「哪吒打字-备份-日期.json」', /^哪吒打字-备份-\d{4}-\d{2}-\d{2}\.json$/.test(fileName), fileName);
  ok('文件是 UTF-8 且无 BOM', !(raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF) && raw.includes(Buffer.from('春望', 'utf8')));
  const parsed = JSON.parse(raw.toString('utf8'));
  ok('备份结构 app/version/articles/progress/cfg 齐全',
    parsed.app === 'nzd' && parsed.version === 1 && parsed.articles.length === 2 && parsed.progress.jingyesi && parsed.cfg.fontSize === 5,
    JSON.stringify({ app: parsed.app, v: parsed.version, n: parsed.articles && parsed.articles.length }));
  ok('文章正文逐字符一致（含 \\r\\n、emoji、零宽）',
    parsed.articles[0].text === ART1.text && parsed.articles[1].text === ART2.text);
  ok('导出提示含篇数与记录数', /2 篇文章、2 条练习记录/.test(await A.page.textContent('#imp_tip')));
  ok('控制台 0 报错（导出）', A.errors.length === 0, A.errors.join(' | '));
  await A.ctx.close();

  /* ============ ② 干净浏览器导入 ============ */
  console.log('\n=== ② 干净浏览器导入 ===');
  const B = await newPage(browser);
  await B.page.goto(BASE, { waitUntil: 'load' });
  await B.page.evaluate(() => localStorage.clear());
  await B.page.reload({ waitUntil: 'load' });
  await B.page.waitForSelector('#imp_import');
  const nBuiltin = await B.page.evaluate(() => (globalThis.BUILTIN_ARTICLES || []).length);
  const sB0 = await snap(B.page);
  ok('导入前是空库（只有内置文章卡片，导入文章 0 篇）',
    sB0.arts.length === 0 && sB0.cards === nBuiltin, JSON.stringify({ arts: sB0.arts.length, cards: sB0.cards, builtin: nBuiltin }));
  const tipB = await doImport(B.page, bakPath);
  const sB = await snap(B.page);
  ok('提示为成功导入', /已从备份导入：新增 2 篇/.test(tipB), tipB);
  ok('两篇文章都进来了且顺序正确', sB.arts.map(a => a.id).join(',') === 'u_test_a,u_test_b', JSON.stringify(sB.arts.map(a => a.id)));
  ok('正文逐字符一致（含换行/引号/emoji/零宽/首尾空格）',
    sB.arts[0].text === ART1.text && sB.arts[1].text === ART2.text);
  ok('标题/作者/来源/builtin 正确', sB.arts[0].title === ART1.title && sB.arts[0].author === '杜甫' && sB.arts[0].builtin === false);
  ok('练习进度与最好成绩一致', JSON.stringify(sB.prog.u_test_a) === JSON.stringify(PROG.u_test_a) &&
    JSON.stringify(sB.prog.jingyesi) === JSON.stringify(PROG.jingyesi), JSON.stringify(sB.prog));
  ok('本机无设置时套用了备份设置', sB.cfg && sB.cfg.fontSize === 5);
  ok('卡片渲染 = 内置 + 2 篇导入', sB.cards === nBuiltin + 2, sB.cards + ' / builtin=' + nBuiltin);
  ok('卡片标题没乱码', (await B.page.textContent('.a_card[data-id="u_test_a"] .a_name')) === ART1.title);
  ok('控制台 0 报错（导入）', B.errors.length === 0, B.errors.join(' | '));

  /* ============ ③ 撤销导入 ============ */
  console.log('\n=== ③ 撤销导入 ===');
  ok('提示里有「撤销导入」按钮', !!(await B.page.$('#undo_import')));
  await B.page.click('#undo_import');
  await B.page.waitForSelector('#imp_export');
  const sU = await snap(B.page);
  ok('撤销后文章与进度回到导入前（空）', sU.arts.length === 0 && Object.keys(sU.prog).length === 0, JSON.stringify(sU));
  ok('撤销提示正确', /已撤销导入/.test(await B.page.textContent('#imp_tip')));

  /* ============ ④ 重复导入 + 合并 ============ */
  console.log('\n=== ④ 重复导入 / 合并 ===');
  await doImport(B.page, bakPath);
  const tipDup = await doImport(B.page, bakPath);
  const sD = await snap(B.page);
  ok('重复导入不新增、不重复卡片', /没有需要合并的新内容/.test(tipDup) && sD.arts.length === 2 && sD.cards === nBuiltin + 2, tipDup + ' / cards=' + sD.cards);

  // 在本机改同一 id 的正文 + 把成绩改低；另一个文件带更好成绩
  await B.page.evaluate(() => {
    const arts = JSON.parse(localStorage.getItem('nzd_articles_v1'));
    arts[0].text = '本机改过的正文，不能被备份覆盖。';
    localStorage.setItem('nzd_articles_v1', JSON.stringify(arts));
    const p = JSON.parse(localStorage.getItem('nzd_progress_v1'));
    p.u_test_a = { done: true, attempts: 1, best: { speed: 50, accuracy: 80, duration: 90 } };
    localStorage.setItem('nzd_progress_v1', JSON.stringify(p));
  });
  await B.page.reload({ waitUntil: 'load' });
  await B.page.waitForSelector('#imp_import');
  const tipMerge = await doImport(B.page, bakPath);
  const sM = await snap(B.page);
  ok('同 id 文章：本机正文保留，不被备份覆盖', sM.arts[0].text === '本机改过的正文，不能被备份覆盖。', sM.arts[0].text);
  ok('同 id 成绩：更好的备份成绩会刷新进来', sM.prog.u_test_a.best.speed === 88 && sM.prog.u_test_a.attempts === 3, JSON.stringify(sM.prog.u_test_a));
  ok('合并提示含「已有 2 篇保持不变」与「刷新最好成绩」', /已有 2 篇保持不变/.test(tipMerge) && /刷新最好成绩 1 条/.test(tipMerge), tipMerge);

  /* ============ ⑤ 坏文件全部拒绝 ============ */
  console.log('\n=== ⑤ 坏文件全部拒绝且本机数据不动 ===');
  const beforeBad = JSON.stringify(await snap(B.page));
  const bads = [
    ['空文件', ''],
    ['截断的 JSON', raw.toString('utf8').slice(0, Math.floor(raw.length / 2))],
    ['非 JSON 文本', 'hello 这不是备份'],
    ['app 不对', JSON.stringify({ app: 'other', version: 1, articles: [], progress: {} })],
    ['版本过高', JSON.stringify({ app: 'nzd', version: 99, articles: [], progress: {} })],
    ['文章缺 text', JSON.stringify({ app: 'nzd', version: 1, articles: [{ id: 'u_x', title: 't' }], progress: {} })],
    ['文章 id 非法(__proto__)', JSON.stringify({ app: 'nzd', version: 1, articles: [{ id: '__proto__', text: 'abc' }], progress: {} })],
    ['进度格式错', JSON.stringify({ app: 'nzd', version: 1, articles: [], progress: { u_a: { best: { speed: '快' } } } })],
    ['articles 不是数组', JSON.stringify({ app: 'nzd', version: 1, articles: {}, progress: {} })]
  ];
  for (let i = 0; i < bads.length; i++) {
    const p = path.join(tmp, 'bad' + i + '.json');
    fs.writeFileSync(p, bads[i][1], 'utf8');
    const tip = await doImport(B.page, p);
    const s = await snap(B.page);
    ok('拒绝「' + bads[i][0] + '」且不动本机数据',
      /⚠ 导入失败/.test(tip) && JSON.stringify(s) === beforeBad, tip);
  }

  /* ============ ⑥ BOM 文件可导入 ============ */
  console.log('\n=== ⑥ BOM（记事本另存 UTF-8）===');
  const C = await newPage(browser);
  await C.page.goto(BASE, { waitUntil: 'load' });
  await C.page.evaluate(() => localStorage.clear());
  await C.page.reload({ waitUntil: 'load' });
  await C.page.waitForSelector('#imp_import');
  const bomPath = path.join(tmp, 'bom.json');
  fs.writeFileSync(bomPath, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), raw]), 'binary');
  const tipC = await doImport(C.page, bomPath);
  const sC = await snap(C.page);
  ok('带 BOM 的备份能正常导入且无乱码', /已从备份导入：新增 2 篇/.test(tipC) && sC.arts[0].text === ART1.text, tipC);
  await C.ctx.close();

  /* ============ ⑦ 写入中途配额失败 → 回滚 ============ */
  console.log('\n=== ⑦ 写入中途配额失败 → 回滚 ===');
  const sPre = await snap(B.page);
  await B.page.evaluate(() => {
    window.__origSet = Storage.prototype.setItem;
    window.__failKeys = { 'nzd_progress_v1': 1 };
    Storage.prototype.setItem = function (k, v) {
      if (window.__failKeys[k]) throw new DOMException('quota', 'QuotaExceededError');
      return window.__origSet.call(this, k, v);
    };
  });
  const tipFail = await doImport(B.page, bakPath);
  const sPost = await snap(B.page);
  ok('进度写入失败时提示导入失败（不静默）', /⚠ 导入失败/.test(tipFail) && /存储空间已满/.test(tipFail), tipFail);
  ok('文章已回滚、进度不变（本机数据无改动）', JSON.stringify(sPost) === JSON.stringify(sPre),
    JSON.stringify({ pre: sPre.arts.length, post: sPost.arts.length }));
  ok('控制台 0 报错（全程）', B.errors.length === 0, B.errors.join(' | '));
  await B.ctx.close();

  await browser.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  console.log('\n===== v0.20 备份 结果：PASS ' + PASS + ' / FAIL ' + FAIL + ' =====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
