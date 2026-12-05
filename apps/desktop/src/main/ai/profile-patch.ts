/** 标准 patch：全部子代理行禁用。 */
export const STANDARD_PATCH_FILE = 'cordis.patch.yml'
/** 实验 patch：仅启用同进程 spawn 子代理，并限制深度与并发。 */
export const SUBAGENT_PATCH_FILE = 'cordis.subagent.patch.yml'

/** 按治理策略选择下发的 patch 文件。 */
export function profilePatchFile(subagentEnabled: boolean): string {
  return subagentEnabled ? SUBAGENT_PATCH_FILE : STANDARD_PATCH_FILE
}
