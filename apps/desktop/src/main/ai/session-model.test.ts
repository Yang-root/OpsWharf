import { describe, expect, it } from 'vitest'
import { modelValue, planModelAlignment } from './session-model'

const DESIRED = JSON.stringify(['deepseek-official', 'deepseek-flash'])
const TARGET = { provider: 'deepseek-official', model: 'deepseek-flash' }

describe('modelValue', () => {
  it('按 dsh 约定编码为 [provider, model]', () => {
    expect(modelValue('deepseek-official', 'deepseek-flash')).toBe(DESIRED)
  })
})

describe('planModelAlignment', () => {
  it('从 configOptions 提取当前模型并给出目标值', () => {
    const options = [
      { id: 'reasoning_effort', currentValue: '' },
      { id: 'model', type: 'select', currentValue: JSON.stringify(['deepseek-official', 'deepseek-v4-flash']) }
    ]
    expect(planModelAlignment(options, TARGET)).toEqual({
      current: JSON.stringify(['deepseek-official', 'deepseek-v4-flash']),
      desired: DESIRED
    })
  })

  it('自定义提供商作为目标时按新模型对齐', () => {
    const plan = planModelAlignment(
      [{ id: 'model', currentValue: DESIRED }],
      { provider: 'my-gateway', model: 'legacy-chat' }
    )
    expect(plan?.desired).toBe(JSON.stringify(['my-gateway', 'legacy-chat']))
  })

  it('模型一致时 current 等于 desired', () => {
    const plan = planModelAlignment([{ id: 'model', currentValue: DESIRED }], TARGET)
    expect(plan?.current).toBe(plan?.desired)
  })

  it('缺少 configOptions 时返回 null', () => {
    expect(planModelAlignment(undefined, TARGET)).toBeNull()
    expect(planModelAlignment(null, TARGET)).toBeNull()
    expect(planModelAlignment({}, TARGET)).toBeNull()
  })

  it('没有模型选项时返回 null', () => {
    expect(planModelAlignment([{ id: 'reasoning_effort', currentValue: '' }], TARGET)).toBeNull()
  })

  it('currentValue 不是字符串时返回 null', () => {
    expect(planModelAlignment([{ id: 'model', currentValue: 1 }], TARGET)).toBeNull()
    expect(planModelAlignment([{ id: 'model' }], TARGET)).toBeNull()
  })
})
