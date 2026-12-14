import { describe, it, expect } from 'vitest';
import { qrMatrix, qrPath } from '../qr';

describe('二维码', () => {
  const link = 'https://example.com/#room=abcdefghijklmnopqrstuvwx';

  it('生成方形矩阵且包含定位图案', () => {
    const matrix = qrMatrix(link);
    expect(matrix.length).toBeGreaterThan(20);
    for (const line of matrix) expect(line).toHaveLength(matrix.length);
    // 三个定位角的左上角模块必为深色
    expect(matrix[0][0]).toBe(true);
    expect(matrix[0][matrix.length - 1]).toBe(true);
    expect(matrix[matrix.length - 1][0]).toBe(true);
  });

  it('内容越长矩阵越大', () => {
    expect(qrMatrix('a'.repeat(200)).length).toBeGreaterThan(qrMatrix('a'.repeat(10)).length);
  });

  it('path 覆盖的模块数与矩阵深色模块数一致', () => {
    const matrix = qrMatrix(link);
    const dark = matrix.flat().filter(Boolean).length;
    const { path, size } = qrPath(link);
    expect(size).toBe(matrix.length);
    const covered = path.match(/h(\d+)v1/g)!.reduce((sum, part) => sum + Number(part.slice(1, -2)), 0);
    expect(covered).toBe(dark);
  });
});
