import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Device, Topology } from '../engine/types';
import type { CliVendor } from '../engine/cliExporter';
import {
  cliPrompt,
  completeCliInput,
  createCliSession,
  executeCliCommand,
  type CliSessionState,
} from '../engine/cliInterpreter';

interface Props {
  initialVendor?: CliVendor;
  onVendorChange?: (vendor: CliVendor) => void;
  device: Device;
  topology: Topology;
  /** CLI 写配置命令产生的新拓扑：同步画布并清除过期诊断高亮 */
  onUpdateTopology: (next: Topology) => void;
  /** 外部（排障工具箱）请求执行的一条命令：id 变化时执行一次 */
  pendingCommand?: { id: number; huawei: string; cisco: string } | null;
}

const READONLY_CHIPS: Array<{ label: string; huawei: string; cisco: string }> = [
  { label: '路由表', huawei: 'display ip routing-table', cisco: 'show ip route' },
  { label: '接口', huawei: 'display ip interface brief', cisco: 'show ip interface brief' },
  { label: 'ACL', huawei: 'display acl all', cisco: 'show access-lists' },
];

const HOST_CHIPS: Array<{ label: string; huawei: string; cisco: string }> = [
  { label: 'IP 配置', huawei: 'ipconfig', cisco: 'ipconfig' },
];

function banner(vendor: CliVendor, device: Device): string[] {
  return [
    `NetLab AI · ${vendor === 'huawei' ? '华为 VRP' : '思科 IOS'} 终端 · ${device.name}`,
    '输入 ? 查看当前视图可用命令，Tab 自动补全，↑ / ↓ 翻阅历史命令。',
    '',
  ];
}

function lineTone(line: string): string {
  if (line.startsWith('Error:') || line.startsWith('%')) return 'text-[#FCA5A5]';
  if (line.startsWith('Info:') || line.startsWith('诊断：') || line.startsWith('Note:')) return 'text-[#93C5FD]';
  return 'text-[#E2E8F0]';
}

