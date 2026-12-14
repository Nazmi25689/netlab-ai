import { useEffect, useState } from 'react';
import DemoTour from './DemoTour';
import StudentHub from './StudentHub';
import TeacherWorkspace from './TeacherWorkspace';
import { go } from './LearningHome';
import {
  createDemoStore,
  createOnlineStore,
  createTeacherWorkspace,
  detectOnline,
  rememberTeacherKey,
  savedTeacherKey,
  type ClassroomStore,
} from '../engine/classroomStore';

/**
 * 教学入口路由：
 * - teacher / teacher=<教师密钥>  教师工作台
 * - student                       学生作业（演示模式可选身份，联机模式需专属链接）
 * - room=<学生密钥>                学生专属作答链接
 * - demo                          90 秒评委自动演示
 */
export default function ClassroomHub({ entry, onStart }: { entry: string; onStart?: (action: 'profile') => void }) {
  const [store, setStore] = useState<ClassroomStore>();
  const [teacherKey, setTeacherKey] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      // 公开体验无需教师身份；专属作业始终从联机服务读取。
      if (entry === 'demo') return;
      if (entry === 'student') {
        setStore(createDemoStore());
        return;
      }
      const online = await detectOnline();
      if (cancelled) return;
      if (!online && (entry.startsWith('room=') || entry.startsWith('teacher=')))
        throw new Error('无法连接教学服务，请联网后重新打开专属链接。');
      if (!online) {
        setStore(createDemoStore());
        return;
      }
      if (entry.startsWith('room=')) {
        setStore(createOnlineStore(''));
        return;
      }
      const fromLink = entry.startsWith('teacher=') ? entry.slice('teacher='.length) : '';
      const key = fromLink || savedTeacherKey() || (await createTeacherWorkspace());
      if (cancelled) return;
      rememberTeacherKey(key);
      setTeacherKey(key);
      setStore(createOnlineStore(key));
    }
    boot().catch((bootError: Error) => {
      if (!cancelled) setError(bootError.message || '教学服务初始化失败');
    });
    return () => {
      cancelled = true;
    };
  }, [entry]);

  if (error) {
    return (
      <div className="mx-auto max-w-xl px-3 py-10 text-center text-xs text-danger-deep">
        {error}
        <div className="mt-3">
          <button
            type="button"
            onClick={() => go('home')}
            className="rounded border border-line px-3 py-1 text-ink-muted hover:border-brand hover:text-brand"
          >
            返回首页
          </button>
        </div>
      </div>
    );
  }

  if (entry === 'demo') return <DemoTour onExit={() => go('home')} />;
  if (!store) {
    return <div className="mx-auto max-w-xl px-3 py-10 text-center text-xs text-ink-muted">正在准备教学环境…</div>;
  }

  if (entry === 'student') return <StudentHub store={store} onHome={() => go('home')} onStart={onStart} />;
  if (entry.startsWith('room='))
    return <StudentHub store={store} roomKey={entry.slice('room='.length)} onHome={() => go('home')} />;
  return <TeacherWorkspace store={store} teacherKey={teacherKey} onHome={() => go('home')} />;
}
