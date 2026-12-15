# NetLab AI V5.1 部署与运行指南

## 1. 本地运行

```bash
npm install
npm run build        # 类型检查 + 前端构建 + 服务端 SSR 构建
npm start            # 启动完整前后端服务
# 打开 http://127.0.0.1:5181/#teacher
```

| 入口 | 地址 | 说明 |
| --- | --- | --- |
| 首页 | `/#home` | 六大入口 + 教师体验 / 学生体验 / 90 秒自动演示 |
| 教师工作台 | `/#teacher` | 首次打开自动创建教师工作区（体验链接授权） |
| 教师管理链接 | `/#teacher=<24 位密钥>` | 换浏览器也能管理同一工作区，请勿公开 |
| 学生专属链接 | `/#room=<24 位密钥>` | 每人独立，只能看到自己的作业与成绩 |
| 90 秒演示 | `/#demo` | 独立内存数据，不写入任何仓库 |

纯前端预览（无后端）时，教学功能自动进入**演示模式**：数据只保存在当前标签页，界面明确标注「演示数据」。

```bash
npm run dev          # Vite 开发服务器，教学功能为演示模式
npm run offline      # 生成单文件离线版 dist/NetLab-AI-v5.html
```

## 2. 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `5181` | 监听端口；平台注入时直接使用 |
| `HOST` | `127.0.0.1` | 部署包 `server.js` 默认改为 `0.0.0.0` |
| `NETLAB_DATA_DIR` | `.netlab-data` | JSON 数据目录（权限 0700，不会被静态托管） |
| `NETLAB_MEMORY` | 未设置 | 设为 `1` 时只使用内存存储 |
| `NETLAB_DEMO_TTL` | `86400000` | 体验班级有效期（毫秒），默认 24 小时 |
| `NETLAB_ADMIN_TOKEN` | 未设置 | 设置后才可以创建不过期的「正式班级」 |
| `NETLAB_STORE_MODULE` | 未设置 | 外部数据库适配器模块路径 |

## 3. TRAE「我的站点」全栈部署包

```bash
npm run pack:trae    # = npm run build + node scripts/pack-trae.mjs
```

产物：

- `dist-ssr/trae/`：`package.json`、`server.js`、`app.js`、`dist/index.html`、`dist/assets/*`、`README.txt`
- `NetLab-AI-V5.1-TRAE.zip`：同一份内容的压缩包

部署包特点：

- **不需要 `npm install`**：`app.js` 已包含服务端与评分引擎，只依赖 Node 内置模块（Node ≥ 18）。
- `npm start` → `node server.js`，监听 `0.0.0.0`，端口取平台提供的 `PORT`。
- 前端与后端同源部署，静态资源由服务端直接托管。
- 不包含 `node_modules`、`.netlab-data`、环境配置文件、API Key 或任何真实学生数据。

## 4. 数据持久性（务必区分两种情况）

| 场景 | 结果 | 依据 |
| --- | --- | --- |
| **A. 服务进程重启**（数据目录不变） | 数据保留 | 本地实测：`online-smoke` 重启后仍能读到班级、提交与复核 |
| **B. 站点重新部署**（容器文件系统被替换） | 数据**不会**保留 | 本地等价验证：换一个新的 `NETLAB_DATA_DIR` 后旧密钥返回 403 |

因此：**本地重启测试通过 ≠ TRAE 云端具备永久存储能力。**
如果平台在重新部署时保留同一个持久化目录（例如挂载卷），则数据可保留；这一点需要在真实平台上验证后再下结论。

### 外部数据库接入方案

服务端已经把存储抽象成两个方法：

```js
// 任何实现这两个导出的模块都可以通过 NETLAB_STORE_MODULE 接入
export async function load() { /* 返回 { version, workspaces, classes, assignments } */ }
export async function save(store) { /* 整库写入，可异步 */ }
```

- 写入串行化，HTTP 响应前会等待队列清空。
- 启动时 `load()` 一次，之后所有请求基于内存副本，写入通过 `save()` 落库。
- 接入示例（伪代码）：把 `workspaces / classes / assignments` 三张表分别存到 Postgres，
  `save()` 在一个事务里 upsert，`load()` 读出后组装成同样的结构即可。
- 未接入外部数据库前，**请把联机模式定位为「体验 / 评审用」**，不要存放真实学生成绩。

## 5. 安全与合规

