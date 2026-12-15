# NetLab AI V5.0 · 拓扑诊所

从首页选择 **课程学习 → 同网段与跨网段 → 发包诊断 → 数据包对比**，观察数据包经过交换机和路由器时，MAC、IP、TTL 各有什么变化。也可以进入 **厂商实训**，用华为 VRP 或思科 IOS 命令修复同一个回程路由故障。

## V5.2 教学版使用说明（教师端）

- **AI 辅助出题（可选）**：教师工作台 → 创建实验 → 顶部「AI 辅助出题」。输入中文教学目标（如「大二 OSPF 路由修复、断链绕行、20 分钟」）后点生成：已配置 API Key（在 AI 实验室高级设置）则调用真实模型，仅发送教学目标文本，不携带任何学生信息；未配置时可直接用三个免 Key 预置示例（界面明确标注「未调用模型」，离线可体验）。模型输出被严格约束到 8 套实验模板、可枚举故障与评分规则，解析失败或网络失败不会覆盖草稿；「应用到编辑器」后仍需通过引擎预检，由教师手动发布，服务端二次校验。
- **模板出题增强**：可在引擎允许范围内修改设备名与接口 IP/掩码/网关、初始故障、通信目标、难度、评分项、时长、次数与提示权限，全部联动发布前预检；非法或重复 IP 会被预检拦下。
- **学情统计增强**：工作台含成绩分布、按评分项的知识点掌握与薄弱项、基于真实数据的教学建议；口径透明（每人只计最新一次提交，复核分优先于引擎判定分），无人提交时如实显示暂无数据，不做任何推断。

## V4.0 与 V5.0 对比

| V4.0 本地演示版 · 升级前 | V5.0 · 当前版本 |
| --- | --- |
| [![直接进入拓扑画布](docs/v5/before.png)](docs/v5/before.png) | [![按学习目标选择六个入口](docs/v5/home.png)](docs/v5/home.png) |
| 从画布下拉菜单选择实验 | 四个课程实验配观察任务和思考题，另有自由实验、厂商实训、故障挑战、AI 实验室和学习中心 |
| 在每一跳展开报文详情 | 并排比较相邻两跳的变化，支持暂停、回放和投屏放大 |
| 思科校园网综合实训 | 保留校园网，新增华为与思科静态路由命令练习 |
| 通过 JSON 手动保存拓扑 | 增加本机草稿、撤销与重做 |

