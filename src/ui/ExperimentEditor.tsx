import { useMemo, useState } from 'react';
import { CheckCircle2, Eye, Plus, Send, TriangleAlert } from 'lucide-react';
import LabCanvas from './LabCanvas';
import AiDraftPanel from './AiDraftPanel';
import { Badge, Evidence } from './ClassroomShared';
import {
  cloneTopology,
  LAB_DIFFICULTY_LABEL,
  LAB_KIND_LABEL,
  describeFault,
  faultKey,
  initialTopology,
  listFaultOptions,
  precheck,
  toPublicExperiment,
  type CheckSpec,
  type Experiment,
  type FaultSpec,
  type LabDifficulty,
} from '../engine/classroom';
import { LAB_TEMPLATES, buildTemplate } from '../engine/labTemplates';
import type { ClassRecord } from '../engine/classroomStore';
import type { Device, DeviceInterface } from '../engine/types';

type Props = {
  classes: ClassRecord[];
  onPublish: (classId: string, experiment: Experiment) => Promise<void>;
  onCancel: () => void;
  busy?: boolean;
};

export default function ExperimentEditor({ classes, onPublish, onCancel, busy }: Props) {
  const usable = classes.filter((item) => !item.archived);
  const [templateId, setTemplateId] = useState(LAB_TEMPLATES[0].id);
  const [experiment, setExperiment] = useState<Experiment>(() => buildTemplate(LAB_TEMPLATES[0].id));
  const [classId, setClassId] = useState(usable[0]?.id ?? '');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');

  const options = useMemo(() => listFaultOptions(experiment.base), [experiment.base]);
  const report = useMemo(() => precheck(experiment), [experiment]);
  const selectedKeys = new Set(experiment.faults.map(faultKey));
  const klass = usable.find((item) => item.id === classId);

  function useTemplate(id: string) {
    setTemplateId(id);
    const next = buildTemplate(id);
    setExperiment(next);
    setError('');
  }

  function patch(change: Partial<Experiment>) {
    setExperiment((current) => ({ ...current, ...change }));
  }

  function toggleFault(fault: FaultSpec) {
    const key = faultKey(fault);
    patch({
      faults: selectedKeys.has(key)
        ? experiment.faults.filter((item) => faultKey(item) !== key)
        : [...experiment.faults, fault],
    });
  }

  function updateCheck(index: number, change: Partial<CheckSpec>) {
    patch({
      checks: experiment.checks.map((check, i) => (i === index ? ({ ...check, ...change } as CheckSpec) : check)),
    });
  }

  /** 引擎允许范围内的设备参数编辑：仅设备名与接口 IP/掩码/网关，端口、连线、类型固定 */
  function patchDevice(deviceId: string, change: (device: Device) => void) {
    const base = cloneTopology(experiment.base);
    const device = base.devices.find((item) => item.id === deviceId);
    if (device) change(device);
    patch({ base });
  }

  function updateIface(deviceId: string, ifaceName: string, field: 'ip' | 'mask' | 'gateway', value: string) {
    const trimmed = value.trim();
    patchDevice(deviceId, (device) => {
      const iface = device.interfaces.find((item) => item.name === ifaceName);
      if (!iface) return;
      if (trimmed) iface[field] = trimmed;
      else delete (iface as Partial<DeviceInterface>)[field];
    });
  }

  /** AI 草案应用：只替换编辑器草稿，不发布；应用失败时草稿保持不变 */
  function applyAiExperiment(next: Experiment, templateId: string) {
    setTemplateId(templateId);
    setExperiment(next);
    setError('');
  }

  async function publish() {
    if (!klass) {
      setError('请先选择班级');
      return;
    }
    setError('');
    try {
      await onPublish(classId, { ...experiment, course: klass.course, group: klass.name });
    } catch (publishError) {
      setError(publishError instanceof Error ? publishError.message : '发布失败');
    }
  }

  const publicView = toPublicExperiment(experiment);
  const ips = experiment.base.devices.flatMap((device) =>
    device.interfaces.filter((iface) => iface.ip).map((iface) => iface.ip!),
  );

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-3">
        <AiDraftPanel onApply={applyAiExperiment} />

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">① 选择实验模板</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {LAB_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                aria-pressed={template.id === templateId}
                onClick={() => useTemplate(template.id)}
                className={`rounded-lg border p-2 text-left transition-colors ${
                  template.id === templateId ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:border-brand'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-xs text-ink">{template.name}</strong>
                  <Badge tone="muted">{LAB_KIND_LABEL[template.kind]}</Badge>
                </div>
                <p className="mt-1 text-[11px] text-ink-muted">{template.summary}</p>
                {template.presetId && <p className="mt-1 text-[10px] text-ink-faint">复用场景预设：{template.presetId}</p>}
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">② 基本信息</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <label className="text-xs text-ink-muted">
              实验名称
              <input
                value={experiment.title}
                maxLength={60}
                onChange={(event) => patch({ title: event.target.value })}
                className="mt-1 w-full rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              />
            </label>
            <label className="text-xs text-ink-muted">
              发布到班级
              <select
                value={classId}
                onChange={(event) => setClassId(event.target.value)}
                className="mt-1 w-full rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                <option value="">请选择班级</option>
                {usable.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{item.course} · {item.roster.length} 人）
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="mt-2 block text-xs text-ink-muted">
            任务说明
            <textarea
              value={experiment.brief}
              rows={3}
              maxLength={600}
              onChange={(event) => patch({ brief: event.target.value })}
              className="mt-1 w-full rounded border border-line bg-white p-2 text-xs text-ink"
            />
          </label>
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-ink-muted">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={experiment.hints}
                onChange={(event) => patch({ hints: event.target.checked })}
              />
              允许查看排查提示
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={experiment.answer}
                onChange={(event) => patch({ answer: event.target.checked })}
              />
              允许查看参考答案
            </label>
            <label className="flex items-center gap-1">
              提交次数
              <input
                type="number"
                min={1}
                max={20}
                value={experiment.maxSubmits}
                onChange={(event) => patch({ maxSubmits: Number(event.target.value) })}
                className="w-16 rounded border border-line bg-white px-2 py-1 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="flex items-center gap-1">
              时长（分钟，每人首次打开后计时）
              <input
                type="number"
                min={5}
                max={240}
                value={experiment.minutes}
                onChange={(event) => patch({ minutes: Number(event.target.value) })}
                className="w-16 rounded border border-line bg-white px-2 py-1 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="flex items-center gap-1">
              难度
              <select
                value={experiment.difficulty ?? 'medium'}
                onChange={(event) => patch({ difficulty: event.target.value as LabDifficulty })}
                className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                {(Object.keys(LAB_DIFFICULTY_LABEL) as LabDifficulty[]).map((key) => (
                  <option key={key} value={key}>
                    {LAB_DIFFICULTY_LABEL[key]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">③ 设备参数（可选）</h2>
          <p className="mt-1 text-xs text-ink-muted">
            仅允许在引擎范围内修改设备名与接口 IP / 掩码 / 网关；端口、连线与设备类型固定。修改后评分项目标 IP 下拉与预检联动更新，非法或重复 IP 会被预检拦下。
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {experiment.base.devices.map((device) => (
              <div key={device.id} className="rounded border border-line p-2">
                <div className="flex items-center gap-2">
                  <input
                    value={device.name}
                    maxLength={20}
                    aria-label={`${device.id} 设备名`}
                    onChange={(event) =>
                      patchDevice(device.id, (item) => {
                        item.name = event.target.value;
                      })
                    }
                    className="w-28 rounded border border-line bg-white px-2 py-1 text-xs font-medium text-ink"
                  />
                  <Badge tone="muted">{device.type}</Badge>
                </div>
                <div className="mt-1.5 space-y-1">
                  {device.interfaces.map((iface) => (
                    <div key={iface.name} className="flex items-center gap-1.5">
                      <span className="w-16 shrink-0 font-mono text-[11px] text-ink-faint tabular-nums">{iface.name}</span>
                      <input
                        value={iface.ip ?? ''}
                        placeholder="IP"
                        aria-label={`${device.name} ${iface.name} IP`}
                        onChange={(event) => updateIface(device.id, iface.name, 'ip', event.target.value)}
                        className="w-28 rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink tabular-nums"
                      />
                      <input
                        value={iface.mask ?? ''}
                        placeholder="掩码"
                        aria-label={`${device.name} ${iface.name} 掩码`}
                        onChange={(event) => updateIface(device.id, iface.name, 'mask', event.target.value)}
                        className="w-24 rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink tabular-nums"
                      />
                      <input
                        value={iface.gateway ?? ''}
                        placeholder="网关"
                        aria-label={`${device.name} ${iface.name} 网关`}
                        onChange={(event) => updateIface(device.id, iface.name, 'gateway', event.target.value)}
                        className="w-24 rounded border border-line bg-white px-1.5 py-0.5 font-mono text-[11px] text-ink tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">④ 初始故障（可多选）</h2>
          <p className="mt-1 text-xs text-ink-muted">勾选后由引擎在健康拓扑上确定性地注入，学生端只看到结果拓扑。</p>
          <div className="mt-2 max-h-56 space-y-1 overflow-auto">
            {options.map((fault) => {
              const key = faultKey(fault);
              return (
                <label key={key} className="flex items-center gap-2 rounded border border-line px-2 py-1 text-xs text-ink-muted">
                  <input type="checkbox" checked={selectedKeys.has(key)} onChange={() => toggleFault(fault)} />
                  <span>{describeFault(fault, experiment.base)}</span>
                </label>
              );
            })}
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">⑤ 评分项与分值（合计必须为 100）</h2>
          <div className="mt-2 space-y-2">
            {experiment.checks.map((check, index) => (
              <div key={`${check.label}-${index}`} className="rounded border border-line p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={check.label}
                    maxLength={40}
                    onChange={(event) => updateCheck(index, { label: event.target.value })}
                    className="min-w-[160px] flex-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                  />
                  <Badge tone="muted">{check.kind === 'reach' ? '实测通信' : '配置事实'}</Badge>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={check.points}
                    onChange={(event) => updateCheck(index, { points: Number(event.target.value) })}
                    className="w-20 rounded border border-line bg-white px-2 py-1 font-mono text-xs tabular-nums"
                  />
                  <span className="text-xs text-ink-muted">分</span>
                </div>
                {check.kind === 'reach' && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-ink-muted">
                    <label>
                      源设备
                      <select
                        value={check.srcDeviceId}
                        onChange={(event) => updateCheck(index, { srcDeviceId: event.target.value })}
                        className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                      >
                        {experiment.base.devices.map((device) => (
                          <option key={device.id} value={device.id}>
                            {device.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      目标 IP
                      <select
                        value={check.dstIp}
                        onChange={(event) => updateCheck(index, { dstIp: event.target.value })}
                        className="ml-1 rounded border border-line bg-white px-2 py-1 font-mono text-xs text-ink"
                      >
                        {ips.map((ip) => (
                          <option key={ip} value={ip}>
                            {ip}
                          </option>
                        ))}
                      </select>
                    </label>
                    {check.cutLinkIds?.length ? <Badge tone="warn">先断开 {check.cutLinkIds.join('、')}</Badge> : null}
                    {check.viaDeviceIds?.length ? <Badge tone="brand">必须经过 {check.viaDeviceIds.join('、')}</Badge> : null}
                    {check.stripStaticOn?.length ? <Badge tone="danger">剥离静态路由后验证</Badge> : null}
                    {check.expectFail ? <Badge tone="danger">期望不通</Badge> : null}
                    {check.natOn?.length ? <Badge tone="brand">需观察到 NAT</Badge> : null}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>

      <aside className="space-y-3">
        <section className="rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">发布前预检</h2>
            <Badge tone={report.ok ? 'ok' : 'danger'}>{report.ok ? '预检通过' : '预检未通过'}</Badge>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded border border-line bg-canvas p-2">
              <div className="text-ink-faint">参考解得分</div>
              <div className="font-mono text-base font-semibold tabular-nums text-ok-deep">{report.reference.score}</div>
            </div>
            <div className="rounded border border-line bg-canvas p-2">
              <div className="text-ink-faint">初始故障得分</div>
              <div className="font-mono text-base font-semibold tabular-nums text-danger-deep">{report.initial.score}</div>
            </div>
          </div>
          {report.problems.length > 0 && (
            <ul className="mt-2 space-y-1">
              {report.problems.map((problem) => (
                <li key={problem} className="flex items-start gap-1 text-xs text-danger-deep">
                  <TriangleAlert size={13} className="mt-0.5 shrink-0" />
                  {problem}
                </li>
              ))}
            </ul>
          )}
          {report.ok && (
            <p className="mt-2 flex items-center gap-1 text-xs text-ok-deep">
              <CheckCircle2 size={13} />
              初始故障真实存在，参考方案满分，评分规则无冲突。
            </p>
          )}
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <h2 className="text-sm font-semibold text-ink">初始拓扑（学生看到的样子）</h2>
          <div className="mt-2">
            <LabCanvas topology={initialTopology(experiment)} height="240px" ariaLabel="初始拓扑预览" />
          </div>
          <div className="mt-2">
            <Evidence result={report.initial} title="初始状态验收" />
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-3">
          <button
            type="button"
            onClick={() => setPreview(!preview)}
            className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            <Eye size={13} />
            {preview ? '收起学生视角' : '以学生视角预览'}
          </button>
          {preview && (
            <div className="mt-2 space-y-2">
              <h3 className="text-xs font-semibold text-ink">{publicView.title}</h3>
              <p className="text-xs text-ink-muted">{publicView.brief}</p>
              <ul className="space-y-1 text-xs text-ink-muted">
                {publicView.checks.map((check) => (
                  <li key={check.label} className="flex justify-between">
                    <span>{check.label}</span>
                    <span className="font-mono tabular-nums">{check.points} 分</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-ink-faint">
                学生端不会看到故障清单与评分细则{publicView.reference ? '，但可以查看参考答案' : ''}。
              </p>
            </div>
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!report.ok || busy || !classId}
            onClick={publish}
            className="flex items-center gap-1 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Send size={13} />
            发布到班级
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1 rounded border border-line px-3 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            <Plus size={13} className="rotate-45" />
            取消
          </button>
          {error && <p className="w-full text-xs text-danger-deep">{error}</p>}
        </div>
      </aside>
    </div>
  );
}
