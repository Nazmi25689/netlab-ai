# NetLab AI V5.1 测试报告（TRAE 实测）

所有数字来自本次在 TRAE 项目目录内的真实执行，未做任何修饰。

## 1. 自动化测试

| 命令 | 结果 |
| --- | --- |
| `npm test`（vitest） | **16 个文件 / 324 项全部通过**（V5.0 基线 282 项 + 本次新增 42 项） |
| `npx tsc --noEmit` | 通过，无类型错误 |
| `npm run build` | 前端生产构建 + `vite build --ssr server/index.mjs` 服务端构建通过 |
| `npm run offline` | 生成单文件离线版 `dist/NetLab-AI-v5.html` |

新增测试文件与覆盖点：

- `src/engine/__tests__/classroom.test.ts`（34 项）：8 套模板参考解满分 + 初始故障必然失分；
  OSPF 三台路由器故障得分（R2 故障 30 分，其余 0 分）；30/30/40 分值结构；
  **只补静态路由绕过 OSPF 拿不到协议分与绕行分**；等效解满分；其余七种题型的修复验证；
  预检（无故障、假故障、分值不等于 100、评分项冲突、目标不在拓扑中）；
  名单校验、提交次数上限、越班提交、已结束提交、结构篡改拒绝、断链状态恢复；
  复核校验、批量验收、统计、CSV 转义；学生视图脱敏。
- `src/engine/__tests__/classroomStore.test.ts`（5 项）：演示仓库的建班、发布、提交、复核、批量验收、关闭、重置、归档。
- `src/engine/__tests__/qr.test.ts`（3 项）：矩阵尺寸、定位图案、path 覆盖模块数。

## 2. 界面冒烟（Playwright + 本机 Edge 159）

`npm run test:preview`

- `scripts/home-smoke.cjs`：**通过**（六大入口、撤销重做、草稿、华为/思科命令练习、数据包对比、盲排考场、响应式）
- `scripts/campus-smoke.cjs`：**通过**（校园网综合实训、DHCP 6/6、脱敏与体积保护、离线）
- `scripts/classroom-smoke.cjs`：**通过**
  教师建班 → 出题（预检通过）→ 发布 → 学生专属链接进入 → 画布选中 R2 → 勾选启用 OSPF →
  提交 → **服务端评分 100 分** → 教师刷新查看 → 复核 95 分 → 学生刷新看到「教师复核 95 分」；
  另含离线单文件演示模式、90 秒演示（下一步 / 暂停 / 继续 / 退出）、首页三入口、390×844 无横向溢出。

## 3. 服务端冒烟（纯 Node，无浏览器）

`npm run test:online`：**通过**，覆盖

- `/api/health`、教师工作区创建、班级保存与名单校验、发布前服务端重新预检；
- 学生视图不含教师密钥、不含故障清单、不含参考答案；另一位学生的密钥看不到他人提交；
- **伪造 `score: 100`、`name: 学生 02` 被忽略**，服务端按提交拓扑重算为 30 分；
- 学生调用 `review` / `class` / `publish` / `close` / `regrade` 全部 403；教师调用 `submit` 403；
- revision 冲突 409、结构篡改 400、非 POST 405、非 JSON 415、超大请求体 413；
- 复核、批量验收、跨教师工作区隔离（第二个教师看不到第一个教师的班级与作业）；
- 静态托管 200，`/.netlab-data/store.json` 与路径穿越 404；
- **服务进程重启（同一数据目录）数据仍在**；**换数据目录（= 重新部署）数据不存在，返回 403**；
- 部署包目录 `dist-ssr/trae` 用同一数据目录可恢复；作业结束后学生不能再提交；
- 体验班级到期后失效；内存模式重启不保留；正式班级需管理员令牌。

## 4. 部署包实测

- `node scripts/pack-trae.mjs` 生成 `dist-ssr/trae/` 与根目录 `NetLab-AI-V5.1-TRAE.zip`。
- 把 ZIP 解压到系统临时目录（与项目目录无关），设置 `PORT=0`、`NETLAB_DATA_DIR` 后执行 `node server.js`：
  控制台输出 `NetLab AI <端口> file`，`/api/health` 返回 `{"ok":true,"storage":"file","version":"5.1.0"}`，
  `/` 返回 200。包内不含 `node_modules`、`.netlab-data`、密钥与真实学生数据。