- 授权方式是「体验链接即权限」，**不是正式账号体系**；密钥泄漏等于权限泄漏。
- 正式班级必须配置 `NETLAB_ADMIN_TOKEN` 才能创建，且不过期；演示数据与正式数据按工作区隔离。
- 服务端只托管 `/`、`/index.html` 与 `/assets/*.{css,js}`，数据目录、源码与 `package.json` 均不可访问。
- 请勿把 `.netlab-data/`、密钥、真实学生名单提交到 GitHub（`.gitignore` 已屏蔽）。
- 学生端接口不返回教师密钥、其他学生提交与故障清单；参考答案仅在教师开启时下發。

## 6. 常用命令

```bash
npm test             # 324 项单元测试
npm run test:preview # 首页 / 校园网 / 教学端三组界面冒烟（需先 npm run offline）
npm run test:online  # 服务端冒烟（评分、隔离、重启、换目录、过期）
npm run pack:trae    # 生成部署包
node scripts/v51-screenshots.cjs   # 重新采集 docs/v5.1/screenshots 真实截图
```

## 7. TRAE「我的站点」云端部署实录（2026-12-14）

### 7.1 站点信息

| 项 | 值 |
| --- | --- |
| 站点名称 | NetLab AI V5.1 智慧教学版 |
| 站点 ID | `37pqa9rguzryh88k6nk` |
| 访问地址 | https://37pqa9rguzryh88k6nk.traesite.cn |
| 可见范围 | 所有人可见（public） |
| 部署类型 | FunctionWeb（Node.js 20），与两个 V5.0 StaticWeb 静态站完全独立 |
| 成功部署 ID | `dep_6b200c09729a42de872575ad` |
| 资源规格 | 1 CPU / 2 GiB，QPS 100，日出口 10 GiB |

### 7.2 部署适配器约定（踩坑后定稿）

- 平台**不会自动注入 `PORT`**：首次部署进程回退监听默认 5181，健康检查期望 8000，60 秒超时失败（`PRODUCTION_RELEASE_FAILED`）。
- 修复：执行配置 `runtime.environment` 显式设置 `PORT=8000`，并在 `run.sh` 中 `export PORT="${PORT:-8000}"` 双保险；`runtime.port` 同步设为 8000。
- 运行数据目录通过 `run.sh` 重定向到 `${TMPDIR:-/tmp}/netlab-data`，应用启动时自行 `mkdir -p`，避免向只读应用目录写入。
- 构建输出目录设为 `app/`：构建后 `app/server.js`、`app/app.js`、`app/run.sh` 与 `app/dist/`（前端资源）同级，匹配服务端相对路径 `dist/index.html`。
- 包体仅约 1.78 MiB，零外部依赖，远端构建只做文件拷贝，20 秒级完成。

### 7.3 线上验收结果（全部通过）

- `GET /api/health` → 200 `{"ok":true,"storage":"file","version":"5.1.0"}`
- `GET /` → 200，标题 `NetLab AI V5.1 · 智慧教学版`；`/assets/*` JS/CSS 均 200 且 MIME 正确
- `POST /api/teacher` 成功签发 24 位教师密钥；带 Bearer 的 `POST /api/read` 鉴权通过
- `POST /api/class` 创建含中文名单的班级，再次 read 数据完整持久化（注意：调用方须以 UTF-8 字节发送请求体，避免中文被编码成相同占位符触发「学生编号不能重复」）
- 线上 JS 产物包含全部入口：`#teacher`、`#student`、`#room=<密钥>`、`#demo`
- 站点截图由平台自动刷新成功

### 7.4 仍成立的边界

- 首次失败部署 `dep_6b200b59eba0636a5ba77a3d` 保留在部署历史中，可用于追溯端口问题。
- 数据写入实例临时目录：进程重启内可保留，**重新部署 / 实例替换不保证保留**；正式使用须按第 4 节接入外部数据库。
- 授权仍是体验链接而非正式账号体系；体验班级 24 小时自动清理。
本轮本地修订未部署。#student 为独立试做，#room= 专属链接首次打开即开始本人计时。联机以服务端时钟为准，刷新或重交不重置。离线样例使用本标签页存储。

### 7.5 V5.1.1 独立站点部署（2026-12-15）

