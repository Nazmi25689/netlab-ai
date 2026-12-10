import { useMemo, useState } from 'react';
import { X, Copy, Check } from 'lucide-react';
import type { Topology } from '../engine/types';
import { exportCli, type CliVendor, validateTopology } from '../engine/cliExporter';

interface Props {
  topology: Topology;
  onClose: () => void;
}

export default function CliExportModal({ topology, onClose }: Props) {
  const [vendor, setVendor] = useState<CliVendor>('huawei');
  const [copied, setCopied] = useState(false);

  const code = useMemo(() => exportCli(topology, vendor), [topology, vendor]);
  const warnings = useMemo(() => validateTopology(topology), [topology]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板 API 不可用时降级
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导出设备 CLI"
        className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <span className="text-sm font-semibold text-ink">导出设备 CLI</span>
          <div className="ml-2 flex overflow-hidden rounded border border-line">
            <button
              onClick={() => setVendor('huawei')}
              className={`px-3 py-1 text-xs ${vendor === 'huawei' ? 'bg-brand text-white' : 'bg-white text-ink-muted'}`}
            >
              华为 eNSP
            </button>
            <button
              onClick={() => setVendor('cisco')}
              className={`px-3 py-1 text-xs ${vendor === 'cisco' ? 'bg-brand text-white' : 'bg-white text-ink-muted'}`}
            >
              思科 Cisco
            </button>
          </div>
          <button onClick={copy} className="ml-auto flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-xs text-white hover:bg-brand-hover">
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '一键复制'}
          </button>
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
        <pre className="flex-1 overflow-auto bg-canvas p-4 font-mono text-[11px] leading-relaxed text-ink">
          {code}
        </pre>
      </div>
    </div>
  );
}