## 5. 题目要求的 20 项验收对照

| # | 验收项 | 状态 | 证据 |
| --- | --- | --- | --- |
| 1 | 原有全部自动化测试 | 通过 | 282 项基线全部保留并通过 |
| 2 | TypeScript 类型检查 | 通过 | `tsc --noEmit` |
| 3 | 前端生产构建 | 通过 | `npm run build` |
| 4 | 后端构建 | 通过 | `npm run build:server` |
| 5 | 离线 HTML 测试 | 通过 | `npm run offline` + `home-smoke` 断网运行 |
| 6 | 六大首页入口 | 通过 | `home-smoke` 断言 `.hub-grid button` 仍为 6 个 |
| 7 | 华为与思科命令练习 | 通过 | `home-smoke` vendor exercises OK |
| 8 | 校园网综合实训 | 通过 | `campus-smoke` |
| 9 | NAT 和 CHAP 回归 | 通过 | `campusAudit.test.ts` 46 项 |
| 10 | 教师创建并发布作业 | 通过 | `classroom-smoke` + 截图 02/03/04 |
| 11 | 学生独立会话提交 | 通过 | `classroom-smoke` + `online-smoke` |
| 12 | 服务端自动评分 | 通过 | `online-smoke` 伪造分数用例 |
| 13 | 教师人工复核 | 通过 | `classroom-smoke` + 截图 09/10 |
| 14 | CSV 成绩导出 | 通过 | `toCsv` 单测 + 导出按钮 |
| 15 | 师生权限隔离 | 通过 | `online-smoke` 越权与隔离用例 |
| 16 | 服务重启恢复 | 通过 | `online-smoke` 重启用例 |
| 17 | 不同数据目录重新部署 | 通过 | `online-smoke` fresh 目录返回 403 |
| 18 | 90 秒自动演示 | 通过 | `classroom-smoke` + 截图 11 |
| 19 | 移动端布局 | 通过 | 390×844 无横向溢出断言 + 截图 12/13 |
| 20 | 原有 V5.0 功能回归 | 通过 | `home-smoke` / `campus-smoke` |

## 6. 未验证项（如实说明）

- **TRAE 云端部署未实测**：按要求本次只做本地开发与验收，未覆盖现有 V5.0 云端站点。
  因此「TRAE 重新部署后数据是否保留」没有实测结论，只有本地「换数据目录即数据不存在」的等价验证。
- 二维码只做了矩阵与渲染层面的单测，**未用真实手机扫码验证**。
- 平板与课堂投屏未做专门实测（沿用 V5.0 画布能力）。

## 2026-12-14 · Codex 在 TRAE 目录复验

npm test 实测 16 文件 327 项通过。npm run offline 包含 tsc --noEmit、前端和服务端构建，均通过，Vite 提示 JS 包较大。
npm run test:online 通过。临时目录回拨第二名学生截止时间，重启后即使请求带未来时间也拒收。第一名学生保留截止时间和历史分。同目录恢复、换目录隔离、内存及权限用例通过。
npm run test:preview 三组通过。Edge 独立师生会话实测保存、刷新、提交、复核与 CSV 下载内容。390×844、768×1024 检查横向溢出。离线演示手动切至第二步，暂停再继续，用 Playwright 虚拟时钟推进至第六步及结束。见 [学生试做截图](screenshots/student-timer.png)。
node scripts/pack-trae.mjs 生成 7 文件压缩包。解压版 npm start 监听 127.0.0.1:5181，健康接口正常，首页 200。最后更新前端后核对后端哈希一致，重新解压并在 Edge 打开样例，显示剩余 30:00。

## 7. 2026-12-15 · V5.1.1 发布测试与云端线上验收（TRAE 实测）

### 7.1 本地全量测试（版本 5.1.1，全部通过）

