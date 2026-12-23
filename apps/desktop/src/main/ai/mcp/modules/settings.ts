import { parsePreferences, preferenceFile, defaultPreferences } from '../../../../shared/preferences'
import { normalizeModels } from '../../model-settings'
import { restorePreferences, backupPreferences, preferenceRequest } from '../../../services/preferences.service'
import { requireValid, verified, visible, hash, type Capability } from './contract'

async function models() {
  const {aiModelSettingsService} = await import('../../../services/ai-model-settings.service')
  const {active,providers} = await aiModelSettingsService.getView()
  return {active:active && {providerId:visible(active.providerId),modelId:visible(active.modelId)},providers:providers.map(p => ({
    providerId:visible(p.providerId),label:visible(p.label),configured:p.key.configured,revision:p.updatedAt,
    models:p.models.map(m => ({modelId:visible(m.id),input:m.input,contextWindow:m.contextWindow,maxTokens:m.maxTokens}))
  }))}
}

export const settings:Capability[] = [
  {page:'settings',admin:true,action:'settings.preferences',params:'',description:'读取外观、编辑器、布局与用量提醒偏好',read:async () => preferenceRequest()},
  ...(['save','reset','backup'] as const).map((key):Capability => ({
    page:'settings',admin:true,action:'settings.'+key,
    params:key === 'save' ? 'theme? accent? terminalTheme? editorFontSize? editorWrap? aiWidth? sidebarWidth? aiCollapsed? warn?' : '',
    description:key === 'reset' ? '恢复全部偏好默认值，含收起 AI 面板，不改变连接或密钥' :
      key === 'backup' ? '备份偏好到本机新 JSON 文件，原设置页面可恢复' :
      '修改偏好。theme light/dark/system，accent indigo/blue/teal/emerald/violet/rose/orange，terminalTheme black/follow，字号 12–15，AI 宽度 320–760，侧栏 200–360，warn 70/80/90/off，开关传布尔值',
    prepare:async (p,ctx) => {
      const before = await preferenceRequest()
      if (key === 'backup') return {before,after:{format:'opswharf.preferences',version:2},commit:async () => {
        requireValid(await backupPreferences(before,ctx.check))
        return verified({backedUp:true})
      }}
      if (key === 'save') requireValid(Object.keys(p).length)
      const after = key === 'reset' ? defaultPreferences : parsePreferences(preferenceFile({...before,...p,
        warn:p.warn === 'off' ? null : p.warn === undefined ? before.warn : Number(p.warn) as 70|80|90}))
      return {before,after,commit:async () => {
        const actual = await preferenceRequest({before,after})
        requireValid(hash(actual) === hash(after))
        return verified(actual)
      }}
    }
  })),
  {page:'settings',admin:true,action:'settings.restore',params:'',description:'审批后在本地选取备份并核对内容，二次确认后恢复偏好',
    prepare:async (_,ctx) => {
      const before = await preferenceRequest()
      return {before,after:{source:'本机偏好备份，仅限外观、编辑器、布局和提醒'},commit:async () =>
        verified(await restorePreferences(before,ctx.check))}
    }},
  {page:'settings',admin:true,action:'settings.modelLimits',params:'providerId modelId contextWindow maxTokens',
    description:'调整已有模型的上下文和输出上限（整数）。不更改地址、密钥或输入能力，当前提供商将在空闲后重启生效',
    prepare:async (p,ctx) => {
      const provider = (await models()).providers.find(v => v.providerId === p.providerId)
      const model = provider?.models.find(m => m.modelId === p.modelId)
      requireValid(provider && model && p.maxTokens <= p.contextWindow)
      normalizeModels([{id:p.modelId,input:model.input,contextWindow:p.contextWindow,maxTokens:p.maxTokens}])
      const after = {providerId:p.providerId,modelId:p.modelId,contextWindow:p.contextWindow,maxTokens:p.maxTokens}
      return {before:{...model,revision:provider.revision},after,env:'prod',commit:async () => {
        const {aiModelSettingsService} = await import('../../../services/ai-model-settings.service')
        await aiModelSettingsService.updateLimits(after,provider.revision,ctx.check)
        const actual = (await models()).providers.find(v => v.providerId === p.providerId)?.models.find(m => m.modelId === p.modelId)
        requireValid(actual?.contextWindow === p.contextWindow && actual.maxTokens === p.maxTokens)
        return verified(after)
      }}
    }},
  {page:'settings',admin:true,action:'settings.models',params:'',description:'列出当前模型、已配置提供商与模型编号，不读取密钥或地址到对话',read:models},
  {page:'settings',admin:true,action:'settings.activate',params:'providerId modelId',
    description:'切换到本机已有密钥的模型。当前对话执行结束后停止引擎，下次启动使用新配置。后续请求将发往所选提供商',
    prepare:async (p,ctx) => {
      const before = await models()
      const provider = before.providers.find(v => v.providerId === p.providerId)
      requireValid(provider?.configured && provider.models.some(m => m.modelId === p.modelId),'请先在设置页安全配置模型和密钥')
      const after = {providerId:p.providerId,modelId:p.modelId}
      return {before,after,env:'prod',commit:async () => {
        const {aiModelSettingsService} = await import('../../../services/ai-model-settings.service')
        await aiModelSettingsService.activate(after,{revision:provider.revision,check:ctx.check})
        const actual = (await models()).active
        requireValid(hash(actual) === hash(after))
        return verified({active:actual,effective:'next_start'})
      }}
    }}
]
