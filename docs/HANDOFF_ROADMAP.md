# NetLab AI（拓扑诊所）— 全周期接手指南与后续优化总览

> **文档用途**：任何新会话或外部协作智能体只需先读完本文件，即可 100% 掌握项目现状、参赛红线、代码架构、后续 Stage 8–9 完整提示词与终极交稿 SOP，无缝接手推进。

---

## 1. 项目卡片与硬边界（接手必读）

| 项目项 | 内容 |
| :--- | :--- |
| **项目名称** | `NetLab AI（拓扑诊所）` — 面向网络工程本科生与初学者的「全周期 AI 网工学习与排障教练」 |
| **参赛赛事** | TRAE AI 全国大学生创造力大赛 · **赛道**：`学习科研` · **截稿**：`2026-12-25` |
| **线上地址** | `https://37p0zzmzr5o3967ueen.traesite.cn`（部署 ID：`dep_6b1b6b90d37e61657e82a9e7`，当前为 Stage 4 版本，终极版待 Stage 9 重新部署刷新） |
| **GitHub 仓库** | `https://github.com/Nazmi25689/netlab-ai`（比赛前保持 **Private**；12.25 截稿后改为 **Public** 并 Pin 置顶作求职作品集） |
| **本地项目根目录** | `d:\Users\huxin\Documents\Trae-CN\NetLab AI` |

### 必须遵守的四条铁律
1. **源码修改边界**：所有业务源码（`src/`、构建配置）必须由用户在 **Trae CN** 中分阶段新建独立会话编写；外部协作智能体**严禁直接修改 `src/` 代码**，只负责架构设计、提示词编写、独立构建/浏览器实机 QA、文档沉淀与 Git 存档。
2. **过程留痕**：每个大阶段在 Trae CN 新开独立会话并保留历史记录；阶段完成后提取 **TRAE Session ID**（操作法：在 Trae CN 对话流中前景双击回复气泡旁的 `TRAE` 头像图标复制）并截过程图存入 `docs/trae-process/`。
3. **踩坑即时记录**：实机 QA 发现任何 bug 或溢出，第一时间提醒用户截图存证（`docs/pitfalls/`），修复后按「问题现象 → 根因 → 解决方法 → 心得」写入 `DEV_LOG.md`。
4. **Git 存档与安全**：每阶段测试 + 构建 + 浏览器 QA 全绿后立即 `git commit` + `git push origin main`；严守 `.gitignore`（绝不提交 `node_modules/`、`.env*`、`*.mp4`）。

---

## 2. 当前代码架构地图（截至 Stage 7，8 个测试文件 / 117 条单测全绿）

### 核心引擎层（`src/engine/`）
- `types.ts`：唯一数据契约（`Topology`、`Device`、`DeviceInterface`、`Link.disabled`、`PacketSnapshot`、`RouteTableRow`、`TraceStep`、`PingResult`、`FixSuggestion`）。
- `ip.ts`：IPv4 / CIDR / 子网掩码 / 反掩码计算。
- `simulator.ts`：去程 + 回程确定性 Ping 引擎（L2 Access/Trunk/VLAN、dot1q 单臂路由、静态路由 LPM、单区域 Dijkstra OSPF + 断线重收敛、`inspectRoutingTable` 实时 RIB、Router ACL + 隐式 deny、Easy IP/PAT 出口 NAT、Wireshark 逐跳 `PacketSnapshot`）。
- `fixApplier.ts`：10 类结构化补丁纯函数 `applyFix(topology, fixSuggestion)`。
- `cliExporter.ts`：华为 VRP 与思科 IOS 配置导出（含思科物理口 `no shutdown`、扩展 ACL 合法号段 `100-199`、NAT `overload`）。
- `configReviewer.ts`（Stage 7）：8 条工程级静态协议审查规则，`reviewTopologyConfig(topology)` 输出致命/警告/建议与 100 分制健康度。
- `cliInterpreter.ts`（Stage 7）：华为 VRP / 思科 IOS 双厂商分层 CLI 解释器，支持缩写、`?` 上下文帮助、`Tab` 补全、真实报错、只读查表与写配置联动画布。
- `aiVision.ts`：多模态识图 JSON 清洗 `parseModelTopology` + 多轮自动纠错 `repairUntilGreen`。
- `reportBuilder.ts`：白底 A4 HTML/PDF 实验报告生成。
- `shareCodec.ts`：`#topo=v1.z.` 零后端 URL 分享与 JSON 导入导出。

