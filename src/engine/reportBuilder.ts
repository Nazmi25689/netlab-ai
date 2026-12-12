/**
 * 实验报告生成器：把当前拓扑 + 最近一次 PingResult 渲染成 A4 白底 HTML，
 * 支持浏览器直接打印为 PDF。纯函数，便于单测。
 */

import type { Device, DeviceInterface, PingResult, Topology, TraceStep } from './types';
import { exportHuaweiCli, exportCiscoCli } from './cliExporter';

const TYPE_LABEL: Record<Device['type'], string> = {
  router: '路由器',
  switch: '交换机',
  pc: 'PC',
  server: '服务器',
};

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function portSummary(iface: DeviceInterface): string {
  const parts: string[] = [esc(iface.name)];
  if (iface.ip && iface.mask) parts.push(`${iface.ip}/${prefixOf(iface.mask)}`);
  if (iface.mode) parts.push(iface.mode);
  if (iface.pvid !== undefined) parts.push(`vlan${iface.pvid}`);
  if (iface.allowedVlans && iface.allowedVlans.length > 0) parts.push(`trunk[${iface.allowedVlans.join(',')}]`);
  if (iface.vlanId !== undefined) parts.push(`subif${iface.vlanId}`);
  if (iface.gateway) parts.push(`gw=${iface.gateway}`);
  return parts.join(' · ');
}

function prefixOf(mask?: string): string {
  if (!mask) return '';
  if (mask.includes('/')) return mask;
  const octets = mask.split('.').map((v) => Number(v));
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return mask;
  const bits = octets.reduce((acc, o) => acc + o.toString(2).replace(/0/g, '').length, 0);
  return String(bits);
}

