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