### 场景与界面层（`src/scenarios/` & `src/ui/`）
- `scenarios/{defaultScenario,presets,aiLab}.ts`：9 大经典教学/闯关场景 + 免 Key AI 防幻觉模板。
- `ui/{DeviceNode,PacketEdge,DiagnosticPanel,ConfigPanel,ReviewPanel,CliTerminal,CliExportModal,AiLabModal,canvasUtils}.tsx` 与 `App.tsx`：浅色工程图纸风主界面（`#F8FAFC` / `#FFFFFF` / `#E2E8F0` / `#2563EB` / `#10B981` / `#EF4444` / `#F59E0B`；仅嵌入式 CLI 终端屏幕区使用 `#0F172A`）。

### 已归档 Session ID（Stage 1–4 已入库 `DEV_LOG.md` 与 `docs/forum-submission-post.md`）
- **Stage 1**：`2338004832096340:e7a54305f84a4fbb9cb319fb88220457_6b1abc79888383bda0fadea8.6b1ac4b8888383bda0fadf1e.6b1ac4b8888383bda0fadf1d:TraeWork CN.3.4.32.no_sid.no_ppe.T(2026/12/10 23:26:48)`
- **Stage 2**：`2338004832096340:856c8e88cc8c4f0791c6fb18eb0f844e_6b1ac197888383bda0fadedb.6b1ac197888383bda0fadedd.6b1ac197888383bda0fadedc:TraeWork CN.3.4.32.no_sid.no_ppe.T(2026/12/10 23:13:27)`
- **Stage 3**：`2338004832096340:d63b3a28495a4dc69cad13af7fb3f3e3_6b1ac1d7888383bda0fadef8.6b1ac1d7888383bda0fadefa.6b1ac1d7888383bda0fadef9:TraeWork CN.3.4.32.no_sid.no_ppe.T(2026/12/10 23:14:31)`
- **Stage 4**：`2338004832096340:53f20cb78b224fe9b03b69330b743320_6b1ade36888383bda0fadeff.6b1ade36888383bda0fae114.6b1ade36888383bda0fae113:TraeWork CN.3.4.32.no_sid.no_ppe.T(2026/12/11 01:15:34)`
- **Stage 5 / 6 / 7（及后续 8 / 9）**：待终稿前统一提取补齐。

---

## 3. 5 大核心痛点 × 全周期创新总览

| 网工学习痛点 | NetLab AI 对应创新模块 | 对比传统仿真器 (eNSP/PT) 与纯 AI 问答 |
| :--- | :--- | :--- |
| **1. 包到底死在哪一跳？** | 逐跳发包动画 + Wireshark 报文头透视 + 实时 RIB | 传统工具只给 `Request timed out`；我们给出每一跳 MAC/VLAN/TTL/NAT 铁证 |
| **2. 配对了不知为何对，配错了不知为何错** | **配置 Code Review（Stage 7）** + 因果链诊断 | 像 GitHub PR Review 一样按致命/警告/建议静态审配置 |
| **3. 可视化点选 → 真机敲命令断档** | **双厂商 CLI 默写终端（Stage 7）** | 同一设备 `[可视化 \| CLI 终端]` 无缝切换，敲错报真机错，敲对实时联动画布 |
| **4. 排障全靠玄学经验，没有盲排训练** | **盲排考场（Stage 8）** + **AI 幻觉猎手（Stage 8）** | 隐藏保姆提示，强制用工具箱/CLI 盲排，还训练学生给 AI 找茬 |
| **5. 做错就翻篇，反复栽在同一个坑** | **错题本 + 5 维能力雷达画像（Stage 8）** | 本地持久化记录失误与盲点，生成个性化能力雷达（含评委演示数据开关） |

