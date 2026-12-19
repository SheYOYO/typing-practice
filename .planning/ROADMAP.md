# ROADMAP.md — 主索引（每会话唯一必读）

> **分层**（越往下越少读）：
> **L0** `.workbuddy/memory/MEMORY.md`（指针+5 条硬规则）
> → **L1 本文件**（主索引，硬上限 6000 字符）
> → **L1.5** `ROADMAP.archive.md`（历史，无上限，靠指针抵达）
> → **L2** `findings.md` / `task_plan.md` / `progress.md`（**grep 定位，绝不整篇读**）
> → **L3** `.workbuddy/memory/YYYY-MM-DD.md`（每日日志，极少读）
>
> 超限？把不再影响下一决策的小节**原样搬**到 `ROADMAP.archive.md`，留一行结论+指针。
> 收尾跑 `python .planning/roadmap_check.py`（非零退出=不合格）。

## 0. 会话仪式（勿跳）

1. 读本文件；2. 要细节就按指针 grep L2 那一节；3. 收尾更新「Next」、追加 findings、跑 `roadmap_check.py`。

## 1. 不可妥协规则（用户硬要求，全文见 `产品底线.md`）

1. 拼音仅提示、判分只看汉字逐位比对（`typed[i]===target[i]`）。
2. 逐格对齐（汉字+标点 ≤0.6px）：word_label/input_box 水平 padding 必须 0 + `applyCharWidths()` 钉宽。
3. 换行照搬原站两层逻辑（按换行符分行 + 输入框二分定长续切，超长句腰斩）→ F15。
4. 纯前端离线、file:// 直开、零构建、零第三方库、数据只存 localStorage。
5. 改动后必跑无头回归，控制台 0 报错。

## 2. 在哪 / 可改什么

| 区域 | 细节在 | 状态 | 可编辑层 |
|---|---|---|---|
| 打字判定/折行/对齐引擎 | `js/engine.js` + `js/pinyin.js` | 全绿 | L2 `findings.md` F3/F12/F15 |
| 主界面卡片/导入/删除 | `js/app.js` + `css/app.css` | 全绿 | L2 `findings.md` F16/F17/F18 |
| 打字页观感/深色/背景 | `css/level.css` + `bg/` | 全绿 | L2 `findings.md` F13/F14 |
| 音效 | `js/audio.js`（zzfx 合成） | 全绿 | L2 `findings.md` F12 |
| 红线清单 | `产品底线.md` | 权威 | 只增不改 |

## 3. 工作规则（判定级；全文去 findings.md）

- 输入法组字期不判定；以拉丁字母/空格/逗号结尾跳过 → F12。
- 当前行下划线整行 `#205b02@.3`，只改字色不改 cursor 色 → F14/F15。
- 删除=按钮式两步（激活→点卡片），必带撤销 → F18。
- docx 解析用原生 DecompressionStream，禁第三方库 → F16。

## 4. 环境事实（已实测，别再重测）

- 原站 CSS：`v.mamioo.com/static/dazi/level.css`（53KB）；判定入口 `studentCtrl.processPara`。
- 无头测试：Playwright + `chromium_headless_shell-1243`；CDP `Input.imeSetComposition` 模拟输入法。
- 1440px/30px 下每行 27 字；`getMaxCharsByFilling()-2`、最小 10。
- 本地静态服务器 8899 用于回归；`file://` 直开同样可用。

## 5. 已完成 → 仍在用的结论（历史在 ROADMAP.archive.md）

