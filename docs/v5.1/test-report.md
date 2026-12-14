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