> **UI 防臃肿铁律**：顶栏最多只在 Stage 8 新增 1 个紧凑按钮「📊 错题画像」，其余新能力全部嵌进右侧 Tab、现有弹窗 Tab 或左侧任务卡，确保 1280×720 与 390×844 零横向溢出。

---

## 4. 后续阶段完整提示词（直接复制发给 Trae CN）

### 第八阶段提示词（新开 Trae 会话：`8. 盲排考场、AI 幻觉猎手与错题画像`）

```text
请先阅读现有代码：`src/engine/types.ts`、`src/engine/simulator.ts`、`src/engine/configReviewer.ts`、`src/engine/cliInterpreter.ts`、`src/ui/AiLabModal.tsx` 与 `src/App.tsx`。

现在进入第八阶段：在不改动现有核心转发语义、不破坏现有 117 个单元测试、且顶部 `<header>` 最多只新增 1 个紧凑按钮「📊 错题画像」的前提下，完成「盲排故障注入考场」、「AI 幻觉猎手」与「错题本 + 5 维能力雷达画像」。保持浅色工程图纸风，确保 1280×720 与 390×844 零横向溢出。

一、盲排故障注入考场（解决“排障靠经验、无法训练”痛点）
1. 新增纯 TS 模块 `src/engine/faultInjector.ts`：
   - 导出 `injectRandomFaults(topology: Topology, count: 1 | 2, seed?: number): InjectedExam`：基于健康拓扑确定性注入 1~2 处隐蔽组合故障（删默认网关 / 颠倒 ACL 顺序 / 漏放 Trunk VLAN / 删回程静态路由 / 模拟物理断线 / 关掉出口 NAT），支持可选 `seed` 便于单测复现；返回 `{ faultedTopology, faults, hints }`。
2. 在 `src/App.tsx` 左侧任务卡增加「🎲 盲排考场」开关与难度（1 处故障 / 2 处复合故障）：
   - 开启盲排模式后：隐藏保姆级大白话丢包气泡与「一键修复」按钮，显示考试计时器、阶梯提示按钮（每次查看提示扣 10 分）、「排障工具箱」快捷入口（一键打开选中设备的 CLI 终端执行 `ping`/`tracert`/`display ip routing-table`/`display ip interface brief`/`display acl all`）以及「提交验通」判分按钮（调用 `simulatePing` 验证双向全绿即过关）。

二、AI 幻觉猎手（把“防幻觉”从演示升级为学生实战训练）
1. 新增 `src/engine/hallucinationHunter.ts`：
   - 内置 5 道精选「AI 生成的带坑配置」挑战题（覆盖：漏回程路由 / ACL 顺序写反 / 物理口误配 IP 缺子接口 / Trunk 漏放 VLAN / 出口漏配 NAT），每题包含完整拓扑、AI 给出的配置文本片段、标准答案（目标设备 + 幻觉类型）与协议因果链解析。
   - 导出裁判函数 `judgeHunterAnswer(challengeId, guessedDeviceId, guessedFaultKind)`，由确定性引擎判定对错并返回解析。
2. 升级 `src/ui/AiLabModal.tsx`：
   - 弹窗顶部增加双 Tab 切换：`[ 识图/文本验真 | 🎯 AI 幻觉猎手 ]`。
   - 「AI 幻觉猎手」Tab 展示当前挑战题的 AI 配置片段与「加载到画布排查」按钮，学生用发包、RIB、配置审查或 CLI 查表定位后，选择「哪台设备藏了幻觉」与「哪种协议幻觉」提交作答：答对 +10 分并展示完整因果链，答错 -5 分并自动记入错题本。

三、错题本与 5 维排障画像
1. 新增纯 TS 持久化模块 `src/engine/learningProfile.ts`：
   - 使用 `localStorage` 持久化记录：发包诊断丢包类型、盲排求助/失败、幻觉猎手误报、以及排障过程中点击无关设备的次数。
   - 计算 5 维能力分（0~100）：`路由`、`VLAN`、`ACL`、`OSPF`、`NAT 与网关`，并生成大白话薄弱点诊断文案（例如“你 60% 的失误集中在 ACL 顺序与回程路由”）。
   - 提供预设的「评委演示画像数据」开关函数，便于评委首次打开 1 秒看到完整雷达图与错题分析。
2. 新增 `src/ui/LearningProfileModal.tsx` 并接入 `src/App.tsx` 顶栏唯一新增紧凑按钮「📊 错题画像」：
   - 弹窗内用纯 SVG 绘制 5 维能力雷达图 + 薄弱点大白话总结 + 错题回放列表（点击「重做此题」自动切回对应场景或考题）+ 顶部「加载演示画像 / 切回我的记录」一键切换按钮。

四、单元测试与验收
1. 新增 `src/engine/__tests__/stage8.test.ts`（至少 26 条测试，使总测试数达到 143+）：
   - 覆盖 `faultInjector` 确定性注入必断且可修、阶梯提示与判分、5 道 `hallucinationHunter` 裁判逻辑、`learningProfile` 5 维雷达计算与错题聚合。
2. 运行 `npm test` 和 `npm run build`，确保全部测试通过且 `tsc --noEmit && vite build` 零报错。
```

