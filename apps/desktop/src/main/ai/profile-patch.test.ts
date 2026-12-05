import { describe, expect, it } from 'vitest'
import {
  profilePatchFile,
  STANDARD_PATCH_FILE,
  SUBAGENT_PATCH_FILE
} from './profile-patch'

describe('profilePatchFile', () => {
  it('默认使用标准 patch', () => {
    expect(profilePatchFile(false)).toBe(STANDARD_PATCH_FILE)
  })

  it('开启实验后使用子代理 patch', () => {
    expect(profilePatchFile(true)).toBe(SUBAGENT_PATCH_FILE)
  })
})
