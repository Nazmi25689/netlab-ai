import { describe, it, expect } from 'vitest';
import { createDemoStore, demoSeed, DEMO_CLASS_ID, type TeacherData } from '../classroomStore';
import { buildTemplate } from '../labTemplates';

const memory = new Map<string, string>();
(globalThis as unknown as { sessionStorage: Storage }).sessionStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
  key: () => null,
  length: 0,
} as Storage;

describe('演示仓库', () => {
  it('预置演示班级与作业，并明确标注演示数据', () => {
    const seed: TeacherData = demoSeed();
    expect(seed.classes[0].demo).toBe(true);
    expect(seed.classes[0].name).toContain('演示数据');
    expect(seed.assignments[0].experiment.demo).toBe(true);
    expect(seed.assignments[0].submissions).toHaveLength(2);
    expect(seed.assignments[0].submissions.some((s) => s.auto.score === 100)).toBe(true);
  });

  it('教师可以建班、发布、复核、批量验收与关闭作业', async () => {
    memory.clear();
    const store = createDemoStore();
    let data = await store.saveClass({ name: '网络工程 · 2 班', course: '路由与交换', roster: ['2024001', '2024002'] });
    const klass = data.classes.find((item) => item.name === '网络工程 · 2 班')!;
    expect(klass.roster).toEqual(['2024001', '2024002']);

    const published = await store.publish(klass.id, buildTemplate('ospf'));
    expect(published.assignment.classId).toBe(klass.id);
    expect(published.invites.map((item) => item.name)).toEqual(['2024001', '2024002']);

    const session = await store.student({ assignmentId: published.assignment.id, name: '2024001' });
    expect(session.experiment.reference).toBeUndefined();
    expect(session.submits).toBe(0);

    const fixed = structuredClone(session.experiment.initial);
    fixed.devices.find((device) => device.id === 'r2')!.ospfEnabled = true;
    const submitted = await store.submit(
      { assignmentId: published.assignment.id, name: '2024001' },
      { topology: fixed, note: '已启用 R2 OSPF', log: ['断链复测'] },
      0,
    );
    expect(submitted.submission?.auto.score).toBe(100);

    data = await store.review(published.assignment.id, '2024001', 95, '思路清晰');
    const reviewed = data.assignments.find((item) => item.id === published.assignment.id)!.submissions[0];
    expect(reviewed.review?.score).toBe(95);

    data = await store.regrade(published.assignment.id);
    expect(data.assignments.find((item) => item.id === published.assignment.id)!.submissions[0].auto.score).toBe(100);

    data = await store.close(published.assignment.id);
    expect(data.assignments.find((item) => item.id === published.assignment.id)!.closed).toBe(true);
    await expect(
      store.submit({ assignmentId: published.assignment.id, name: '2024001' }, { topology: fixed, note: '', log: [] }, 1),
    ).rejects.toThrow('已结束');
  });

  it('学生只能看到自己的提交，越班访问被拒绝', async () => {
    memory.clear();
    const store = createDemoStore();
    const data = await store.teacher();
    const assignment = data.assignments[0];
    const mine = await store.student({ assignmentId: assignment.id, name: assignment.roster[0] });
    expect(mine.name).toBe(assignment.roster[0]);
    expect(mine.submission).toBeUndefined();
    await expect(store.student({ assignmentId: assignment.id, name: '路人甲' })).rejects.toThrow('不在班级名单');
  });

  it('重置班级会清空该班作业但保留班级本身', async () => {
    memory.clear();
    const store = createDemoStore();
    const before = await store.teacher();
    expect(before.assignments.length).toBeGreaterThan(0);
    const after = await store.resetClass(DEMO_CLASS_ID);
    expect(after.assignments).toHaveLength(0);
    expect(after.classes).toHaveLength(1);
  });

  it('归档班级后不能继续发布作业', async () => {
    memory.clear();
    const store = createDemoStore();
    await store.archiveClass(DEMO_CLASS_ID, true);
    await expect(store.publish(DEMO_CLASS_ID, buildTemplate('ospf'))).rejects.toThrow('归档');
  });
});
