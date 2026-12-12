import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Copy, Check, FileDown, Printer, Link2, Upload } from 'lucide-react';
import type { PingResult, Topology } from '../engine/types';
import { exportCli, validateTopology } from '../engine/cliExporter';
import { buildReportHtml, type ReportDiagnostic } from '../engine/reportBuilder';
import { encodeTopologyToHash, parseSharePayload, type SharePayload } from '../engine/shareCodec';

interface Props {
  topology: Topology;
  /** 最近一次 Ping 结果，用于报告中的逐跳诊断 */
  result: PingResult | null;
  /** 当前场景任务描述 */
  scenarioBrief?: string[];
  scenarioName?: string;
  /** 当前源设备 / 目标 IP，分享与导出 JSON 时一并带上 */
  srcDeviceId?: string;
  dstIp?: string;
  /** 最近一次诊断实际使用的源目与是否命中关卡验收；报告「已通关」判定的唯一依据 */
  diagnostic?: ReportDiagnostic | null;
  /** 动画仍在播放（结果已产生但结论未揭晓）：禁用报告下载与打印预览，避免导出「半个诊断」 */
  animating?: boolean;
  /** 导入拓扑 JSON 后回调给主画布 */
  onImportTopology?: (payload: SharePayload) => void;
  /** 打开时默认停在哪个 Tab（「30 秒体验」导览 Step ⑥ 直接停在 A4 报告） */
  initialTab?: Tab;
  onClose: () => void;
}

type Tab = 'huawei' | 'cisco' | 'report' | 'share';