[查看 V4.0 → V5.0 代码差异](https://github.com/Nazmi25689/netlab-ai/compare/v4.0.0...v5.0.0) · [查看升级前源码](https://github.com/Nazmi25689/netlab-ai/tree/cb9e6604cbdd196d2929e5cf6d2780a1af7b840f) · [报文对比实机截图](docs/v5/packet.png)

**构建与部署**　运行 `npm ci`、`npm test` 和 `npm run offline`。静态站点发布整个 `dist/`，入口为 `index.html`。单文件离线版为 `dist/NetLab-AI-v5.html`。安装 Edge 后可用 `npm run test:preview` 检查首页和校园网流程。厂商练习与数据包回放使用教学模拟，未直接连接外部模拟器。

## 历史版本 · V4.0 校园网实训

**当 PC0 能到网关，却访问不了校园网外的服务器，下一步该查哪条命令？** NetLab AI 把浏览器里的逐跳发包、Cisco IOS 配置核对和复测放在同一个实训流程中。核心流程离线可用，AI 识图与答辩按需开启。

[下载 v4.0 离线演示](https://github.com/Nazmi25689/netlab-ai/releases/download/v4.0.0/NetLab-AI-v4.html) · [查看版本差异](https://github.com/Nazmi25689/netlab-ai/compare/pre-v4...v4.0.0) · [测试用例](src/engine/campusAudit.test.ts)

## 同一个 R3 出口故障，两个版本怎样定位？

| [升级前 · 第十场景](https://github.com/Nazmi25689/netlab-ai/tree/pre-v4) | [v4.0 · 思科实训](https://github.com/Nazmi25689/netlab-ai/tree/v4.0.0) |
| --- | --- |
| [![旧版逐跳发包在 R3 定位到缺少 NAT](docs/v4/before.png)](docs/v4/before.png) | [![新版从模拟 IOS 输出定位外口缺少 NAT 标记，生成补丁与复测步骤](docs/v4/after.png)](docs/v4/after.png) |
| 从画布发包，沿 PC0 → R3 检查丢包位置，修复模拟设备。 | 接口即使显示 up/up，仍可能缺少 `ip nat outside`。按接口检查配置，给出补丁和复测命令。 |
| 预设主机地址、单区域 OSPF，外网按已连通链路处理。 | 支持可改地址前缀和接口映射，检查 DHCP、Area 100/0、PPP 与 CHAP，导出 9 台设备的参考命令。 |

两张图均为应用截图。旧版使用 G0/1，新版按 2811 模板使用 FastEthernet0/0。右图输入是内置模拟记录。

### 一分钟复现

1. 下载 HTML，用桌面浏览器打开，点顶栏 **⑩ 思科实训 → 思科排错 → 载入 R3 故障示例**。
2. 在左侧 `interface FastEthernet0/0` 段的 `exit` 前补一行 `ip nat outside`，观察右侧提示消失。实际排障时应在设备上应用核对过的补丁，再粘贴新输出复查。
3. 切到独立的 **配置练习**，对 R3 做相同修改或点 **载入本机参考配置**。打开 **全网验收**，展开 PC0 的去程与回程，检查两次地址转换。
4. 在 **连线与导出** 核对接口、下载参考方案。按连线表在 Packet Tracer 中搭建，依次验证六台电脑、R3 转换表和 R4/R5 串口。

![修复参考练习后的 6 台电脑模拟结果和独立的 Packet Tracer 实测清单](docs/v4/verified.png)

### 工程实现与验证边界

- [地址与端口规划](src/scenarios/campusPlan.ts) 用同一份链路表生成接线清单、子接口、地址池和 PAT 命令，拒绝同设备端口冲突。
- [本地配置分析](src/engine/campusAudit.ts) 按配置段匹配 IOS 参考项，另读接口状态和部分 show 输出。设备名不符时隐藏补丁。诊断前请自行脱敏，页面只过滤常见口令字段。
- [发包引擎](src/engine/simulator.ts) 复用原有去程与回程模拟。练习按固定拓扑检查协议条件、分配示例租约并推导路由，检查通过后再发包。测试覆盖 6 台主机在 R3 的 SNAT 与反向转换。
- **范围**　单上联教学模板，未实现完整 IOS 语义、动态协议协商、冗余链路 STP 或 .pkt 读写。等效命令可能被提示为差异，额外配置可能未被识别。诊断输入与练习隔离，导出的是参考方案。图中 6/6 仅指浏览器模拟，本版本尚未在 Packet Tracer 完成端到端实测。
- **复现**　运行 `npm ci`、`npm test`、`npm run offline`。v4.0 通过 13 个测试文件中的 246 项测试，生成 `dist/NetLab-AI-v4.html`。本地开发用 `npm run dev`，在首页地址后加 `#campus` 直达实训。


[![Tests](https://img.shields.io/badge/Vitest-279%2F279%20Passed-10B981?style=flat-square)](#本地运行与测试)
[![Stack](https://img.shields.io/badge/React%2019%20%2B%20TypeScript-Vite%20%2B%20React%20Flow-6366F1?style=flat-square)](#技术栈与架构)

**V5.1.2 在线演示（面向电脑端）**：[https://37pqj591dkm4itjejqx.traesite.cn](https://37pqj591dkm4itjejqx.traesite.cn)（教师端 / 学生端 / 90 秒自动演示，无需登录与本地环境；V5.1.2 起仅适配电脑浏览器，建议 1280×720 及以上分辨率，小屏下会提示改用电脑访问）

**V5.2.0（最终参赛功能版）**：代码已发布至 GitHub [main 分支 / v5.2.0 标签](https://github.com/Nazmi25689/netlab-ai/tree/v5.2.0)（首页三主入口 + 90 秒演示、返回路径修复、工程风统一、学生端 24 小时数据提示）。

**V5.2.1（当前正式版，已发布）**：在线演示 https://37puy96nbf6zzsdc108.traesite.cn （所有人可见，教师工作台 / 学生学习 / 90 秒演示，无需登录）。含 5.2.1-rc.1 教学增强（教师 AI 辅助出题：真实模型可选 + 免 Key 预置示例；模板内设备参数/故障/评分编辑联动预检；学情统计增强）与 5.2.1 修正（统计口径区分人次/评分项次数、只对已提交样本下结论、失分原因聚合建议、AI 文案无伪 AI 表述、90 秒演示 8 阶段并完成 1280×720/1366×768 首屏适配）。代码见 [main / v5.2.1 标签](https://github.com/Nazmi25689/netlab-ai/tree/v5.2.1)。详见 [发布记录](交接档案/2026-12-15-V5.2.1-发布记录.md)。

**早期在线演示（v4 请用上方离线版）**：[https://37p0zzmzr5o3967ueen.traesite.cn](https://37p0zzmzr5o3967ueen.traesite.cn)（纯前端静态部署，历史版本保留）

---

## 模拟答辩（本地源码版）

在「自由选点 Ping」中选好源设备，填入画布上另一台设备的 IPv4 地址，再点击顶栏「模拟答辩」。网络通断均可练习。每轮 3 个主题，每题追问一次。开启盲排考场时请先退出考场。

- **本地练习**无需密钥。根据当前设备和配置出题，部分追问在拓扑副本上重新发包验证。主观回答对照参考要点自评，追问选择题单独计分，可以把答错的追问加入本机错题本。
- **AI 出题**需要自己填写支持浏览器跨域请求的 HTTPS Chat Completions 完整地址、模型名和密钥。模型根据配置出题，结合回答生成追问和点评，报告展示主问和追问的平均分，评分仅供参考。
- **隐私与费用**。本地练习不调用模型。启用 AI 后，浏览器直接向指定接口发送密钥、相关配置和回答，每轮通常请求 7 次，费用由该账号承担。请只使用可信服务和限额密钥。答辩不读取识图模块的已存密钥，也不把答辩密钥写入浏览器存储或分享链接。V5.0 不再保存新输入的识图密钥，旧版留下的密钥可在识图高级设置里清除。

## 为什么做这个项目（解决的真实痛点）

网络工程专业学生在学习《计算机网络》《路由与交换技术》时，长期面临五个真实痛点：

1. **传统桌面仿真软件门槛高**：华为 eNSP 在 Windows 11 下频繁报错（Error 40、VirtualBox 兼容问题），Packet Tracer 安装包臃肿且全黑框敲命令，新手排查"为什么 Ping 不通"成本极高。
2. **通用大模型直接建网存在"协议幻觉"**：直接让 LLM 生成拓扑与配置，极易遗漏回程路由、写反 ACL 规则顺序、漏配 Trunk 放行 VLAN 或把单臂路由 IP 配在物理口，表面看似合理实则根本不通。
3. **包到底死在哪一跳说不清**：传统工具只给一句 `Request timed out`，没有逐跳的 MAC / VLAN / TTL / NAT 结构化证据。
4. **排障全靠玄学经验，没有盲排训练**：保姆级提示看多了，真到机房现场还是不会查；学生做错一道题就翻篇，反复栽在同一个坑里。
5. **实验报告交付繁琐**：传统工具截图黑底且缺乏证据链，整理实验报告需要反复手写 IP 汇总表与配置说明。

**NetLab AI 的核心解法**：在浏览器内构建纯 TypeScript **确定性网络协议仿真引擎**，让"AI 生成 / 识图建网"必须先经过引擎真实跑通去程 + 回程发包验真与自动纠错，再渲染到浅色工程图纸画布；并在此之上构建盲排考场、AI 幻觉猎手、错题画像三套教学闭环模块。

---

## 界面与核心功能展示

| 默认故障诊断（R1 爆红精准定位 ACL 写反） | 一键修复全绿通关（去程+回程逐跳验证） |
| :---: | :---: |
| ![默认故障诊断R1爆红](docs/showcase/01-%E9%BB%98%E8%AE%A4%E6%95%85%E9%9A%9C%E8%AF%8A%E6%96%ADR1%E7%88%86%E7%BA%A2.png) | ![一键修复全绿通关](docs/showcase/02-%E4%B8%80%E9%94%AE%E4%BF%AE%E5%A4%8D%E5%85%A8%E7%BB%BF%E9%80%9A%E5%85%B3.png) |

| 多模态识图建网 × 防幻觉 3 步验真 | 一键导出华为/思科 CLI 与 A4 实验报告 |
| :---: | :---: |
| ![AI识图建网防幻觉验真](docs/showcase/03-AI%E8%AF%86%E5%9B%BE%E5%BB%BA%E7%BD%91%E9%98%B2%E5%B9%BB%E8%A7%89%E9%AA%8C%E7%9C%9F.png) | ![导出A4实验报告](docs/showcase/04-%E5%AF%BC%E5%87%BAA4%E5%AE%9E%E9%AA%8C%E6%8A%A5%E5%91%8A.png) |

---

## v1.0 → v3.0 演进对比

| 维度 | v1.0（Stage 1–4） | v3.0（Stage 5–9，历史记录） |
| :--- | :--- | :--- |
| **单元测试** | 53 条 | **156 条**（×2.9，9 个测试文件） |
| **仿真深度** | 静态拓扑 + 去/回程 Ping 引擎 | + 链路断线/恢复、OSPF 实时重收敛、**实时 RIB 路由表透视**、出口 Easy IP/PAT NAT、Wireshark 级逐跳报文头 |
| **排障方式** | 动画 + 大白话结论 + 一键修复 | + **盲排考场**（确定性故障注入 seed 可复现、隐藏保姆提示、考试计时、阶梯提示扣分、提交验通判分） |
| **配置能力** | 表单配置 + CLI 导出 | + **8 条工程级 Code Review 静态审查**（致命/警告/建议 + 健康度评分）+ **华为 VRP / 思科 IOS 双厂商交互 CLI 默写终端**（缩写、`?` 帮助、`Tab` 补全、敲错真机报错、写命令实时联动画布） |
| **AI 定位** | 识图建网 + 防幻觉验真（被动纠错） | + **AI 幻觉猎手**（5 道挑战题，训练学生给 AI 找茬，答错入错题本） |
| **学习闭环** | 无 | + **错题本 + 5 维能力雷达画像**（路由 / VLAN / ACL / OSPF / NAT 与网关，localStorage 持久化，错题回放一键重做） |
| **场景** | 8 大教学/闯关 | 9 大经典场景（新增「缺出口 NAT」救火关） |
| **分享** | 无 | `#topo=` 零后端 URL 分享 + hashchange 同标签页还原 |
| **自动导览** | 4 步（30 秒） | **6 步高光串演（约 62 秒）**，用户任何手动操作立即接管交还控制权 |

---

## 五大核心创新模块

### 1. 确定性去程 + 回程协议引擎（`src/engine/simulator.ts` & `fixApplier.ts`）
不同于"让大模型猜结果"的玩具 Demo，本项目用纯 TypeScript 实现了确定性的协议状态机：
- 完整仿真 **去程 + 回程 `ICMP` 逐跳转发**，带 TTL 防环保护；
- 覆盖 **IPv4/CIDR 子网判定、Access/Trunk VLAN 标签校验、dot1q 单臂路由子接口、静态路由最长前缀匹配（LPM）、单区域 Dijkstra OSPF 最短路径收敛与断线实时重收敛、路由器出入向 ACL 逐条匹配与末尾隐式拒绝、出口 Easy IP/PAT NAT**；
- 每次丢包同步输出**大白话解释** + **底层 Wireshark 级报文头证据（MAC/VLAN/TTL/NAT）** + **实时 RIB 路由表透视** + **10 类结构化修复补丁**，点击「一键修复并重测」即可真实修通并亮出「已通关」徽章。

### 2. 核心壁垒：多模态「识图建网 × 防幻觉验真」（`src/engine/aiVision.ts`）
支持上传 / 拖拽 / `Ctrl+V` 粘贴拓扑草图与补充文字需求，通过三步流水线彻底拦住 AI 幻觉：
1. **AI / 识图初版提取**：内置 3 个自然语言模板与 2 个免 Key 保底手绘识图样例（同时支持在高级区填入自备 OpenAI 兼容视觉 API Key，新输入的密钥仅用于当前弹窗会话）；
2. **确定性引擎静默验真**：返回 JSON 先经 `parseModelTopology` 结构清洗，再强制跑 `simulatePing()`，当场标红揪出真实丢包位置与证据；
3. **多轮自动纠错闭环**：调用 `repairUntilGreen()` 连续打补丁复测直到双向全绿，再让用户对比加载"幻觉版"或"修复版"上画布。

### 3. 配置 Code Review × 真机感 CLI 默写终端（`configReviewer.ts` & `cliInterpreter.ts`）
- **8 条工程级静态协议审查**（`configReviewer.ts`）：像 GitHub PR Review 一样按致命/警告/建议分级审配置，输出 100 分制健康度；拓扑变化自动重算，右侧 Tab 显示问题数量角标，点击问题卡片自动选中对应设备并滚动高亮；
- **双厂商交互 CLI 终端**（`cliInterpreter.ts`）：完整支持华为 VRP 与思科 IOS 双语法分层状态机，命令缩写、`?` 上下文帮助、`Tab` 自动补全、真实报错提示；只读查表命令与写配置命令全部与 `cliExporter.ts` 100% 对齐，写命令实时刷新画布、RIB、Code Review 与发包诊断。

### 4. 盲排考场 × AI 幻觉猎手（`faultInjector.ts` & `hallucinationHunter.ts`）
- **盲排故障注入考场**：`injectRandomFaults()` 基于健康拓扑确定性注入 1~2 处隐蔽组合故障（删默认网关 / 颠倒 ACL 顺序 / 漏放 Trunk VLAN / 删回程静态路由 / 模拟物理断线 / 关掉出口 NAT），同 seed 完全可复现；开启后隐藏保姆级丢包气泡与一键修复，显示考试计时器、阶梯提示（每次查看扣 10 分）、排障工具箱（一键打开 CLI 终端执行 `ping`/`tracert`/`display ip routing-table`）与「提交验通」判分按钮；
- **AI 幻觉猎手**：内置 5 道精选「AI 生成的带坑配置」挑战题，学生用发包、RIB、配置审查或 CLI 查表定位后，选择「哪台设备藏了幻觉」与「哪种协议幻觉」提交作答；答对 +10 分展示完整因果链，答错 -5 分自动记入错题本。

### 5. 错题本 × 5 维能力雷达画像（`learningProfile.ts` & `LearningProfileModal.tsx`）
- `localStorage` 持久化记录：发包诊断丢包类型、盲排求助/失败、幻觉猎手误报、排障过程中点击无关设备次数；
- 计算 5 维能力分（0~100）：**路由、VLAN、ACL、OSPF、NAT 与网关**，并生成大白话薄弱点诊断文案（例如"你 60% 的失误集中在 ACL 顺序与回程路由"）；
- 纯 SVG 雷达图 + 错题回放列表（点击「重做此题」自动切回对应场景或考题）+ 「加载演示画像 / 切回我的记录」一键切换，方便评委 1 秒看到完整画像效果。

---

## 技术栈与架构

- **前端框架**：React 19 + TypeScript + Vite
- **拓扑画布**：`@xyflow/react`（自定义设备节点 `DeviceNode` 与 SVG `animateMotion` 发光包点连线 `PacketEdge`）
- **样式与图标**：Tailwind CSS（浅色工程图纸风） + `lucide-react`
- **自动化测试**：Vitest（`279/279` 单元测试覆盖仿真引擎、修复执行器、10 个场景、识图清洗闭环、断线重收敛、NAT、Code Review、CLI 解释器、故障注入、幻觉猎手、学习画像与报告生成）

```text
src/
├── engine/                 # 纯 TypeScript 协议引擎与教学闭环模块（核心壁垒）
│   ├── types.ts            # 设备、接口、链路、ACL/路由、PacketSnapshot、RouteTableRow 数据模型
│   ├── ip.ts               # IPv4 / CIDR / 子网掩码与通配符计算
│   ├── simulator.ts        # 去程+回程逐跳协议仿真引擎（OSPF 重收敛 / RIB / NAT / 逐跳报文）
│   ├── fixApplier.ts       # 10 类结构化修复补丁执行器
│   ├── cliExporter.ts      # 华为 VRP / 思科 IOS 配置导出器（含 NAT overload、ACL 号段映射）
│   ├── configReviewer.ts   # 8 条工程级静态协议审查规则
│   ├── cliInterpreter.ts   # 华为 VRP / 思科 IOS 双厂商分层 CLI 解释器
│   ├── faultInjector.ts    # 盲排考场确定性故障注入（mulberry32，seed 可复现）
│   ├── hallucinationHunter.ts # AI 幻觉猎手 5 道挑战题与判分
│   ├── learningProfile.ts  # 错题本与 5 维能力雷达（localStorage 持久化）
│   ├── aiVision.ts         # 识图 JSON 清洗、多模态 Prompt 与 repairUntilGreen 闭环纠错
│   ├── reportBuilder.ts    # 白底 A4 实验报告 HTML 生成器
│   ├── shareCodec.ts       # #topo= 零后端 URL 分享与 JSON 导入导出
│   └── __tests__/          # 含场景回归测试，另见 engine/campusAudit.test.ts
├── scenarios/              # 9 大教学/闯关预设场景与 AI 幻觉模板
└── ui/                     # React Flow 画布、动画连线、诊断/配置/审查面板、CLI 终端与弹窗
```

---

## 本地运行与测试

```bash
# 安装依赖
npm install

# 启动本地开发服务器
npm run dev

# 运行全部 156 个单元测试
npm test

# TypeScript 类型检查与生产构建
npm run build
```

---

## 开发复盘与踩坑记录

完整的分阶段开发台账（Stage 1–9）、12 张真机踩坑现场截图与根因复盘见：[DEV_LOG.md](DEV_LOG.md)。
参赛帖与演示脚本见：[docs/forum-submission-post.md](docs/forum-submission-post.md)、[docs/demo-video-script.md](docs/demo-video-script.md)。
