# NetLab AI V5.1 开发记录（TRAE 实际完成）

> 本文件只记录 **本次在 TRAE 项目目录内真实完成的工作**。
> V5.0 已有功能、Codex 参考项目已有实现分别单独标注，不混写。

## 1. 起点与差异分析

- TRAE 项目基线：`40be182`（V5.0.0），开发前工作区有 4 个已暂存未提交的本地修复文件
  （`src/engine/campusAudit.ts`、`campusAudit.test.ts`、`src/ui/CampusLab.tsx`、`src/ui/campus.css`），
  内容为校园网 NAT 边界固定与思科 CHAP 口令大小写兼容。基线测试 282 项通过。
- Codex 参考项目（`D:\Users\huxin\Documents\ChatGPT\trae\netlab-ai`，分支 `codex/v5.1-teacher`）
  同样是 `40be182` 基线，带未提交的 V5.1 实现，287 项测试通过。

### Codex 参考项目已有、且被本次复用的部分

| 内容 | 复用方式 |
| --- | --- |
| `server/index.mjs` 的整体骨架：原生 http、24 位 base64url 密钥、临时文件 + rename 原子写、过期清理、只托管 `/` 与 `/assets/*` | 结构沿用，接口与数据模型重写 |
| `scripts/pack-trae.mjs` 的部署包目录布局（package.json / server.js / app.js / dist） | 布局沿用，改为自带无依赖 ZIP 写入器 |
| 「教师管理链接 + 学生专属链接」「提交带 revision、冲突返回 409」「服务端重算分数」等设计 | 设计沿用，实现重写 |
| 教师端四个页签（工作台 / 创建实验 / 学生体验 / 批改复核）与 90 秒演示的分段思路 | 思路沿用，界面与数据模型重写 |

### Codex 实现中**没有**沿用的部分

- Codex 的学生端只有三个「OSPF 开关」复选框，`grade()` 只接收 `off: string[]`。
  本次改为**学生提交完整拓扑**、服务端用 `simulatePing` 实测打分，并加入「剥离静态路由后重新仿真」的反绕过验证。
- Codex 只支持 OSPF 一种题型；本次实现 8 套模板（OSPF / VLAN / Trunk / 单臂路由 / 静态路由 / 默认路由 / ACL / NAT）。
- Codex 没有班级实体、课程筛选、归档与重置；本次补齐。
- 本次 90 秒演示改为完全独立的组件内内存数据：不写入 sessionStorage，也不调用任何仓库接口，真实作业与学习记录不受影响。

## 2. 版本保护

1. `git checkout -b feature/v5.1-teacher`（从 `40be182` 起步）。
2. 把 4 个本地修复文件提交到该分支：`4b53bf6 chore: preserve local V5.0 campus NAT/CHAP fixes before V5.1 work`。
3. 代码快照与离线版备份：`backups/v5.0-20261214/`（含 `src/`、`scripts/`、配置文件、`NetLab-AI-v5.0-offline.html`、`COMMIT.txt`）。
4. 全程未使用 `git reset --hard` / `git clean`，未推送、未创建 Release。

## 3. 本次新增与修改

### 新增（引擎）

- `src/engine/classroom.ts`：实验模型、10 种初始故障、评分项（实测通信 + 配置事实）、
  `gradeSubmission`、`precheck`、发布/提交/复核/批量验收、统计、CSV、学生视图脱敏。
- `src/engine/labTemplates.ts`：8 套实验模板，尽量复用 `SCENARIO_PRESETS` 拓扑。
- `src/engine/classroomStore.ts`：演示仓库（sessionStorage）与联机仓库（HTTP）统一接口。
- `src/engine/qr.ts`：二维码矩阵与 SVG path（依赖 `qrcode-generator@2.0.4`）。

### 新增（界面）

- `src/ui/LabCanvas.tsx`：复用现有 `DeviceNode` / `PacketEdge` 的教学画布。
- `src/ui/StudentLab.tsx`：学生作答（画布 + 配置面板 + CLI + 发包测试 + 断链 + 排错思路 + 保存进度 + 提交 + 反馈 + 历史）。
- `src/ui/StudentHub.tsx`：我的班级 / 我的作业 / 成绩与反馈。
- `src/ui/TeacherWorkspace.tsx`：工作台统计、班级与课程、批改复核、联机发布。
- `src/ui/ExperimentEditor.tsx`：可视化出题、故障勾选、评分项分值、学生视角预览、实时预检。
- `src/ui/DemoTour.tsx`：90 秒六阶段自动演示（暂停 / 继续 / 下一步 / 退出）。
- `src/ui/ClassroomHub.tsx`、`src/ui/ClassroomShared.tsx`：入口路由与共享组件。

### 新增（服务端与脚本）

