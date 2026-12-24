import { describe, expect, it } from 'vitest'
import {
  assessLlmProbe,
  assertEndpointMode,
  assertImage,
  DEFAULT_LLM_IMAGES,
  llmSpecHash,
  validatePlanInput,
  validateProbeParams,
  type ProbeFacts
} from './llm-deploy.model'

function healthyFacts(overrides: Partial<ProbeFacts> = {}): ProbeFacts {
  return {
    host: {
      os: 'ubuntu',
      version: '22.04',
      arch: 'x86_64',
      kernel: '6.8.0',
      cpuCount: 8,
      memoryAvailableKiB: 16_000_000,
      homeWritable: true,
      pythonVersion: '3.10.12'
    },
    docker: {
      cliInstalled: true,
      daemonVersion: '27.4.0',
      nvidiaRuntime: true
    },
    gpu: {
      count: 2,
      devices: [
        { index: 0, name: 'NVIDIA A10', driverVersion: '550.54', memoryTotalMiB: 24576, memoryFreeMiB: 22000 },
        { index: 1, name: 'NVIDIA A10', driverVersion: '550.54', memoryTotalMiB: 24576, memoryFreeMiB: 22000 }
      ]
    },
    toolkit: { installed: true, cdiConfigured: true },
    disk: { path: '/home/ops/.opswharf-llm', freeKiB: 100 * 1_048_576, writable: true },
    port: { port: 8000, state: 'not_listening' },
    network: { checked: true, endpoint: 'https://huggingface.co', reachable: true },
    offlineDir: { checked: false, path: null, exists: null, valid: null, reason: null },
    ...overrides
  }
}

