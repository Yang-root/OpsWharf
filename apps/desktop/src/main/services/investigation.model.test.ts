import { expect, it, vi } from 'vitest'
import type { ProbeKind } from '../../shared/incidents'
import { investigate, type Sample } from './investigation.model'

const input = { incidentId:'event', version:1, connectionId:'ssh', topologyId:'route', topologyRevision:'revision' }
const healthy = { values:{ memoryPercent:25, diskPercent:15, loadPerCpu:0.2 } }
const verify = async () => {}

it('主机未达到警戒值也检查拓扑容器，匹配结果明确限定范围', async () => {
  const read = vi.fn().mockResolvedValueOnce(healthy).mockResolvedValueOnce({values:{total:3,unhealthy:0}})
  const result = await investigate(input,true,'CPU',verify,read)
  expect(result.steps.map(s => s.kind)).toEqual(['host','docker'])
  expect(result.steps[1].reason).toContain('Compose')
  expect(result.steps[1].summary).toContain('拓扑匹配 3 个')
})

it('未匹配时报告缺口，不读取其他容器日志，不影响已指定依赖的检查', async () => {
  const read = vi.fn().mockResolvedValueOnce(healthy)
    .mockResolvedValueOnce({values:{total:0,unhealthy:0}})
    .mockResolvedValueOnce({values:{connectionPercent:15}})
  const result = await investigate({...input,databaseId:'db'},true,'CPU',verify,read)
  expect(result.steps.map(s => s.kind)).toEqual(['host','docker','capacity'])
  expect(result.steps[1].status).toBe('missing')
  expect(result.gaps.join()).toContain('Compose 标签')
  expect(result.hypotheses).toEqual([])
})

it('多项异常同时发生时先覆盖各指定资源，再按证据补查并在七步内停止', async () => {
  const samples: Partial<Record<ProbeKind, Sample>> = {
    host:{values:{...healthy.values,memoryPercent:95}},
    docker:{values:{total:1,unhealthy:1},containerId:'private-container'},
    capacity:{values:{connectionPercent:97}},
    redisClients:{values:{clients:14,blocked:2}},
    systemLog:{values:{lines:25,errors:2,timeouts:0}},
    containerLog:{values:{lines:10,errors:0,timeouts:3}},
    activity:{values:{longQueries:2}}
  }
  const read = vi.fn(async (kind: ProbeKind) => samples[kind]!)
  const check = vi.fn(verify)
  const result = await investigate({...input,databaseId:'db',redisId:'cache'},true,'慢',check,read)
  expect(result.steps.map(s => s.kind)).toEqual(['host','docker','capacity','redisClients','systemLog','containerLog','activity'])
  expect(result.steps.map(s => s.connectionId)).toEqual(['ssh','ssh','db','cache','ssh','ssh','db'])
  expect(result.stop).toBe('budget')
  expect(read).toHaveBeenCalledTimes(7)
  expect(check).toHaveBeenCalledTimes(7)
  expect(read).toHaveBeenCalledWith('containerLog','ssh','private-container')
  expect(JSON.stringify(result)).not.toContain('private-container')
})