| 项 | 仍需要的结论 | 指针 |
|---|---|---|
| 折行规则 | 服务端按换行符分行 + 前端定长续切，非按标点 | F15 |
| 卡片取值 | 220×230 / radius15 / 蓝调柔影 | F16 |
| 逐格对齐 | 三条件缺一不可 | F14 + 产品底线 §5 |
| 删除交互 | 按钮两步式 + 撤销 | F18 |
| 打字页对照口径 | 标题/0CPM/上一关下一关/字号档 16~90 默认 3/行宽 900/每行 27 字 | F19 |
| **per 恒为 27** | 原站测量探针恒 30px；**别再让它跟字号走**（否则档1 会变 53 字/行） | F22 |
| 朗读键 | 用户要求 = **右 Ctrl**（原站是空格）；空格已是普通输入键 | F22.5 |
| 中文标点 | `Util.toChinesePunct()` 幂等，渲染前统一过一遍 | F22.5 |
| 文章编辑入口 | 导入确认弹层 + 卡片 ✎ 共用一套；**编辑不改 id → 进度/最好成绩保留** | F23 |
| 主页导入区 | 一排**组块按钮**（自定义文章 / 导入文档 / 删除 / 示例），正文编辑全走弹层 | F24 |
| 打对字色 | **用户要求黑 #333**（原站实为 #0086d2 蓝，回退改一行） | F20.1 |
| 清空练习进度 | **已按用户要求移除**，勿再加回 | F20.2 |
| 编辑弹窗「清理符号」 | 半角→中文全角 + 删打不出的字符（白名单），**可撤销**；紧邻「取消」 | `产品底线.md` §8.2 |
| 删除确认 | × 与删除模式**都先弹** `#confirm_mask`；默认焦点「取消」、Esc 取消、回车不绑删除 | `产品底线.md` §7.2 |
| 组字期间不抢键 | `composing/isComposing/keyCode 229` 一律 return，←/→/Esc 归输入法 | §一.3 |
| 存储写入 | 失败必须报错；禁止 `catch (e) {}` 静默吞异常 | §六.18.1 |
| 确认弹窗 | 统一 `Util.confirm()`；**禁用原生 `confirm()`**（会卡住输入法） | §六.18.2 |
| 刷新拦截 | 练习中 `beforeunload`，离开即解除 | §六.18.3 |
| 长文性能 | `content-visibility:auto` + 准确的内容盒占位高度；探针必须 `visible` | §二.6.4 |
| 点击回改 | `maxReached` 内一律可点；回头改字**不跳行**；带字只带进空行 | §五.14.1 |
| 备份迁移 | 导出/导入 JSON；导入只合并（同 id 留本机正文、成绩取好）；坏文件全拒；可撤销导入 | F25 |
| 稳定性加固 | records 逐位重算；finish/定时器可取消；标题转义；损坏存档另存 `_corrupt`；写失败回滚；id 不撞车；焦点圈定；多标签同步 | F26 |

## 6. Next（唯一起点）

**v0.15~v0.19 已修 P0/清理符号/四隐患/长文性能/点击回改；v0.20 导出导入备份（F25，专项 36 项）；v0.21 稳定性加固（F26，专项 42 项）。主回归 63 项全绿。** 剩余待办按优先级：

1. **多音字拼音全错**：字典每字一读，长→zhang / 行→xing / 乐→le。提示是唯一辅助，需词组级取音。
   ⚠ 本机**无外网**（github TLS 握手直接失败），拿不到 phrase-pinyin-data 语料；
   要么手搓高频多音字规则表（易错），要么等有网时再生成。**先确认数据来源再动手。**
2. **标点统一误伤**：`12:30→12：30`、`don't→don‘t`、`<重点>→《重点》`、`3∶1→31`、`25℃→25`，写库后不可逆。
   可选方案：加一张「等价替换表」（∶→：、℃→摄氏度、±→正负）再走白名单。
3. **文档失序**：CHANGELOG 中 v0.12~v0.14 按追加顺序排在 v0.1 之后，v0.11 缺失；
   `产品底线.md` 章节号「6」重复。

- 📦 仓库 **https://github.com/SheYOYO/typing-practice**（public）。
  推送**永远走** `python .planning/tools/push_to_github.py`（`--check` 只核验）。
  ⚠ 本机 `github.com` 解析到不可达 IP + schannel 吊销检查离线，直接 `git push` 必失败，见 F21。
- ⚠ **打对字色是「用户要求」而非原站值**（原站实测 #0086d2 蓝，见 F20.1）。
- ⚠ **列表按钮内部可能含 `<svg>`，别直接读 `e.target.dataset`，一律用 `closest()`**（见 F23.3）。
- 🧪 回归需要 `playwright-core`，**仓库内不装**（零依赖）。本机已有那份可用：
  `NODE_PATH="<含 playwright-core 的 node_modules>" node .planning/tools/regression.cjs`
  （先起 `python -m http.server 8899 --bind 127.0.0.1`）。专项复现：`tools/probe_p0_bugs.cjs`。
- 原站取证物在 `.planning/reference/`（**不入库**）；复现脚本在 `.planning/tools/`
  （需先在根目录起 8899 静态服务）。
- **已知仍未对齐、等用户发话**（详见 F19.5）：快捷键条原站默认隐藏、启动遮罩
  「鼠标点我 或 按 空格键 开始」、结算页速度/时长单位。
- 新需求先查 `ROADMAP.archive.md` / CHANGELOG 是否已做过。

## 7. 阻塞 / 等用户（勿动）

- 无。
