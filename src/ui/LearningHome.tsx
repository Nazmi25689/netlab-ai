import { ArrowLeft, ArrowRight, CircleHelp, GraduationCap, PlayCircle, Settings, Sparkles, Users, Wrench } from 'lucide-react';
import { SCENARIO_PRESETS, type ScenarioPreset } from '../scenarios/presets';
import { VendorPractice } from './VendorPractice';
import ClassroomHub from './ClassroomHub';
import './home.css';

const prompts: Record<string, string> = {
  'teach-same-cross': '对比同网段和跨网段通信，找出哪一次需要网关。',
  'teach-vlan-trunk': '观察交换机之间的帧在哪一跳带上 VLAN 标签。',
  'teach-rs': '观察 R1 如何用一个物理接口转发两个 VLAN 的数据。',
  'teach-ospf': '断开 R1 与 R3 之间的链路，再发包看看路径如何变化。',
};
const pages: Record<string, string> = {
  courses: '课程学习', vendors: '厂商实训', challenge: '故障挑战',
  huawei: '华为 VRP · 静态路由', cisco: '思科 IOS · 静态路由',
  help: '快速上手', settings: '实验设置',
};
export const go = (page: string, back?: string) => { location.hash = back ? `${page}?back=${back}` : page; };
export function currentPage() {
  const hash = location.hash.slice(1);
  const page = hash.split('?')[0];
  return page.startsWith('topo=') ? 'canvas' : page || 'home';
}
/** 读取 #page?back=xxx 中的返回目标（支持从画布直达厂商练习后原路返回） */
export function backTarget() {
  const query = location.hash.slice(1).split('?')[1] ?? '';
  return query.startsWith('back=') ? decodeURIComponent(query.slice(5)) : '';
}
type Props = {
  page: string;
  resume?: string;
  onStart: (action: 'free' | 'ai' | 'profile' | 'resume' | 'exam' | 'tour' | 'blank') => void;
  onSelect: (preset: ScenarioPreset) => void;
  speed: number;
  changeSpeed: (ms: number) => void;
};
function Row({ title, text, open }: { title: string; text: string; open: () => void }) {
  return <button className="hub-row" onClick={open}><span><strong>{title}</strong><small>{text}</small></span><ArrowRight/></button>;
}