---

### 第九阶段提示词（新开 Trae 会话：`9. 终极体验抛光、6步自动导览与部署上线`）

```text
请先检查 `src/App.tsx` 与全部弹窗/面板组件。

现在进入第九阶段（大赛终极收口）：
1. 将顶栏「30 秒体验」自动导览升级为 6 步高光串演：
   - ① 宿舍 ACL 爆红排障 → ② 一键修复通关 → ③ OSPF 断线重收敛 + 实时 RIB → ④ 配置 Code Review 跳设备 + CLI 默写终端查表 → ⑤ AI 建网验真 / 幻觉猎手 → ⑥ 错题画像与导出 A4 报告。
2. 全面细节抛光：
   - 所有弹窗补齐 `Esc` 键关闭、无障碍 `aria-label`、空状态提示；
   - 统一版本徽标为 `v3.0`，核查 1280×720 桌面端与 390×844 移动端均无横向溢出或按钮遮挡。
3. 运行 `npm test` 和 `npm run build` 验证全绿零报错后，在当前项目执行重新部署上线，刷新线上地址 `https://37p0zzmzr5o3967ueen.traesite.cn`。
```

---

## 5. 标准验收与终极交稿 SOP（给接手智能体）

1. **每阶段验收流**：`npm test` + `npm run build` → 本地 `npm run dev -- --port 5174 --strictPort` → 独立浏览器 QA（`1280×720` + `390×844` 零报错零溢出）→ 踩坑写入 `DEV_LOG.md` → `git commit & push`。
2. **终稿前清单（2026-12-25 前）**：
   - 提取 Stage 5–9 的 TRAE Session ID 与过程截图归档至 `docs/trae-process/`；
   - 实机核验线上地址 `https://37p0zzmzr5o3967ueen.traesite.cn` 正常加载；
   - 录制新版演示视频并配音加字幕（`*.mp4` 保持被 `.gitignore` 忽略）；
   - 更新 `docs/forum-submission-post.md` 与 `README.md`（140+ 单测 RFC/教材对标表、5 大创新拆解、全部 Session ID、开源计划），更新 TRAE 社区参赛帖；
   - 2026-12-25 截稿后将 GitHub `Nazmi25689/netlab-ai` 设为 **Public** 并 Pin 置顶。