describe('117 大模型纯模型校验与支持矩阵', () => {
  it('默认固定镜像标签与自定义镜像规则（禁 :latest、无标签、凭据）', () => {
    expect(assertImage(undefined, 'ollama')).toEqual({ image: DEFAULT_LLM_IMAGES.ollama, customImage: false })
    expect(assertImage(undefined, 'vllm')).toEqual({ image: DEFAULT_LLM_IMAGES.vllm, customImage: false })
    expect(assertImage('registry.internal/llm/vllm:v0.7.4', 'vllm')).toEqual({
      image: 'registry.internal/llm/vllm:v0.7.4',
      customImage: true
    })
    expect(() => assertImage('vllm/vllm-openai:latest', 'vllm')).toThrow(':latest')
    expect(() => assertImage('vllm/vllm-openai', 'vllm')).toThrow('固定版本标签')
    expect(() => assertImage('user:pass@registry.test/vllm:v1', 'vllm')).toThrow('镜像地址无效')
  })

  it('一期全面禁止 0.0.0.0 与 direct 模式，Ollama 禁止 servedModelName，超时上限 720 秒', () => {
    const base = {
      connectionId: 'ssh-1',
      serviceName: 'qwen-local',
      framework: 'ollama',
      model: 'qwen2.5:7b',
      modelSource: 'ollama',
      port: 11434
    }
    expect(validatePlanInput(base).bindHost).toBe('127.0.0.1')
    expect(() => validatePlanInput({ ...base, bindHost: '0.0.0.0' })).toThrow('127.0.0.1')
    expect(() =>
      validatePlanInput({ ...base, framework: 'vllm', modelSource: 'huggingface', port: 8000, bindHost: '0.0.0.0' })
    ).toThrow('127.0.0.1')
    expect(() => assertEndpointMode('direct')).toThrow('tunnel')
    expect(() => validatePlanInput({ ...base, servedModelName: 'alias' })).toThrow('servedModelName')
    expect(() => validatePlanInput({ ...base, startupTimeoutSec: 59 })).toThrow('720')
    expect(() => validatePlanInput({ ...base, startupTimeoutSec: 721 })).toThrow('720')
    expect(() => validatePlanInput({ ...base, startupTimeoutSec: 1800 })).toThrow('720')
    expect(validatePlanInput({ ...base, startupTimeoutSec: 720 }).startupTimeoutSec).toBe(720)
  })

  it('预检矩阵：不要求 Compose v2+；vLLM 无 GPU 或多卡超限硬阻断；Ollama 支持 CPU/auto 回落', () => {
    const vllmParams = validateProbeParams({
      connectionId: 'ssh-1',
      framework: 'vllm',
      port: 8000,
      modelSource: 'huggingface',
      tensorParallelSize: 2
    })
    const okRes = assessLlmProbe(healthyFacts(), vllmParams)
    expect(okRes.blockers).toEqual([])
    expect(okRes.resolvedAccelerator).toBe('gpu')

    // vLLM 无 GPU 明确阻断
    const noGpu = assessLlmProbe(
      healthyFacts({ gpu: { count: 0, devices: [] }, toolkit: { installed: false, cdiConfigured: false } }),
      vllmParams
    )
    expect(noGpu.blockers.some((b) => b.includes('vLLM 仅支持 NVIDIA GPU'))).toBe(true)

    // 多卡 tensorParallelSize > 实测 GPU 数量硬阻断
    const overTp = assessLlmProbe(
      healthyFacts(),
      validateProbeParams({ connectionId: 'ssh-1', framework: 'vllm', tensorParallelSize: 4 })
    )
    expect(overTp.blockers.some((b) => b.includes('tensorParallelSize=4') && b.includes('2 张'))).toBe(true)

    // 缺少 nvidia-container-toolkit 阻断
    const noToolkit = assessLlmProbe(
      healthyFacts({ toolkit: { installed: false, cdiConfigured: false } }),
      vllmParams
    )
    expect(noToolkit.blockers.some((b) => b.includes('nvidia-container-toolkit'))).toBe(true)

    // Ollama auto 无 GPU 自动回落 CPU 并给出提示，不阻断
    const ollamaAuto = assessLlmProbe(
      healthyFacts({
        gpu: { count: 0, devices: [] },
        toolkit: { installed: false, cdiConfigured: false },
        port: { port: 11434, state: 'not_listening' }
      }),
      validateProbeParams({ connectionId: 'ssh-1', framework: 'ollama', accelerator: 'auto' })
    )
    expect(ollamaAuto.blockers).toEqual([])
    expect(ollamaAuto.resolvedAccelerator).toBe('cpu')
    expect(ollamaAuto.warnings.some((w) => w.includes('CPU'))).toBe(true)
  })

  it('磁盘、端口、离线目录、网络阻断与 specHash 确定性', () => {
    const blocked = assessLlmProbe(
      healthyFacts({
        disk: { path: '/home/ops/.opswharf-llm', freeKiB: 1024, writable: true },
        port: { port: 8000, state: 'listening' },
        offlineDir: { checked: true, path: '/data/m', exists: true, valid: false, reason: '缺少 config.json' }
      }),
      validateProbeParams({
        connectionId: 'ssh-1',
        framework: 'vllm',
        modelSource: 'offline',
        offlineModelDir: '/data/m',
        minDiskGiB: 20
      })
    )
    expect(blocked.blockers.length).toBeGreaterThanOrEqual(3)

    const spec = {
      serviceName: 's1',
      framework: 'vllm' as const,
      accelerator: 'gpu' as const,
      image: DEFAULT_LLM_IMAGES.vllm,
      customImage: false,
      model: 'Qwen/Qwen2.5-7B-Instruct',
      servedModelName: 'qwen',
      modelSource: 'huggingface' as const,
      modelCacheRoot: '$HOME/.opswharf-llm',
      port: 8000,
      bindHost: '127.0.0.1' as const,
      params: { tensorParallelSize: 1, shmSizeGiB: 2 },
      startupTimeoutSec: 300
    }
    expect(llmSpecHash(spec, 'rev-a')).toBe(llmSpecHash(spec, 'rev-a'))
    expect(llmSpecHash(spec, 'rev-a')).not.toBe(llmSpecHash(spec, 'rev-b'))
  })

  it('modelCacheRoot 严格限定在 $HOME 内，probe 前置阻断非法 hostTokenFile', () => {
    expect(() =>
      validateProbeParams({ connectionId: 'ssh-1', framework: 'ollama', modelCacheRoot: '/tmp/llm-cache' })
    ).toThrow('$HOME')
    expect(() =>
      validateProbeParams({ connectionId: 'ssh-1', framework: 'ollama', modelCacheRoot: '/var/lib/llm' })
    ).toThrow('$HOME')
    expect(
      validateProbeParams({ connectionId: 'ssh-1', framework: 'ollama', modelCacheRoot: '$HOME/.opswharf-llm' }).modelCacheRoot
    ).toBe('$HOME/.opswharf-llm')

    const tokenBad = assessLlmProbe(
      healthyFacts({
        tokenFile: { checked: true, path: '/home/ops/.hf_token', valid: false, reason: 'Token 文件校验失败（token_mode）' }
      }),
      validateProbeParams({
        connectionId: 'ssh-1',
        framework: 'vllm',
        modelSource: 'huggingface',
        hostTokenFile: '~/.hf_token'
      })
    )
    expect(tokenBad.blockers.some((b) => b.includes('token_mode'))).toBe(true)

    // Ollama 私有权重不支持传入 hostTokenFile（无论 huggingface 或 modelscope）
    expect(() =>
      validatePlanInput({
        connectionId: 'ssh-1',
        serviceName: 'ollama-priv',
        framework: 'ollama',
        model: 'Qwen/Qwen2.5-7B-GGUF',
        modelSource: 'modelscope',
        port: 11434,
        hostTokenFile: '~/.ms_token'
      })
    ).toThrow('Ollama 私有权重不支持传入 hostTokenFile')
    expect(() =>
      validatePlanInput({
        connectionId: 'ssh-1',
        serviceName: 'ollama-priv-hf',
        framework: 'ollama',
        model: 'Qwen/Qwen2.5-7B-GGUF',
        modelSource: 'huggingface',
        port: 11434,
        hostTokenFile: '~/.hf_token'
      })
    ).toThrow('Ollama 私有权重不支持传入 hostTokenFile')
  })
})
