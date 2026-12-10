import { describe, expect, it } from 'vitest';
import { buildReportHtml, buildDeviceTable, buildTopologySvg } from '../reportBuilder';
import type { Topology } from '../types';
import { simulatePing } from '../simulator';

const sampleTopology: Topology = {
  devices: [
    {
      id: 'pc1', name: 'PC1', type: 'pc', position: { x: 0, y: 0 },
      interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }],
    },
    {
      id: 'r1', name: 'R1', type: 'router', position: { x: 300, y: 100 },
      interfaces: [
        { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.0.1', mask: '255.255.255.0', mode: 'routed' },
      ],
    },
  ],
  links: [
    { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
  ],
};

describe('buildDeviceTable', () => {
  it('包含所有设备名与端口信息', () => {
    const html = buildDeviceTable(sampleTopology);
    expect(html).toContain('PC1');
    expect(html).toContain('R1');
    expect(html).toContain('G0/0/1');
  });
});

describe('buildTopologySvg', () => {
  it('生成 SVG 与每条 link 的 line', () => {
    const svg = buildTopologySvg(sampleTopology);
    expect(svg).toContain('<svg');
    expect(svg).toContain('<line');
    expect(svg).toContain('PC1');
    expect(svg).toContain('R1');
  });
});

describe('buildReportHtml', () => {
  it('空 result 不报错，含占位文案', () => {
    const html = buildReportHtml({
      title: '测试报告',
      scenarioBrief: ['目标：让 PC1 ping 通 R1'],
      topology: sampleTopology,
      result: null,
    });
    expect(html).toContain('测试报告');
    expect(html).toContain('尚未发起 Ping');
    expect(html).toContain('<svg');
  });

  it('含 Ping 结果时包含逐跳表与结论', () => {
    const result = simulatePing(sampleTopology, 'pc1', '192.168.1.1');
    const html = buildReportHtml({
      title: '排障报告',
      scenarioBrief: [],
      topology: sampleTopology,
      result,
    });
    expect(html).toContain('PC1');
    expect(html).toContain('<table');
  });

  it('包含华为与思科配置摘要', () => {
    const html = buildReportHtml({
      title: 'X',
      topology: sampleTopology,
      result: null,
    });
    expect(html).toContain('华为 eNSP');
    expect(html).toContain('思科 Cisco');
  });
});