| 命令 | 结果 |
| --- | --- |
| `npm test` | 16 文件 / **327 项通过** |
| `npx tsc --noEmit` | 通过 |
| `npm run build`（含 build:server） | 通过 |
| `npm run offline` | 通过，`dist/NetLab-AI-v5.html`（3.0 MB） |
| `npm run test:preview` | home / campus / classroom 三组通过（含新增 CSV 下载、计时、平板布局、虚拟时钟六阶段演示断言） |
| `npm run test:online` | 通过（含回拨截止时间拒收、伪造 deadline 字段无效） |
| `npm run pack:trae` | 通过；`NetLab-AI-V5.1.1-TRAE.zip` 解压独立启动：health 返回 `version:"5.1.1"`、首页 200 |

### 7.2 云端线上验收（独立站点 37pqj591dkm4itjejqx，真实浏览器 + 真实线上 API，19 项全过）

- `/api/health` → `{"ok":true,"storage":"file","version":"5.1.1"}`；首页标题 V5.1.1
- 教师线上建班、发布 OSPF（预检通过）、学生专属链接进入
- 服务端生成截止时间且重读不重置；学生视图无参考答案/故障清单
- **伪造 `score:100` 被忽略**，服务端按初始故障拓扑重算 30 分
- 学生保存草稿后刷新：草稿恢复，倒计时 29:54 → 29:51（仅流逝 3 秒，未重置）
- 修复 R2 OSPF 后提交 100/100；教师复核 95；CSV 含自动分 100 / 最终分 95 / 评语
- 学生刷新看到「教师复核 95 分」；再次提交后历史成绩为 第1次 30 / 第2次 95 / 第3次 100
- `/#student` 无需教师直接开始样例实验；`/#demo` 六阶段走完且**零 /api 调用**（未创建教师工作区）
- 原 V5.1 站点 health 5.1.0 可用；两个 V5.0 静态站均 200

线上截图：`screenshots/online-teacher.png`、`online-student-countdown.png`、`online-student-review.png`、`online-student-sample.png`、`online-demo.png`。

### 7.3 未验证项（如实说明）

- 云端重部署后数据持久性仍未实测（数据在实例 TMPDIR，重部署预期不保留）。
- 二维码未真机扫码；真机双设备试讲未做。
- 旧 V5.1 站点（5.1.0）与新 V5.1.1 站点并存，旧站点保留至用户决定处置。

## 8. 2026-12-15 · V5.1.2 电脑端体验优化版（TRAE 实测）

### 8.1 定位调整与删除项

产品定位调整为「面向电脑端的智慧网络实验教学平台」。删除：`src/engine/qr.ts`、`qr.test.ts`（3 项）、
`qrcode-generator@2.0.4` 依赖、`ClassroomShared` QrCode 组件、教师端扫码作答区块、
`App.tsx` isMobile/mobilePanel 移动端逻辑、移动端冒烟断言与移动端截图项。
**保留**复制链接、桌面窗口缩放/多分辨率适配；小屏仅提示建议电脑浏览器访问（不封锁）。

### 8.2 本地全量测试（版本 5.1.2，全部真实执行）

| 命令 | 结果 |
| --- | --- |
| `npm test`（vitest） | 16 文件 / **324 项全部通过**（327 - 3 项二维码测试；V5.0 基线 282 项全保留，核心测试标准未降低） |
| `npx tsc --noEmit` | 通过 |
| `npm run build`（含 build:server） | 通过 |
| `npm run offline` | 通过，`dist/NetLab-AI-v5.html` |
| `npm run test:preview` | home / campus / classroom 三组通过；classroom 新增桌面 5 档分辨率（1280×720 / 1366×768 / 1440×900 / 1536×864 / 1920×1080）无横向溢出断言，演示画布 1920×1080 → 1280×720 → 1100×650 尺寸变化后全部设备仍在画布内 |
| `npm run test:online` | 通过（服务端评分、越权、隔离、重启恢复、换目录、过期清理等全部保留） |
| `npm run pack:trae` | 通过；`NetLab-AI-V5.1.2-TRAE.zip` 解压到独立临时目录启动：health `{"ok":true,"storage":"file","version":"5.1.2"}`、首页 200 |