export default function CliExportModal({
  topology,
  result,
  scenarioBrief,
  scenarioName,
  srcDeviceId,
  dstIp,
  diagnostic,
  animating = false,
  onImportTopology,
  initialTab,
  onClose,
}: Props) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'huawei');
  const [copied, setCopied] = useState(false);
  const [shareLink, setShareLink] = useState('');
  const [shareCopied, setShareCopied] = useState(false);
  const [shareMessage, setShareMessage] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Esc 键关闭弹窗
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const huaweiCode = useMemo(() => exportCli(topology, 'huawei'), [topology]);
  const ciscoCode = useMemo(() => exportCli(topology, 'cisco'), [topology]);
  const warnings = useMemo(() => validateTopology(topology), [topology]);

  const cliCode = tab === 'huawei' ? huaweiCode : ciscoCode;
  const isCliTab = tab === 'huawei' || tab === 'cisco';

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
      diagnostic,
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
      diagnostic,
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

  const sharePayload = (): SharePayload => ({
    v: 1,
    name: scenarioName,
    srcDeviceId,
    dstIp,
    topology,
  });

  const copyShareLink = async () => {
    setShareMessage(null);
    let url = '';
    try {
      const hash = await encodeTopologyToHash(sharePayload());
      url = `${window.location.origin}${window.location.pathname}${hash}`;
      setShareLink(url);
    } catch {
      setShareMessage({ kind: 'bad', text: '生成分享链接失败：拓扑数据无法序列化。' });
      return;
    }

    try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      setShareMessage({ kind: 'ok', text: `已复制分享链接（${url.length} 字符）` });
      setTimeout(() => setShareCopied(false), 1500);
    } catch {
      setShareMessage({ kind: 'bad', text: `已生成分享链接（${url.length} 字符），但浏览器不允许写入剪贴板，请手动复制下方链接。` });
    }
  };

  const downloadTopologyJson = () => {
    const blob = new Blob([JSON.stringify(sharePayload(), null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `netlab-topology-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShareMessage({ kind: 'ok', text: '已下载拓扑 JSON 文件。' });
  };

  const handleImportFile = async (file: File) => {
    try {
      const payload = parseSharePayload(await file.text());
      if (!payload) {
        setShareMessage({ kind: 'bad', text: '导入失败：这不是合法的 NetLab 拓扑 JSON。' });
        return;
      }
      onImportTopology?.(payload);
      setShareMessage({ kind: 'ok', text: `已导入拓扑${payload.name ? `：${payload.name}` : ''}，可点击「▶ 发包诊断」验证。` });
    } catch {
      setShareMessage({ kind: 'bad', text: '导入失败：无法读取所选文件。' });
    }
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'huawei', label: '华为 eNSP' },
    { key: 'cisco', label: '思科 Cisco' },
    { key: 'report', label: '实验报告 (A4)' },
    { key: 'share', label: '分享 / JSON' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-3 sm:p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导出设备 CLI / 实验报告"
        className="flex max-h-[80vh] w-full max-w-3xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <span className="text-sm font-semibold text-ink">导出</span>
          <div className="ml-1 flex flex-wrap rounded border border-line">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                aria-pressed={tab === t.key}
                className={`px-3 py-1 text-xs ${tab === t.key ? 'bg-brand text-white' : 'bg-white text-ink-muted'}`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {isCliTab ? (
            <button onClick={copy} className="ml-auto flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-xs text-white hover:bg-brand-hover">
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? '已复制' : '一键复制'}
            </button>
          ) : tab === 'report' ? (
            <div className="ml-auto flex items-center gap-1.5">
              <button
                onClick={openReportWindow}
                disabled={animating}
                title={animating ? '诊断动画播放中，请稍候再导出' : undefined}
                className="flex items-center gap-1 rounded border border-line bg-white px-2.5 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Printer size={12} /> 预览 / 打印 PDF
              </button>
              <button
                onClick={downloadReport}
                disabled={animating}
                title={animating ? '诊断动画播放中，请稍候再导出' : undefined}
                className="flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-xs text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FileDown size={12} /> 下载 HTML
              </button>
            </div>
          ) : null}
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

        {isCliTab ? (
          cliCode.trim() ? (
            <pre className="flex-1 overflow-auto bg-canvas p-4 font-mono text-[11px] leading-relaxed text-ink">
              {cliCode}
            </pre>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center text-xs text-ink-faint">
              当前拓扑没有可导出的设备配置：先在画布上添加设备或切换一个场景。
            </div>
          )
        ) : tab === 'report' ? (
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
            {!result && (
              <p className="rounded-md border border-dashed border-line bg-white px-2 py-1.5 text-[11px] leading-snug text-ink-faint">
                还没有诊断结果：先点顶部「▶ 发包诊断」再导出，报告里的逐跳证据才完整。
              </p>
            )}
            {animating && (
              <p className="rounded-md border border-warn bg-warn-soft px-2 py-1.5 text-[11px] leading-snug text-ink">
                诊断动画播放中：源目、逐跳证据与结论尚未定格，请等动画结束再导出报告。
              </p>
            )}
            <p className="text-[10px] text-ink-faint">
              点击「预览 / 打印 PDF」会弹出独立白底 A4 页面，可直接 Ctrl+P 另存为 PDF。
            </p>
          </div>
        ) : (
          <div className="flex-1 space-y-3 overflow-auto p-4 text-xs">
            <p className="text-ink-muted">
              零后端分享：把当前拓扑（含链路断线状态、源设备与目标 IP）压缩进 URL 的 hash 片段，
              对方打开链接即可原样还原拓扑，无需服务器。
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={copyShareLink}
                className="flex items-center gap-1 rounded bg-brand px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                {shareCopied ? <Check size={12} /> : <Link2 size={12} />}
                {shareCopied ? '已复制' : '复制分享链接'}
              </button>
              <button
                onClick={downloadTopologyJson}
                className="flex items-center gap-1 rounded border border-line bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
              >
                <FileDown size={12} /> 下载拓扑 JSON
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1 rounded border border-line bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
              >
                <Upload size={12} /> 导入拓扑 JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportFile(file);
                  e.target.value = '';
                }}
              />
            </div>

            {shareLink ? (
              <div className="rounded-md border border-line bg-canvas p-2">
                <div className="mb-1 flex items-center gap-2 text-[10px] text-ink-faint">
                  <span>分享链接</span>
                  <span className="font-mono tabular-nums">{shareLink.length} 字符</span>
                </div>
                <div className="max-h-24 overflow-auto break-all font-mono text-[10px] leading-relaxed text-ink-muted">
                  {shareLink}
                </div>
              </div>
            ) : (
              <p className="rounded-md border border-dashed border-line bg-white px-2 py-1.5 text-[11px] leading-snug text-ink-faint">
                还没有生成分享链接：点上方「复制分享链接」即可生成。
              </p>
            )}

            {shareMessage && (
              <p className={`text-[11px] ${shareMessage.kind === 'ok' ? 'text-ok-deep' : 'text-danger-deep'}`}>
                {shareMessage.text}
              </p>
            )}

            <p className="text-[10px] text-ink-faint">
              导入的 JSON 需为 NetLab 拓扑格式（含 devices / links）；也可直接把他人发来的分享链接粘贴到浏览器地址栏打开。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
