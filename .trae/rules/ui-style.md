# UI 视觉规范：浅色工程图纸风（严禁偏离）

## 1. 配色系统（严格使用以下 Hex 色值）
- **画布底色**：`#F8FAFC`（极浅冷灰，配合点阵网格）
- **卡片/侧栏表面**：`#FFFFFF`（纯白），边框统一 `1px solid #E2E8F0`，圆角 `8px`（`rounded-lg`），轻阴影 `shadow-xs` 或 `shadow-sm`
- **文字层级**：
  - 主标题/正文：`#0F172A`
  - 次要说明：`#475569`
  - 辅助标签/端口名：`#94A3B8`
- **语义强调色（全站只允许用这几种，保持克制）**：
  - 瑞士工程蓝（主按钮 / 选中设备 / 活跃连线）：`#2563EB`（浅底 `#EFF6FF`，悬浮 `#1D4ED8`）
  - 翡翠绿（数据包放行 / Ping 通 / 链路正常）：`#10B981`（深字 `#047857`，浅底 `#ECFDF5`）
  - 朱红色（丢包 / ACL 拦截 / 路由缺失告警）：`#EF4444`（深字 `#B91C1C`，浅底 `#FEF2F2`）
  - 琥珀黄（仅用于提示/警告状态）：`#F59E0B`（浅底 `#FFFBEB`）

## 2. 拓扑画布（React Flow）设置
- 使用点阵工程背景：`<Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />`
- 设备节点采用白底圆角卡片，顶部细色条或左侧细竖条区分设备类型（PC / Switch / Router / Server），统一使用 `lucide-react` 线框图标（1.5px 描边）。
- 连线默认 `#94A3B8`（1.5px），发包动画经过时切换为 `#10B981` 或 `#EF4444`（2.5px）。

## 3. 字体规范
- 中文与界面正文：`Inter, "PingFang SC", "Microsoft YaHei", sans-serif`
- **所有 IP 地址、子网掩码、MAC、VLAN ID、端口号（如 G0/0/1）、CLI 命令**：必须使用等宽字体 `font-mono`（`"JetBrains Mono", Consolas, ui-monospace, monospace`），并开启 `tabular-nums` 让数字对齐。

## 4. 严格禁止项（防 AI 默认模板味）
- 禁止使用深色背景（`#000` / `bg-slate-900` / 赛博暗黑风）
- 禁止任何紫蓝色渐变按钮、渐变文字或霓虹发光阴影（`shadow-purple-*` / `bg-gradient-*`）
- 禁止过度毛玻璃（`backdrop-blur`）和无意义的悬浮大动效
- 禁止用 Emoji 当设备或按钮图标
