/**
 * 二维码生成（纯函数）：把学生专属链接转成模块矩阵，供界面渲染成 SVG。
 * 不依赖 DOM，浏览器离线版与 Node 服务端都能调用。
 */
import * as qrcodeModule from 'qrcode-generator';

type Qr = {
  addData(data: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
};
type QrFactory = (typeNumber: number, level: 'L' | 'M' | 'Q' | 'H') => Qr;

const factory = ((qrcodeModule as unknown as { default?: QrFactory }).default ??
  (qrcodeModule as unknown as QrFactory)) as QrFactory;

/** 返回 true = 深色模块。矩阵尺寸随内容长度自动选择版本。 */
export function qrMatrix(text: string): boolean[][] {
  const qr = factory(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  const matrix: boolean[][] = [];
  for (let row = 0; row < size; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < size; col += 1) line.push(qr.isDark(row, col));
    matrix.push(line);
  }
  return matrix;
}

/** 把深色模块合并成一条 SVG path，避免生成成千上万个 rect 节点 */
export function qrPath(text: string): { size: number; path: string } {
  const matrix = qrMatrix(text);
  const parts: string[] = [];
  matrix.forEach((line, row) => {
    let start = -1;
    for (let col = 0; col <= line.length; col += 1) {
      const dark = col < line.length && line[col];
      if (dark && start < 0) start = col;
      if (!dark && start >= 0) {
        parts.push(`M${start} ${row}h${col - start}v1h-${col - start}z`);
        start = -1;
      }
    }
  });
  return { size: matrix.length, path: parts.join('') };
}