桌面截图（`screenshots/v512/`，13 张）：1280×720 与 1920×1080 两档采集首页/自由实验/教师工作台/学生实验/演示等，
与根目录 V5.1.1 旧截图（含移动端截图）形成前后对比。

### 8.3 云端真实验收（独立新站点 37pqrsspy6dca1rl53q，30/30 全过）

**Part A · 线上 API（14 项）**：health 返回 5.1.2；教师工作区创建；建班；发布 OSPF 并生成两名学生专属密钥；
学生视图生成截止时间且无参考答案；间隔 2.2 秒重读 deadline 完全一致（倒计时不重置）；
**伪造 `score:100`/`name:学生 02` 被忽略**，服务端按故障拓扑重算 30 分；首次提交 revision 1；
修复后重交 100 分且历史成绩含 30；教师复核 95 分与评语保存；学生看到复核与历史；
学生越权调用 review/class/publish/close/regrade 全部 403；第二个教师工作区看不到任何班级/作业、越权复核 404。

**Part B · 线上浏览器（16 项，Playwright + 本机 Edge 真实浏览器）**：首页标题 V5.1.2 与三个核心入口；
六大学习入口 `.hub-grid button` 仍为 6 个；首页与教师工作台 5 档桌面分辨率无横向溢出；
600×800 小屏显示「为获得完整实验体验，建议使用电脑浏览器访问」提示条；
**双浏览器会话**：教师建班（评委体验 · 2 班）→ 预检通过 → 发布 → 学生专属链接作答 →
保存进度后刷新草稿保持、倒计时 30:00 → 29:55（未重置）→ 修复 R2 OSPF 提交 **100/100** →
教师刷新 → 复核 95 → **CSV 导出**含「评委 01 · 100 · 95 · 评语」→ 学生刷新看到「教师复核 95 分」；
`/#demo` **零 /api 调用**（不创建教师工作区），1920×1080 → 1280×720 → 1100×650 窗口变化后
全部设备节点仍在画布内，六阶段完整走完并退出；旧 V5.1.1 站点 health 5.1.1 可用，两个 V5.0 静态站 HTTP 200。

线上截图：`screenshots/online-v512-home.png`、`online-v512-home-small.png`、`online-v512-teacher.png`、
`online-v512-student.png`、`online-v512-review.png`、`online-v512-demo.png`、`online-v512-demo-small.png`。

### 8.4 未验证项（如实说明）

- 云端重部署后数据持久性仍未实测（数据在实例 TMPDIR，重部署预期不保留；本地 `test:online` 有换目录等价验证）。
- 服务端超时拦截在线上无法加速时钟实测，沿用本地 `test:online` 结论（回拨截止时间后提交被拒收）。
- Windows 系统显示缩放未做系统级 DPI 实测（浏览器视口以 CSS 逻辑像素计算，不受系统缩放影响）。
- 小屏只验证了提示条显示（600×800），未验证移动端完整操作流程（按定位不再维护）。

### 8.5 V5.2.0 / 5.2.1-rc.1 测试（2026-12-15，真实执行）

**单测**：356/356 通过（原 324 + 新增 32）。
- `aiAssist.test.ts` 23 项：正常 AI 响应（含代码围栏 JSON）解析、标题回退、时长/次数夹取、
  非法故障剔除、总分≠100/索引越界/模板不存在/名称重复/无合法故障等非法响应全部拒绝、
  应用后判分方式不变、3 个预置示例全过引擎预检（参考解 100、初始 <100）、
  fetchAiDraft 成功/HTTP 401/无 Key/网络异常回退。
- `assignmentAnalytics.test.ts` 9 项：空数据如实返回、重交去重（每人最新一次）、
  复核分优先分布、知识点聚合（route 7/9）、低分/薄弱/正向建议、LAB_DIMENSION 覆盖 8 模板。

**类型与构建**：`npx tsc --noEmit`、`npm run offline`（build + build:server + 单文件）通过。