- `server/index.mjs`：Node 零依赖服务端，`/api/health|teacher|read|class|publish|submit|review|regrade|close`。
- `scripts/online-smoke.cjs`、`scripts/classroom-smoke.cjs`、`scripts/pack-trae.mjs`、`scripts/v51-screenshots.cjs`。

### 修改

- `package.json`（版本 5.1.0、脚本、`qrcode-generator` 依赖）、`index.html` 标题、
  `src/App.tsx` / `src/ui/CampusLab.tsx` 版本标识、`src/ui/LearningHome.tsx`（三入口与教学路由）、
  `src/ui/home.css`（`.hub-quick`）、`.gitignore`。

## 4. 关键技术决策

1. **评分不比较答案字符串**：`reach` 类评分项一律调用 `simulatePing`；`fact` 类只校验最少必要事实
   （如「三台路由器都启用 OSPF」「干道口放行 VLAN 10/20」）。因此不同下一跳、不同写法都能得分。
2. **反静态路由绕过**：需要动态路由的评分项在「剥离指定设备静态路由」的副本上重新仿真，
   只补静态路由拿不到 OSPF 分与绕行分（单测覆盖）。
3. **提交内容结构校验**：学生提交必须与初始拓扑同构（不能增删设备、不能改连线），断链状态在提交时被恢复，
   断链只作为验收动作。
4. **服务端只认引擎**：接口体里带 `score`、`name` 等伪造字段一律忽略（冒烟测试覆盖）。
5. **存储驱动抽象**：`load()/save()` 两个方法即可接入外部数据库（`NETLAB_STORE_MODULE`），
   写入串行化并在 HTTP 响应前 flush。
6. **演示数据与真实数据隔离**：90 秒演示完全使用组件内内存数据；联机模式每个教师密钥一个独立工作区。

## 5. 遇到的问题与解决

| 问题 | 原因 | 处理 |
| --- | --- | --- |
| 预检报「引用了不存在的设备 undefined」 | `ospf` 评分项用的是 `deviceIds` 数组，预检只读了 `deviceId` | 预检按评分项类型取设备引用 |
| 服务端学生密钥被拒 | `workspaceOf()` 在找不到教师工作区时直接抛 403 | 改为返回 null，再统一判权限 |
| 冒烟测试「伪造分数」用例拿到 100 分 | 用例提交的是健康参考拓扑本身 | 改为提交初始故障拓扑 |
| SSR 构建失败：Top-level await 不支持 | vite SSR 目标环境不含 TLA | 改为 `boot()` 异步启动后再 `listen` |
| 单测断言过强（「每个可选故障都必须失分」） | 某些故障（如未参与评分的接入口）本来就不影响得分 | 改为断言「每个故障都会真实改变拓扑」，并单独验证 OSPF 三台路由器故障必然失分 |
| 部署包无法独立启动 | 首次打包遗漏 `dist/` 资源 | 打包脚本按 `index.html` 引用自动收集资源，并用解压目录实测启动 |

## 6. 未完成 / 明确边界

- 未在 TRAE「我的站点」云端实际部署（按要求本次只做本地开发与验收）。
- 正式账号体系、Excel 导入、邀请码加入班级**未实现**，界面只做文字说明，没有伪按钮。
- 教师出题目前基于 8 套模板（可改故障、通信目标、分值、提示与提交策略），**不支持自由增删拓扑设备**。
- 联机授权是「体验链接即权限」，不是正式身份认证；正式班级需管理员令牌（`NETLAB_ADMIN_TOKEN`）才能创建。

## 2026-12-14 · Codex 本地复验与修复

TRAE 已有 8 种模板，参考目录为早期实现，未覆盖。发现时长仅展示、历史仅在组件中，现按学生首次打开计时，服务端保存截止时间，重交保留此前时间、次数和最终分。旧数据无法恢复已丢失的历史。修复离线成绩列表和过期草稿。增加固定拓扑设备类型和连线唯一性检查。
初次解压后浏览器找不到“开始实验”，查明联网时学生体验仅提示索取链接。改为公开样例，专属链接仍走联机接口。自动演示直接启动，不再初始化教师工作区。未改变已发布版本。

## 2026-12-15 · V5.1.1 教学体验优化版发布（TRAE 执行）

1. 代码审查：逐行检查 Codex 全部差异（服务端/引擎/仓库/4 个 UI 组件/2 个冒烟脚本/测试），对照 9 项审查要点，未发现缺陷。
2. 版本统一 5.1.1：package.json 与 lock、/api/health、6 处界面徽章、index.html 标题、部署包脚本与压缩包名。
3. 全量测试通过：327/327 单测、tsc、build、build:server、offline、test:preview 三组、test:online、部署包解压独立启动（health 5.1.1）。
4. GitHub：提交 56472ba；feature 推送 + main 快进合并；标签 v5.1.1→56472ba；v5.0.0/v5.1.0 保留；未发 Release。
5. 云端：原 V5.1 站点数据在实例 TMPDIR 且无导出接口、无法可恢复备份 → 新建独立站点 37pqj591dkm4itjejqx（https://37pqj591dkm4itjejqx.traesite.cn），未覆盖原站点；云端 19 项验收全过（详见 test-report 第 7 节与 交接档案/2026-12-15-V5.1.1-发布记录.md）。