/** 设备端口/IP/VLAN 汇总表 */
export function buildDeviceTable(topology: Topology): string {
  const rows = topology.devices
    .map((d) => {
      const ports = d.interfaces.map((i) => `<li>${portSummary(i)}</li>`).join('');
      return `<tr>
        <td><strong>${esc(d.name)}</strong><br/><span class="muted">${esc(d.id)} · ${TYPE_LABEL[d.type]}${d.ospfEnabled ? ' · OSPF' : ''}</span></td>
        <td><ul class="portlist">${ports || '<li>（无接口）</li>'}</ul></td>
      </tr>`;
    })
    .join('');
  return `<table class="grid"><thead><tr><th>设备</th><th>端口 / IP / VLAN</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** 拓扑 SVG 简图：把设备按 position 渲染成方块，按 link 拉直线 */
export function buildTopologySvg(topology: Topology): string {
  const PAD = 30;
  const W = 720;
  const H = 300;
  const colorMap: Record<Device['type'], string> = {
    router: '#2563EB',
    switch: '#10B981',
    pc: '#94A3B8',
    server: '#F59E0B',
  };
  // 归一化坐标
  const xs = topology.devices.map((d) => d.position.x);
  const ys = topology.devices.map((d) => d.position.y);
  const minX = Math.min(...xs, 0);
  const maxX = Math.max(...xs, 1);
  const minY = Math.min(...ys, 0);
  const maxY = Math.max(...ys, 1);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const sx = (x: number) => PAD + ((x - minX) / spanX) * (W - PAD * 2);
  const sy = (y: number) => PAD + ((y - minY) / spanY) * (H - PAD * 2);

  const posMap = new Map(topology.devices.map((d) => [d.id, { x: sx(d.position.x), y: sy(d.position.y) }]));

  const links = topology.links
    .map((l) => {
      const a = posMap.get(l.source.deviceId);
      const b = posMap.get(l.target.deviceId);
      if (!a || !b) return '';
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#94A3B8" stroke-width="1.5"/>`;
    })
    .join('');

  const nodes = topology.devices
    .map((d) => {
      const p = posMap.get(d.id)!;
      const fill = colorMap[d.type];
      return `<g>
        <rect x="${p.x - 42}" y="${p.y - 16}" width="84" height="32" rx="6" fill="#FFFFFF" stroke="${fill}" stroke-width="2"/>
        <text x="${p.x}" y="${p.y + 4}" text-anchor="middle" font-size="11" font-family="Inter, sans-serif" fill="#0F172A">${esc(d.name)}</text>
      </g>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" style="width:100%;max-width:720px;height:auto;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">${links}${nodes}</svg>`;
}

function stepRow(step: TraceStep): string {
  const badge =
    step.status === 'drop'
      ? '<span style="color:#B91C1C;font-weight:600;">丢包</span>'
      : step.status === 'delivered'
        ? '<span style="color:#047857;font-weight:600;">到达</span>'
        : '<span style="color:#2563EB;font-weight:600;">转发</span>';
  const dir = step.direction === 'forward' ? '去程' : '回程';
  return `<tr>
    <td>${step.hopIndex}</td>
    <td>${dir}</td>
    <td>${esc(step.deviceName)}</td>
    <td>${esc(step.layer)}</td>
    <td>${badge}</td>
    <td>${esc(step.humanSummary)}</td>
  </tr>`;
}

/** 报告里的「本次诊断」元信息：把「Ping 是否成功」与「是否命中关卡验收」分开 */
export interface ReportDiagnostic {
  srcDeviceId: string;
  dstIp: string;
  /** 本次诊断是否满足当前关卡验收（命中关卡指定源设备与目标 IP，且诊断期间场景未切换） */
  cleared: boolean;
}

function buildDiagnosticTable(result: PingResult | null, diagnostic: ReportDiagnostic | null, topology: Topology): string {
  if (!result) {
    return '<p class="muted">尚未发起 Ping 诊断。可在 App 中点击「▶ 发包诊断」后再生成报告。</p>';
  }
  const rows = result.steps.map(stepRow).join('');
  const srcName = topology.devices.find((d) => d.id === diagnostic?.srcDeviceId)?.name ?? diagnostic?.srcDeviceId ?? '—';
  const target = diagnostic?.dstIp ?? '—';

  let conclusion: string;
  if (result.invalidInput) {
    conclusion = `<div class="conclusion bad">❌ ${esc(result.summary)}</div>`;
  } else if (result.success && diagnostic?.cleared) {
    conclusion = '<div class="conclusion ok">✅ 全链路双向贯通，已通关。</div>';
  } else if (result.success) {
    conclusion = `<div class="conclusion neutral">✅ 本次诊断双向贯通（${esc(srcName)} → ${esc(target)}），但未命中当前关卡指定的验收目标，故不计入通关。</div>`;
  } else {
    conclusion = `<div class="conclusion bad">❌ ${esc(result.summary)}</div>`;
  }

  const meta = diagnostic
    ? `<p class="muted">本次诊断源 / 目标：<span class="mono">${esc(srcName)} → ${esc(target)}</span></p>`
    : '';

  return `${conclusion}${meta}
    <table class="grid">
      <thead><tr><th>跳</th><th>方向</th><th>设备</th><th>层</th><th>状态</th><th>说明</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/**
 * 生成完整 A4 白底 HTML 报告字符串（用于新窗口打印 / 下载）。
 */
export function buildReportHtml(input: {
  title: string;
  scenarioBrief?: string[];
  topology: Topology;
  result: PingResult | null;
  /** 本次诊断实际使用的源设备 / 目标 IP 与是否命中关卡验收；缺失时仅展示逐跳证据，不写「已通关」 */
  diagnostic?: ReportDiagnostic | null;
  generatedAt?: Date;
}): string {
  const now = input.generatedAt ?? new Date();
  const huawei = exportHuaweiCli(input.topology);
  const cisco = exportCiscoCli(input.topology);
  const briefHtml =
    input.scenarioBrief && input.scenarioBrief.length > 0
      ? `<ul>${input.scenarioBrief.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
      : '<p class="muted">（无任务描述）</p>';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<title>${esc(input.title)}</title>
<style>
  @page { size: A4; margin: 18mm; }
  body { font-family: 'PingFang SC','Microsoft YaHei',Inter,sans-serif; color:#0F172A; background:#FFFFFF; margin:0; padding:24px; font-size:12px; line-height:1.6; }
  h1 { font-size:20px; margin:0 0 4px; }
  h2 { font-size:14px; margin:20px 0 8px; padding-bottom:4px; border-bottom:2px solid #2563EB; color:#2563EB; }
  .muted { color:#475569; font-size:11px; }
  .meta { color:#475569; font-size:11px; margin-bottom:12px; }
  table.grid { width:100%; border-collapse:collapse; margin-top:6px; }
  table.grid th, table.grid td { border:1px solid #E2E8F0; padding:6px 8px; text-align:left; vertical-align:top; font-size:11px; }
  table.grid th { background:#F8FAFC; font-weight:600; }
  ul.portlist { margin:0; padding-left:16px; }
  ul.portlist li { font-family:'JetBrains Mono',Consolas,monospace; font-size:10px; margin:2px 0; }
  .conclusion { padding:10px 12px; border-radius:6px; margin:8px 0; font-weight:600; }
  .conclusion.ok { background:#ECFDF5; color:#047857; border:1px solid #10B981; }
  .conclusion.bad { background:#FEF2F2; color:#B91C1C; border:1px solid #EF4444; }
  .conclusion.neutral { background:#EFF6FF; color:#1D4ED8; border:1px solid #2563EB; }
  .mono { font-family:'JetBrains Mono',Consolas,monospace; }
  pre.cli { background:#F8FAFC; border:1px solid #E2E8F0; border-radius:6px; padding:10px; font-family:'JetBrains Mono',Consolas,monospace; font-size:10px; line-height:1.5; white-space:pre-wrap; }
  .page-break { page-break-before: always; }
</style>
</head>
<body>
  <h1>${esc(input.title)}</h1>
  <div class="meta">生成时间：${now.toLocaleString('zh-CN')} · NetLab AI 拓扑诊所 v3.0</div>

  <h2>一、实验目标</h2>
  ${briefHtml}

  <h2>二、拓扑概览</h2>
  ${buildTopologySvg(input.topology)}

  <h2>三、设备端口 / IP / VLAN 汇总</h2>
  ${buildDeviceTable(input.topology)}

  <h2>四、逐跳诊断证据</h2>
  ${buildDiagnosticTable(input.result, input.diagnostic ?? null, input.topology)}

  <div class="page-break"></div>
  <h2>五、华为 eNSP 配置摘要</h2>
  <pre class="cli">${esc(huawei)}</pre>

  <h2>六、思科 Cisco 配置摘要</h2>
  <pre class="cli">${esc(cisco)}</pre>
</body>
</html>`;
}
