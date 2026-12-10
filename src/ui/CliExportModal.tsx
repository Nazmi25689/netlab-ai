import { useMemo, useState } from 'react';
import { X, Copy, Check, FileDown, Printer } from 'lucide-react';
import type { PingResult, Topology } from '../engine/types';
import { exportCli, validateTopology } from '../engine/cliExporter';
import { buildReportHtml } from '../engine/reportBuilder';

interface Props {
  topology: Topology;
  /** 最近一次 Ping 结果，用于报告中的逐跳诊断 */
  result: PingResult | null;
  /** 当前场景任务描述 */
  scenarioBrief?: string[];
  scenarioName?: string;
  onClose: () => void;
}

type Tab = 'huawei' | 'cisco' | 'report';

export default function CliExportModal({ topology, result, scenarioBrief, scenarioName, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('huawei');
  const [copied, setCopied] = useState(false);

  const huaweiCode = useMemo(() => exportCli(topology, 'huawei'), [topology]);
  const ciscoCode = useMemo(() => exportCli(topology, 'cisco'), [topology]);
  const warnings = useMemo(() => validateTopology(topology), [topology]);

  const cliCode = tab === 'huawei' ? huaweiCode : ciscoCode;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cliCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板 API 不可用时降级
    }
  };

  const openReportWindow = () => {
    const html = buildReportHtml({
      title: scenarioName ? `排障实验报告 · ${scenarioName}` : '排障实验报告',
      scenarioBrief,
      topology,
      result,
    });
    const win = window.open('', '_blank');
    if (!win) {
      alert('浏览器拦截了弹窗，请允许本页面弹出新窗口。');
      return;
    }
    win.document.write(html);
    win.document.close();
  };

  const downloadReport = () => {
    const html = buildReportHtml({
      title: scenarioName ? `排障实验报告 · ${scenarioName}` : '排障实验报告',
      scenarioBrief,
      topology,
      result,
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `netlab-report-${Date.now()}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'huawei', label: '华为 eNSP' },
    { key: 'cisco', label: '思科 Cisco' },
    { key: 'report', label: '实验报告 (A4)' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导出设备 CLI / 实验报告"
        className="flex max-h-[80vh] w-full max-w-3xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <span className="text-sm font-semibold text-ink">导出</span>
          <div className="ml-1 flex overflow-hidden rounded border border-line">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`px-3 py-1 text-xs ${tab === t.key ? 'bg-brand text-white' : 'bg-white text-ink-muted'}`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab !== 'report' ? (
            <button onClick={copy} className="ml-auto flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-xs text-white hover:bg-brand-hover">
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? '已复制' : '一键复制'}
            </button>
          ) : (
            <div className="ml-auto flex items-center gap-1.5">
              <button onClick={openReportWindow} className="flex items-center gap-1 rounded border border-line bg-white px-2.5 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand">
                <Printer size={12} /> 预览 / 打印 PDF
              </button>
              <button onClick={downloadReport} className="flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-xs text-white hover:bg-brand-hover">
                <FileDown size={12} /> 下载 HTML
              </button>
            </div>
          )}
          <button onClick={onClose} aria-label="关闭" className="text-ink-muted hover:text-ink">
            <X size={16} />
          </button>
        </div>

        {warnings.length > 0 && (
          <div className="border-b border-warn bg-warn-soft px-4 py-1.5 text-[11px] text-ink">
            {warnings.map((w, i) => (
              <div key={i}>⚠ {w}</div>
            ))}
          </div>
        )}

        {tab !== 'report' ? (
          <pre className="flex-1 overflow-auto bg-canvas p-4 font-mono text-[11px] leading-relaxed text-ink">
            {cliCode}
          </pre>
        ) : (
          <div className="flex-1 space-y-2 overflow-auto p-4 text-xs">
            <p className="text-ink-muted">
              基于当前画布拓扑与最近一次 Ping 结果，生成 A4 白底排障报告（含拓扑 SVG、端口汇总、逐跳证据、华为/思科配置摘要）。
            </p>
            <div className="rounded-md bg-canvas p-3 text-ink">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">报告预览</div>
              <ul className="list-disc pl-5 leading-relaxed">
                <li>实验目标：{scenarioName ?? '自定义拓扑'}</li>
                <li>设备数：{topology.devices.length}，链路数：{topology.links.length}</li>
                <li>最近一次 Ping：{result ? (result.success ? '✅ 通' : `❌ ${result.failure?.deviceName ?? ''} 丢包`) : '尚未发起'}</li>
              </ul>
            </div>
            <p className="text-[10px] text-ink-faint">
              点击「预览 / 打印 PDF」会弹出独立白底 A4 页面，可直接 Ctrl+P 另存为 PDF。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