## 2026-12-15 · V5.1.2 电脑端体验优化版发布（TRAE 执行）

### 定位调整与开发边界

- 产品定位改为「面向电脑端的智慧网络实验教学平台」，聚焦参赛展示、评委体验与电脑端实验教学。
- 取消长期云存储开发计划：不接外部云数据库、不买云服务器、不做正式注册登录/实名认证/长期备份；
  保留 Node.js 后端 + 临时文件存储、24 小时体验工作区与过期清理、`NETLAB_STORE_MODULE` 扩展接口（未重构）。
- 明确提示体验数据有效期与重部署清空限制（README、部署指南第 4 节）。

### 删除（真实删除清单）

| 内容 | 说明 |
| --- | --- |
| `src/engine/qr.ts` + `src/engine/__tests__/qr.test.ts` | 二维码引擎与 3 项单测 |
| `qrcode-generator@2.0.4` | `npm uninstall`，package.json 与 lock 同步 |
| `ClassroomShared.tsx` 的 `QrCode` 组件 | 学生端扫码作答 |
| `TeacherWorkspace.tsx` 扫码区块与 `qrName` state | 教师端「扫码作答」宣传区块 |
| `App.tsx` 的 `isMobile`/`mobilePanel` | 约 20 处移动端分支与移动端侧栏工具栏 |
| `classroom-smoke.cjs` 390×844 / 768×1024 断言 | 移动端专项冒烟 |
| `v51-screenshots.cjs` 12/13 移动端截图项 | 改为 1280×720 与 1920×1080 教师工作台 |

保留：教师管理链接、学生专属链接与一键复制；桌面窗口缩放/分屏/多分辨率适配；小屏仅提示
「为获得完整实验体验，建议使用电脑浏览器访问」（`sm:hidden` 提示条，不封锁访问）。

### 电脑端体验优化

1. 布局固定桌面三栏（左 220px / 右 340px / 画布 flex-1 min-w-0），拓扑画布充分利用可用空间。
2. **修复演示画布窗口变化后设备超出画布**：`LabCanvas` 保存 React Flow 实例，
   `ResizeObserver` 监听容器尺寸变化后 `requestAnimationFrame(() => fitView({ padding: 0.18 }))` 重新适配；
   仅作用于只读展示画布，不影响学生主画布手动缩放/拖动。
3. 版本号 5.1.2 全量替换：package.json/lock、server health、index.html 标题、7 处界面徽章、
   `pack-trae.mjs` 压缩包名（NetLab-AI-V5.1.2-TRAE.zip）。

### 测试与发布

- `npm test` 324/324（327 项减去随二维码删除的 3 项；核心教学测试标准未降低）、tsc、build、
  build:server、offline、test:preview 三组、test:online、pack:trae 全部通过；
  部署包解压独立启动 health 返回 5.1.2。
- GitHub：提交 1c9444a + 47c6c55；feature/v5.1.2 推送、main 快进合并；标签 v5.1.2→47c6c55；
  历史标签全保留、无 force push、未发 Release。
- 云端：新建独立站点 37pqrsspy6dca1rl53q（https://37pqrsspy6dca1rl53q.traesite.cn），
  线上 30 项真实验收全过（test-report 第 8 节）；V5.1.1/V5.1.0/V5.0 站点未动。
- 详见 交接档案/2026-12-15-V5.1.2-发布记录.md。

## V5.2.0 最终参赛功能版 + 5.2.1-rc.1 教学增强（2026-12-15）

### V5.2.0（已推送 main 708c68c / 标签 v5.2.0）

1. 视觉统一：`packet.css` 数据包对比弹窗配色归正到工程风色板（#2563EB/#EFF6FF/#0F172A，圆角 8px）。
2. 学生端补「体验数据默认保留 24 小时，服务重新部署后可能清空」提示（StudentHub 联机态）。
3. 版本号统一 5.2.0（package/lock、server health、index.html、7 处 UI 徽章、pack-trae zip 名）。
4. 包含此前 V5.1.3 提交链（ee00f29 首页三主入口、3d5be6f 学生学习返回路径修复），随同推送。

### 5.2.1-rc.1 教学增强（本地 feature/v5.2-teaching，未推送未部署）