**界面冒烟（Playwright + 本机 Edge）**：
- `home-smoke.cjs`：三主入口、返回路径（学生学习/画布/厂商链式）、草稿、缩放全过。
- `campus-smoke.cjs`：校园网实训全过。
- `classroom-smoke.cjs`（扩展）：AI 面板与免 Key 预置示例、无 Key 生成提示且**草稿不变**、
  预置示例解析→引擎预检→应用后标题变化且预检通过、设备 IP 改非法 → 预检未通过并提示
  「不是合法 IPv4」→ 恢复后通过、发布→学生作答 100 分→复核 95→工作台出现
  成绩分布/知识点掌握与薄弱项/针对性教学建议/统计口径；多分辨率与演示重适配回归全过。

**联机**：`npm run test:online` 全过（服务端评分、师生隔离、越权拒绝、重启恢复、换目录、
过期清理、静态托管）。**部署包**：`npm run pack:trae` 后独立启动 health 返回 `version:"5.2.0"`。

**截图**：docs/v5.1/screenshots/v521rc1/（16 张，含 03b AI 出题预览、03c 设备参数编辑、08b 统计增强）。

### 8.6 V5.2.1 最终打磨测试（2026-12-15，真实执行）

**单测**：357/357 通过（assignmentAnalytics 10 → 11 用例）。
- 新增「1 人交满分其余未交」：提交率 25% 提醒存在、高均分结论限定「已提交样本」且明确
  「不能代表全班」、全站建议不含「全班掌握良好」。
- 新增「薄弱项失分原因聚合」：建议中的失分原因与 `gradeSubmission` 逐行 detail 一致（去前缀
  「失分原因：」），带「3 人次」计数与「主要失分原因」字样。
- 原「无薄弱项且高均分」用例补断言：正向建议措辞为「已提交学生平均最终分 … 掌握良好」，
  不含「全班掌握良好」。

**类型与构建**：`npx tsc --noEmit`、`npm run offline`（build + build:server + 单文件）通过。

**界面冒烟（Playwright + 本机 Edge）**：
- `home-smoke.cjs`、`campus-smoke.cjs` 全过。
- `classroom-smoke.cjs`（演示改 8 阶段）：第 2 步断言「未调用（任何）模型」文案、第 3 步断言
  引擎预检；离线单文件用假时钟按阶段边界（15/10/20/10/10/10/5 秒）快进到第 3~8 步与「演示结束」；
  统计口径、AI 出题、设备参数、师生全流程与多分辨率回归全过。

**联机**：`npm run test:online` 全过。**部署包**：`npm run pack:trae` 生成
`NetLab-AI-V5.2.1-TRAE.zip`；独立启动（PORT=8124）health 返回 `version:"5.2.1"`。

**产物与截图**：`node scripts/offline.mjs` 后 `dist/NetLab-AI-v5.html` 与 zip 同时存在；
截图 docs/v5.1/screenshots/v521/（22 张：首页、03b/03c/08b 新功能、演示 8 阶段、1280×720 与 1920×1080）。

**遗留**：同 8.5（云端重部署数据持久性、服务端超时拦截、系统级 DPI、小屏完整流程未实测，按定位维持）。
V5.2.1 仅本地提交，未推送未部署未打标签，待用户独立验收。

### 8.7 V5.2.1 补充修复测试：演示首屏适配（2026-12-15，真实执行）

- 用户 Edge 验收反馈：1280×720 下第 6 步页面高 1257（复核 95 分在 y=1203）、第 7 步口径说明在 y=802，
  多步重复证据超出首屏。修复后新增断言：1280×720 与 1366×768 两轮，暂停计时器逐「下一步」走完 8 步，
  每步关键元素（痛点 / 未调用模型 / 引擎预检与发布 / 断链结果 / 评分 30→100→95 与扣分原因 /
  知识点·建议·样本口径 / 行动入口按钮）boundingBox 底部 ≤ 视口高 + 1px，全部通过；
  拓扑节点不超画布断言每步通过。
- 回归：357/357 单测、tsc、offline、home/campus/classroom 三组冒烟、test:online 全过；
  部署包独立启动 health 5.2.1；产物按序重建（pack:trae → offline.mjs）并存；截图重拍 v521/（22 张）。