export function LearningHome({ page, resume, onStart, onSelect, speed, changeSpeed }: Props) {
  // V5.1 教学入口：教师工作台、学生作业与专属链接、90 秒演示
  if (page.startsWith('room=') || page.startsWith('teacher=') || ['teacher', 'student', 'demo'].includes(page))
    return <ClassroomHub key={page} entry={page} onStart={onStart} />;
  const practice = page === 'huawei' || page === 'cisco';
  const home = !Object.hasOwn(pages, page);
  return <div className="hub">
    <header>
      <button className="hub-logo" onClick={() => go('home')} aria-label="NetLab AI 首页">
        <svg width="38" height="38" viewBox="0 0 40 40" fill="none" aria-hidden="true">
          <path d="M20 7 7 31 33 31Z" fill="none" stroke="#2563EB" strokeWidth="4"/>
          <circle cx="20" cy="7" r="6" fill="#10B981"/><circle cx="7" cy="31" r="6" fill="#2563EB"/><circle cx="33" cy="31" r="6" fill="#94A3B8"/>
        </svg>NetLab AI <small className="text-xs tracking-normal text-brand">v5.2.1</small>
      </button>
      <button aria-label="使用帮助" title="使用帮助" onClick={() => go('help')}><CircleHelp/></button>
      <button aria-label="设置" title="设置" onClick={() => go('settings')}><Settings/></button>
      <button aria-label="我的错题画像" title="我的错题画像" onClick={() => onStart('profile')}><GraduationCap/></button>
    </header>
    {home ? <main className="hub-main">
      <div className="hub-hero">
        <h1>今天想学习什么？<Sparkles aria-hidden="true"/></h1>
        <p>面向电脑端的智慧网络实验教学平台 · 教师出题批改 · 学生作答提交 · 评委 90 秒演示</p>
      </div>
      <nav className="hub-entry" aria-label="主入口">
        <button onClick={() => go('teacher')}>
          <Users aria-hidden="true"/>
          <span><strong>教师工作台</strong><small>建班 · AI 辅助出题 · 预检发布 · 批改 · 学情统计</small></span>
          <ArrowRight aria-hidden="true"/>
        </button>
        <button onClick={() => go('student')}>
          <GraduationCap aria-hidden="true"/>
          <span><strong>学生学习</strong><small>我的作业 · 课程 · 厂商实训 · 故障挑战 · 学习中心</small></span>
          <ArrowRight aria-hidden="true"/>
        </button>
        <button onClick={() => onStart('free')}>
          <Wrench aria-hidden="true"/>
          <span><strong>自由实验</strong><small>自主画布 · 草稿 · 校园网 · 发包诊断 · AI 实验室</small></span>
          <ArrowRight aria-hidden="true"/>
        </button>
      </nav>
      <button className="hub-demo" onClick={() => go('demo')}>
        <PlayCircle aria-hidden="true"/>
        <span><strong>90 秒自动演示</strong><small>教学痛点 · AI 出题 · 预检发布 · 排错 · 评分 · 学情建议，8 步闭环，无需密钥</small></span>
        <ArrowRight aria-hidden="true"/>
      </button>
      {resume && <div className="hub-resume"><button onClick={() => onStart('resume')}>继续实验 · {resume} →</button>
        <button onClick={() => onStart('blank')}>新建空白画布</button></div>}
    </main> : <main className="hub-detail">
      {(() => {
        const raw = backTarget();
        const at = raw.indexOf('@');
        const dest = at >= 0 ? raw.slice(0, at) : raw;
        const tail = at >= 0 ? raw.slice(at + 1) : '';
        const effective = dest || (practice ? 'vendors' : 'home');
        const label =
          effective === 'student' ? '返回学生学习' :
          effective === 'canvas' ? '返回画布' :
          practice ? '返回厂商实训' : '返回首页';
        return <button className="hub-back" onClick={() => go(effective, tail || undefined)}><ArrowLeft size={18}/>{label}</button>;
      })()}
      <h1>{pages[page]}</h1>
      {page === 'vendors' && <>
        <p>先在内置终端练习，再到对应模拟器验证。这里不会连接外部软件。</p>
        <Row title="华为 eNSP · VRP 命令练习" text="在 R2 上查看路由表，补全回程静态路由。" open={() => go('huawei', backTarget() ? `vendors@${backTarget()}` : 'vendors')}/>
        <Row title="思科 Packet Tracer · IOS 命令练习" text="用思科命令完成同一任务，对比两种写法。" open={() => go('cisco', backTarget() ? `vendors@${backTarget()}` : 'vendors')}/>
        <Row title="思科 · 校园网综合实训" text="配置练习、思科排错、连线与导出、全网验收。" open={() => go('campus-practice', backTarget() ? `vendors@${backTarget()}` : undefined)}/>
      </>}
      {practice && <VendorPractice key={page} initial={page}/>}
      {page === 'challenge' && <Row title="盲排考场" text="随机注入一处故障，独立修复后提交验通。可按需查看分级提示。" open={() => onStart('exam')}/>}
      {page === 'courses' && <p>选择实验，点「发包诊断」，播放结束后打开「数据包对比」逐跳观察。</p>}
      {(page === 'courses' || page === 'challenge') && SCENARIO_PRESETS.filter(p => p.category === (page === 'courses' ? 'teaching' : 'troubleshoot')).map(p =>
        <Row key={p.id} title={p.name} text={prompts[p.id] ?? p.brief[0]} open={() => onSelect(p)}/>)}
      {page === 'help' && <>
        <Row title="60 秒操作教程" text="在画布上自动演示发包、排错、AI 验真与报告全流程。" open={() => onStart('tour')}/>
        <Row title="第一次做实验" text="从网关实验开始，点击设备查看接口与路由，再发包观察路径。" open={() => go('courses')}/>
        <p>自由实验可以添加设备，拖动端口连线，输入目标 IP 后发包。点「自由实验」继续上次自主搭建的画布。</p>
        <p>画布草稿保存在当前浏览器，最近一次实验和自由画布分别保留一份。重要拓扑请通过「导出 / 报告」保存 JSON。考场、自动演示和厂商终端不保存草稿。</p>
      </>}
      {page === 'settings' && <div className="hub-settings">
        <label>逐跳播放速度　<select value={speed} onChange={e => changeSpeed(Number(e.target.value))}>
          <option value={1200}>课堂慢放 · 1.2 秒 / 跳</option><option value={600}>标准 · 0.6 秒 / 跳</option><option value={250}>快速 · 0.25 秒 / 跳</option>
        </select></label>
        <p>本次打开期间生效。60 秒操作教程使用标准速度。</p>
        <Row title="AI 实验室" text="进入后展开「高级」配置视觉模型，内置样例无需密钥。" open={() => onStart('ai')}/>
      </div>}
    </main>}
  </div>;
}