1. **AI 辅助出题**：`engine/aiAssist.ts` + `ui/AiDraftPanel.tsx`。中文教学目标 → 可选真实模型
   （复用 AI 实验室 localStorage 设置，仅发目标文本）/ 免 Key 预置示例 ×3；输出严格约束到
   8 套模板、可枚举故障与按索引调整的评分项（总分必须 100），非法项剔除、越界夹取并提示；
   解析/网络失败不覆盖草稿；应用后仍需 precheck 与教师手动发布；服务端 publish 校验不变。
2. **模板出题增强**：ExperimentEditor 新增难度字段与「③ 设备参数」区（设备名/接口 IP/掩码/网关
   引擎范围内编辑）；precheck 新增 IP 合法性/重复校验，非法地址时评分兜底为问题项而非崩溃。
3. **统计增强**：`engine/assignmentAnalytics.ts` + TeacherWorkspace 三卡（成绩分布五档条形图、
   知识点掌握/薄弱项、针对性教学建议）；口径透明（每人最新一次提交、复核分优先），空数据不伪造。
4. 测试：单测 356/356（新增 aiAssist 23 项、assignmentAnalytics 9 项，覆盖正常/非法 AI 响应、
   模型失败、预检、重交去重与复核统计）；tsc、build、offline、三组冒烟（课堂冒烟含新功能）、
   test:online、pack:trae 独立启动 health 5.2.0 全过；截图 docs/v5.1/screenshots/v521rc1/。
5. 详见 交接档案/2026-12-15-V5.2.0与5.2.1-rc.1教学增强.md。待用户验收后安排 5.2.1 与部署。

## V5.2.1 最终打磨（2026-12-15，本地 feature/v5.2.1，未推送未部署未打标签）

1. **统计修正**：`assignmentAnalytics.ts` 新增失分原因聚合（`failureReasons`，取 !ok 行 detail
   去「失分原因：」前缀按人次排序取前 2）；薄弱项建议改为「通过率 + 失分人次 + 主要失分原因（人次）
   + 课堂演示对应配置步骤」；「全班掌握良好」改为「已提交样本/已提交学生」且提交率 <80% 时补充
   「不能代表全班」；TeacherWorkspace 口径文案补「评分项次数 = 评分项 × 已交人数，与高频错误人次
   口径不同」「部分提交时结论只代表已交样本」。测试 10 → 11 用例（1 人满分其余未交、失分原因
   与引擎 detail 一致）。
2. **AI 闭环文案**：AiDraftPanel 徽章改「预置示例 · 未调用模型 / 模型生成 · 需人工核对」；
   其余闭环（分级提示预览、参考方案、应用到编辑器不发布、失败不覆盖草稿、发布前再预检）核对无伪 AI 表述。
3. **90 秒演示重做**：DemoTour 8 阶段（STAGE_BOUNDS 0/10/25/35/55/65/75/85→90），阶段②复用
   ospf-20min 预置示例经 parseAiDraft/applyAiDraft/precheck 同一条链路并标注未调用模型，
   阶段⑤加教师复核 95 分展示复核分/引擎分区别，阶段⑦渲染 assignmentAnalytics（评分项次数口径 +
   基于已提交样本的建议），阶段⑧总结；暂停/继续/下一步（按边界跳转）/退出保留。
4. **文案与版本**：首页两处副文案（AI 出题、8 步闭环）；版本 5.2.0 → 5.2.1 全量替换
   （package/lock、server health、index.html、UI 徽章 ×7、pack-trae zip 名）。
5. 测试与产物：357/357 单测、tsc、offline、三组冒烟（课堂冒烟改 8 阶段断言）、test:online、
   部署包独立启动 health 5.2.1 全过；截图 docs/v5.1/screenshots/v521/（22 张）；
   交付产物 `NetLab-AI-V5.2.1-TRAE.zip` 与 `dist/NetLab-AI-v5.html` 并存。
6. 详见 交接档案/2026-12-15-V5.2.1最终打磨.md。待用户独立验收后再发布。

### 5.2.1 补充修复：90 秒演示首屏适配（2026-12-15，用户 Edge 验收反馈）

1. DemoTour 重排：每步关键内容直达首屏（S6 分数流「提交前 30 → 修复后 100 → 教师复核 95」+ 扣分原因
   「提交说明未完整描述断链复测过程，扣 5 分」+ 口径；S7 统计/知识点/建议前 2 条/样本口径；S8 行动入口
   三按钮），重复证据（逐跳路径、分项 Evidence、全部 8 步）收进 `<details>` 默认折叠；画布 300→270px；
   侧栏只显示当前步；暂停/继续/下一步保留；拓扑完整缩放。
2. classroom-smoke.cjs 新增 1280×720 与 1366×768 两轮「暂停后逐下一步走 8 步」关键元素 boundingBox
   ≤ 视口高断言（评委不滚动可见）+ 拓扑节点不超画布断言。
3. 复测全过；产物按序重建（pack:trae → offline.mjs）并存；截图重拍 docs/v5.1/screenshots/v521/。
