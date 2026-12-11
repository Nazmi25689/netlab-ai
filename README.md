# NetLab AI（拓扑诊所）

> **零安装、纯前端、带确定性协议引擎防幻觉校验的浏览器网络工程仿真与 AI 排障实验室**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-traesite.cn-2563EB?style=flat-square)](https://37p0zzmzr5o3967ueen.traesite.cn)
[![Tests](https://img.shields.io/badge/Vitest-53%2F53%20Passed-10B981?style=flat-square)](#本地运行与测试)
[![Stack](https://img.shields.io/badge/React%20%2B%20TypeScript-Vite%20%2B%20React%20Flow-6366F1?style=flat-square)](#技术栈与架构)

**在线体验**：[https://37p0zzmzr5o3967ueen.traesite.cn](https://37p0zzmzr5o3967ueen.traesite.cn)（纯前端静态部署，无需登录与本地环境，支持桌面端与手机端）

---

## 为什么做这个项目（解决的真实痛点）

网络工程专业学生在学习《计算机网络》《路由与交换技术》时，长期面临三个痛点：
1. **传统桌面仿真软件门槛高**：华为 eNSP 在 Windows 11 下频繁报错（如 Error 40、VirtualBox 兼容问题），Packet Tracer 安装包臃肿且全靠纯黑框敲命令，新手排查“为什么 Ping 不通”成本极高。
2. **通用大模型直接建网存在“协议幻觉”**：直接让 LLM 生成拓扑与配置，极易遗漏回程路由、写反 ACL 规则顺序或漏配 Trunk 放行 VLAN，表面看似合理实则根本不通。
3. **实验报告交付繁琐**：传统工具截图为黑底且缺乏逐跳证据链，整理实验报告需要反复手写 IP 汇总表与配置说明。

**NetLab AI 的核心解法**：在浏览器内构建纯 TypeScript **确定性网络协议仿真引擎**，让“AI 生成 / 识图建网”必须先经过引擎真实跑通去程 + 回程发包验真与自动纠错，再渲染到浅色工程图纸画布，并一键导出真机 CLI 与 A4 白底实验报告。

---

## 界面与核心功能展示

| 默认故障诊断（R1 爆红精准定位 ACL 写反） | 一键修复全绿通关（去程+回程逐跳验证） |
| :---: | :---: |
| ![默认故障诊断R1爆红](docs/showcase/01-%E9%BB%98%E8%AE%A4%E6%95%85%E9%9A%9C%E8%AF%8A%E6%96%ADR1%E7%88%86%E7%BA%A2.png) | ![一键修复全绿通关](docs/showcase/02-%E4%B8%80%E9%94%AE%E4%BF%AE%E5%A4%8D%E5%85%A8%E7%BB%BF%E9%80%9A%E5%85%B3.png) |

| 多模态识图建网 × 防幻觉 3 步验真 | 一键导出华为/思科 CLI 与 A4 实验报告 |
| :---: | :---: |
| ![AI识图建网防幻觉验真](docs/showcase/03-AI%E8%AF%86%E5%9B%BE%E5%BB%BA%E7%BD%91%E9%98%B2%E5%B9%BB%E8%A7%89%E9%AA%8C%E7%9C%9F.png) | ![导出A4实验报告](docs/showcase/04-%E5%AF%BC%E5%87%BAA4%E5%AE%9E%E9%AA%8C%E6%8A%A5%E5%91%8A.png) |

---

## 核心技术亮点

1. **纯前端确定性协议仿真引擎（`src/engine/simulator.ts`）**
   - 完整模拟 **去程 + 回程** `ICMP` 逐跳转发，内置 TTL 防环机制；
   - 支持同/跨网段判定、二层 Access/Trunk VLAN 放行校验、dot1q 单臂路由子接口、静态路由最长前缀匹配（LPM）、单区域 Dijkstra **OSPF 最短路径收敛**、路由器出入向 **ACL 逐条匹配与隐式拒绝**；
   - 每次丢包均同时输出**大白话诊断结论**、**底层协议证据**与**结构化修复补丁**（`fixSuggestion`）。
2. **闭环自动修复执行器（`src/engine/fixApplier.ts`）**
   - 支持 9 类确定性配置补丁（补 Trunk VLAN、调整 ACL 顺序并重排规则编号、补全单臂路由子接口、补静态/默认路由、穿透交换机自动推断并补全网关、开启 OSPF 等），修复后重跑仿真可真实变通。
3. **多模态「识图建网 × 防幻觉验真」（`src/engine/aiVision.ts` + `src/ui/AiLabModal.tsx`）**
   - 支持上传 / 拖拽 / `Ctrl+V` 粘贴拓扑草图，内置免 Key 保底样例，并支持接入 OpenAI 兼容多模态视觉接口（API Key 仅保存在浏览器 `localStorage`）；
   - 模型返回的 JSON 经 `parseModelTopology` 严格清洗后，强制走 `simulatePing` 验真 + `repairUntilGreen` 多轮自动纠错，彻底拦截 AI 协议幻觉。
4. **工程交付物直通真机与实验报告（`cliExporter.ts` + `reportBuilder.ts`）**
   - 一键导出 **华为 eNSP** 与 **思科 Cisco IOS** 标准配置命令；
   - 一键生成白底 **A4 排障实验报告 HTML**（含拓扑 SVG 简图、端口/IP/VLAN 汇总表、逐跳证据与配置摘要），支持直接打印存 PDF。
5. **8 大经典网工教学与闯关场景 + 30 秒自动导览**
   - 覆盖同/跨网段、Trunk 隔离、单臂路由、OSPF 三角收敛、ACL 写反、有去无回、缺网关+缺子接口复合故障等场景，支持画布自由选点 Ping 与实时可视化改配；
   - 兼容桌面端（`1280×720`）与移动端（`390×844`）。

---

## 技术栈与架构

- **前端框架**：React 18 + TypeScript + Vite
- **拓扑画布**：`@xyflow/react`（自定义设备节点 `DeviceNode` 与 SVG `animateMotion` 发光包点连线 `PacketEdge`）
- **样式与图标**：Tailwind CSS（浅色工程图纸风） + `lucide-react`
- **自动化测试**：Vitest（`53/53` 单元测试覆盖仿真引擎、修复执行器、8 大场景、识图清洗闭环与报告生成）

```text
src/
├── engine/                 # 纯 TypeScript 协议引擎与交付物生成器（核心壁垒）
│   ├── types.ts            # 设备、接口、链路、ACL/路由、TraceStep 数据模型
│   ├── ip.ts               # IPv4 / CIDR / 子网掩码与通配符计算
│   ├── simulator.ts        # 去程+回程逐跳协议仿真引擎
│   ├── fixApplier.ts       # 9 类结构化修复补丁执行器
│   ├── cliExporter.ts      # 华为 eNSP / 思科 CLI 导出器
│   ├── aiVision.ts         # 识图 JSON 清洗、多模态 Prompt 与闭环纠错
│   ├── reportBuilder.ts    # 白底 A4 实验报告 HTML 生成器
│   └── __tests__/          # 53 个 Vitest 单元测试
├── scenarios/              # 8 大教学/闯关预设场景与 AI 幻觉模板
└── ui/                     # React Flow 画布、动画连线、诊断/配置面板与弹窗
```

---

## 本地运行与测试

```bash
# 安装依赖
npm install

# 启动本地开发服务器
npm run dev

# 运行全部 53 个单元测试
npm test

# TypeScript 类型检查与生产构建
npm run build
```

---

## 开发复盘与踩坑记录

完整的分阶段开发台账、实机 QA 问题与根因复盘见：[DEV_LOG.md](DEV_LOG.md)。