export default function CliTerminal({ device, topology, onUpdateTopology, pendingCommand, initialVendor = 'huawei', onVendorChange }: Props) {
  const isHost = device.type === 'pc' || device.type === 'server';
  const [vendor, setVendor] = useState<CliVendor>(initialVendor);
  const [session, setSession] = useState<CliSessionState>(() => createCliSession(initialVendor, device.name));
  const [lines, setLines] = useState<string[]>(() => banner(initialVendor, device));
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const prompt = cliPrompt({ ...session, deviceName: device.name });

  // 新输出永远滚到底部
  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lines, input]);

  const switchVendor = (next: CliVendor) => {
    if (next === vendor) return;
    setVendor(next);
    onVendorChange?.(next);
    setSession(createCliSession(next, device.name));
    setLines(banner(next, device));
    setInput('');
    setHistoryIndex(-1);
  };

  const runCommand = (raw: string) => {
    const command = raw.trim();
    const echo = `${prompt} ${raw}`;
    if (!command) {
      setLines((prev) => [...prev, echo]);
      return;
    }

    const result = executeCliCommand(session, command, topology, device.id);
    setLines((prev) => [...prev, echo, ...result.output]);
    setSession(result.state);
    setHistory((prev) => [command, ...prev.filter((item) => item !== command)].slice(0, 50));
    setHistoryIndex(-1);
    setDraft('');
    if (result.updatedTopology) onUpdateTopology(result.updatedTopology);
  };

  // 思科配置模式下，真机需要用 do 前缀执行 EXEC 只读命令
  const runChip = (command: string) => {
    const needsDo =
      vendor === 'cisco' && (session.view === 'config' || session.view === 'interface' || session.view === 'ospf');
    runCommand(needsDo ? `do ${command}` : command);
  };

  // 排障工具箱：外部请求的命令按当前厂商 / 视图执行一次
  const handledCommandRef = useRef<number>(0);
  useEffect(() => {
    if (!pendingCommand || pendingCommand.id === handledCommandRef.current) return;
    handledCommandRef.current = pendingCommand.id;
    runChip(vendor === 'cisco' ? pendingCommand.cisco : pendingCommand.huawei);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCommand?.id]);

  const handleInputChange = (value: string) => {
    // 结尾输入 ? 时立即弹出当前上下文帮助（真机行为）
    if (value.endsWith('?')) {
      const help = executeCliCommand(session, value, topology, device.id);
      setLines((prev) => [...prev, `${prompt} ${value}`, ...help.output]);
      setInput(value.slice(0, -1));
      return;
    }
    setInput(value);
  };

  const handleTab = () => {
    const { completed, candidates } = completeCliInput(session, input, topology, device.id);
    if (candidates.length > 1) {
      setLines((prev) => [...prev, `${prompt} ${input}`, ...candidates.map((item) => `  ${item}`)]);
    }
    setInput(completed);
  };

  const navigateHistory = (delta: 1 | -1) => {
    if (history.length === 0) return;
    if (historyIndex === -1 && delta === 1) setDraft(input);

    const next = historyIndex + delta;
    if (next < 0) {
      setHistoryIndex(-1);
      setInput(draft);
      return;
    }
    const index = Math.min(next, history.length - 1);
    setHistoryIndex(index);
    setInput(history[index]);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const raw = input;
      setInput('');
      runCommand(raw);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      handleTab();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      navigateHistory(1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      navigateHistory(-1);
    }
  };

  const chips = isHost ? HOST_CHIPS : READONLY_CHIPS;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶部工具条：厂商切换 + 快捷只读芯片 + 清空 */}
      <div className="flex flex-wrap items-center gap-1 border-b border-line bg-white px-2 py-1.5">
        <div className="flex rounded border border-line bg-canvas p-0.5">
          {(['huawei', 'cisco'] as const).map((item) => (
            <button
              key={item}
              onClick={() => switchVendor(item)}
              className={`rounded px-2 py-0.5 text-[11px] ${
                vendor === item
                  ? 'bg-brand font-semibold text-white'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              {item === 'huawei' ? '华为 VRP' : '思科 IOS'}
            </button>
          ))}
        </div>

        {chips.map((chip) => (
          <button
            key={chip.label}
            onClick={() => runChip(vendor === 'cisco' ? chip.cisco : chip.huawei)}
            className="rounded border border-line bg-white px-1.5 py-0.5 text-[11px] text-ink-muted hover:border-brand hover:text-brand"
          >
            {chip.label}
          </button>
        ))}

        <button
          onClick={() => runCommand('?')}
          className="rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink-muted hover:border-brand hover:text-brand"
        >
          帮助 ?
        </button>

        <button
          onClick={() => setLines(banner(vendor, device))}
          className="ml-auto flex items-center gap-1 rounded border border-line bg-white px-1.5 py-0.5 text-[11px] text-ink-muted hover:border-danger hover:text-danger"
        >
          <Trash2 size={11} /> 清空
        </button>
      </div>

      {/* 终端屏幕：唯一的深色石板区域，等宽字体 */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-[#0F172A] px-2.5 py-2 font-mono text-[11px] leading-relaxed"
      >
        {lines.map((line, index) => (
          <div key={index} className={`whitespace-pre-wrap break-words ${lineTone(line)}`}>
            {line || ' '}
          </div>
        ))}

        <div className="flex items-start gap-1.5">
          <span className="shrink-0 whitespace-pre text-[#F8FAFC]">{prompt}</span>
          <input
            value={input}
            onChange={(event) => handleInputChange(event.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoComplete="off"
            aria-label="CLI 命令输入"
            placeholder="输入命令，回车执行"
            className="min-w-0 flex-1 bg-transparent text-[#F8FAFC] outline-none placeholder:text-[#64748B]"
          />
        </div>
      </div>
    </div>
  );
}
