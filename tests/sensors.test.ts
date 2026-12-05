import { describe, expect, it } from 'vitest'
import {
  fanChartOption,
  powerChartOption,
  temperatureChartOption,
  visibleLoadCards,
} from '@/domain/detail-chart-options'
import { buildChartRows, liveHistoryPoint } from '@/domain/server-detail'
import { buildDetailCards, resolveChartFamilies } from '@/domain/theme-presentation'
import { mergeRealtimeSample, normalizeHistory, normalizeServer } from '@/services/cfsm/adapters'
import { cloneThemeSettings, DEFAULT_THEME_SETTINGS } from '@/theme/settings'
import { getChartSeriesPalette, getChartThemeColors, getLoadChartPalette } from '@/utils/chart-palette'

const source = { base: 'https://status.example', label: 'status.example' }

const PVE_SENSORS = {
  cpu_temp: 64.6,
  temps: [
    { id: 'cpu_tctl', name: 'CPU Tctl', value: 64.6 },
    { id: 'dgpu', name: 'dGPU', value: 45.0 },
    { id: 'nvme0', name: 'NVMe 0', value: 34.9 },
  ],
  fans: [
    { id: 'fan2', name: 'Fan 2', rpm: 1804, pwm: 11 },
    { id: 'fan3', name: 'Fan 3', rpm: 1360, pwm: 39 },
  ],
  power: [
    { id: 'apu_ppt', name: 'APU PPT', watts: 41.7 },
    { id: 'dgpu_ppt', name: 'dGPU PPT', watts: 0.0 },
  ],
}

describe('硬件传感器 sensors_info 适配与展示', () => {
  it('支持解析 JSON 字符串和对象，普通 VPS 无字段时保持 undefined', () => {
    const pve = normalizeServer({ id: 'pve', sensors_info: JSON.stringify(PVE_SENSORS) }, source)
    expect(pve.sensors?.cpuTemp).toBe(64.6)
    expect(pve.sensors?.temps).toHaveLength(3)
    expect(pve.sensors?.fans[0]).toEqual({ id: 'fan2', name: 'Fan 2', rpm: 1804, pwm: 11 })
    expect(pve.sensors?.power[0]).toEqual({ id: 'apu_ppt', name: 'APU PPT', watts: 41.7 })

    const vps = normalizeServer({ id: 'vps', cpu: 10 }, source)
    expect(vps.sensors).toBeUndefined()

    const merged = mergeRealtimeSample(pve, {
      serverId: 'pve',
      timestamp: 1_700_000_010_000,
      data: {
        sensors_info: {
          ...PVE_SENSORS,
          cpu_temp: 72.5,
        },
      },
    })
    expect(merged.sensors?.cpuTemp).toBe(72.5)
    const live = liveHistoryPoint(merged, 1_700_000_010_000)
    expect(live.temperature).toBe(72.5)
    expect(live.sensors?.fans).toHaveLength(2)
  })

  it('temperature 概览卡按阈值着色且在无传感器节点上自动隐藏', () => {
    const settings = cloneThemeSettings(DEFAULT_THEME_SETTINGS)
    settings.detailMetricCardPreset = '状态'

    const vps = normalizeServer({ id: 'vps', cpu: 12 }, source)
    expect(buildDetailCards(vps, settings).some((card) => card.key === 'temperature')).toBe(false)

    const cool = normalizeServer({ id: 'pve', cpu: 12, sensors_info: PVE_SENSORS }, source)
    expect(buildDetailCards(cool, settings).find((card) => card.key === 'temperature')).toMatchObject({
      value: '64.6',
      unit: '°C',
      tone: 'ok',
    })

    const warm = normalizeServer({ id: 'pve', sensors_info: { ...PVE_SENSORS, cpu_temp: 75.0 } }, source)
    expect(buildDetailCards(warm, settings).find((card) => card.key === 'temperature')?.tone).toBe('warning')

    const hot = normalizeServer({ id: 'pve', sensors_info: { ...PVE_SENSORS, cpu_temp: 83.2 } }, source)
    expect(buildDetailCards(hot, settings).find((card) => card.key === 'temperature')?.tone).toBe('danger')
  })

  it('默认方案在 VPS 上自动隐藏三张传感器图，在 PVE 上完整呈现并生成 ECharts option', () => {
    const settings = cloneThemeSettings(DEFAULT_THEME_SETTINGS)
    const families = resolveChartFamilies(settings)
    const emptyCounts = { traffic: 0, ping: 0, pingLoss: 0 }

    const vpsRows = buildChartRows(normalizeHistory([{ timestamp: 1_700_000_000_000, cpu: 15 }]))
    expect(visibleLoadCards(families, vpsRows, false, emptyCounts)).toEqual(['cpu'])

    const pveRows = buildChartRows(normalizeHistory([
      { timestamp: 1_700_000_000_000, cpu: 15, sensors_info: JSON.stringify(PVE_SENSORS) },
      { timestamp: 1_700_000_060_000, cpu: 22, sensors_info: PVE_SENSORS },
    ]))
    expect(visibleLoadCards(families, pveRows, false, emptyCounts)).toEqual([
      'cpu',
      'temperature',
      'fan',
      'power',
    ])

    const ctx = {
      rows: pveRows,
      hours: 1,
      load: getLoadChartPalette(false),
      series: getChartSeriesPalette(false),
      theme: getChartThemeColors(true),
    }

    const tempOpt = temperatureChartOption(ctx)
    expect(tempOpt.series.map((item) => item.name)).toEqual(['CPU Tctl', 'dGPU', 'NVMe 0'])

    const fanOpt = fanChartOption(ctx)
    expect(fanOpt.series.map((item) => item.name)).toEqual(['Fan 2', 'Fan 3'])
    const fanTip = fanOpt.tooltip.formatter([
      { dataIndex: 0, seriesName: 'Fan 2', value: 1804, color: '#06b6d4' },
    ])
    expect(fanTip).toContain('1,804 RPM')
    expect(fanTip).toContain('(11%)')

    const powerOpt = powerChartOption(ctx)
    expect(powerOpt.series.map((item) => item.name)).toEqual(['APU PPT', 'dGPU PPT'])
  })
})