| 项 | 值 |
| --- | --- |
| 站点名称 | NetLab AI V5.1.1 教学体验优化版 |
| 站点 ID / 地址 | `37pqj591dkm4itjejqx` / https://37pqj591dkm4itjejqx.traesite.cn |
| 可见范围 | 所有人可见（public） |
| 部署 ID | `dep_6b2016cb77b3a2a1f9e73dac`（首次即成功，32 秒） |

决策依据：原 V5.1 站点数据存于实例 TMPDIR（`run.sh` 中 `NETLAB_DATA_DIR=${TMPDIR:-/tmp}/netlab-data`），服务端无数据导出接口，**无法做可恢复备份**；按「无法安全备份时改用独立测试站点，不直接覆盖」的约定新建独立站点，原 V5.1 站点与两个 V5.0 静态站未受影响。

- 适配器与 7.2 节完全一致：`runtime.environment.PORT=8000` + `run.sh` 保底、输出目录 `app/`、零外部依赖。
- 部署后 19 项线上验收全过（见 `test-report.md` 第 7 节）。
- 新旧站点并存：旧地址提供 V5.1.0，新地址提供 V5.1.1；后续如需回收旧站点须先经用户确认。
- 新版本特色：`#student` 公开样例免教师；`#room=` 专属链接首次打开即开始本人计时，刷新/重交不重置；超时后服务端拒收。

### 7.6 V5.1.2 独立站点部署（2026-12-15）

| 项 | 值 |
| --- | --- |
| 站点名称 | NetLab AI V5.1.2 电脑端体验优化版 |
| 站点 ID / 地址 | `37pqrsspy6dca1rl53q` / https://37pqrsspy6dca1rl53q.traesite.cn |
| 可见范围 | 所有人可见（public） |
| 部署 ID | `dep_6b20222e5201b05a7f20e289`（成功，release online） |

- 适配器与 7.2 节一致：`runtime.environment.PORT=8000` + `run.sh` 保底、输出目录 `app/`、零外部依赖、Node.js 20。
- 部署后线上 30 项真实验收全过（见 `test-report.md` 第 8 节）。
- 站点矩阵（全部在线、互不影响）：
  - V5.1.2（本轮）：https://37pqrsspy6dca1rl53q.traesite.cn
  - V5.1.1：https://37pqj591dkm4itjejqx.traesite.cn
  - V5.1.0：https://37pqa9rguzryh88k6nk.traesite.cn
  - V5.0 静态站 ×2：37p0zzmzr5o3967ueen / 37p0zzic64vscslovwt
- V5.1.2 为电脑端定位：移除扫码二维码与移动端专项布局；小屏仅提示建议电脑浏览器访问。
- 数据边界与第 4 节一致：体验数据 24 小时有效，重部署不保证保留；不接入外部数据库（按定位刻意保留现状）。

### 7.7 V5.2.1 独立站点部署（2026-12-15，正式发布）

| 项 | 值 |
| --- | --- |
| 站点名称 | NetLab AI V5.2.1 智慧网络教学参赛版 |
| 站点 ID / 地址 | `37puy96nbf6zzsdc108` / https://37puy96nbf6zzsdc108.traesite.cn |
| 可见范围 | 所有人可见（public） |
| 部署 ID | `dep_6b20e5bef05b768283c47d1d`（成功，release online，37 秒） |
| 代码基线 | `dfd00c0`（tag `v5.2.1`，main 已快进同步） |

- 适配器与 7.2 节一致：`build.sh` → `output_dir=app`；`run.sh` 中 `export PORT=${PORT:-8000}` 与 `NETLAB_DATA_DIR=${TMPDIR:-/tmp}/netlab-data`；执行配置 `runtime.environment.PORT=8000`、`runtime.port=8000`、Node.js 20、零外部依赖。
- 线上验收：`/api/health` 200 `{"ok":true,"storage":"file","version":"5.2.1"}`；首页标题与三主入口正常；90 秒演示 1~8 步关键内容（含第 6 步 30→100→95、第 7 步学情建议、第 8 步行动入口）与暂停/继续正常；教师端免 Key 预置出题→应用→发布、学生专属链接作答（引擎评分 100）→教师复核 95 全链路通过；全程使用模拟名单，未写入真实人员信息。
- 线上截图：`docs/v5.1/screenshots/v521-online/`（不含管理与专属链接面板）。
- 旧站未动：V5.1.2 / V5.1.1 / V5.1 / V5.0 静态站 ×2 全部保留，未覆盖、未删除、未购买付费资源。
