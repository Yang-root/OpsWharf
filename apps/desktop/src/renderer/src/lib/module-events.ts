import { apply, snapshot } from '../components/settings/PreferenceBackup'
import { parsePreferences, preferenceFile } from '../../../shared/preferences'
import { notify } from './feedback'

export function subscribeModuleEvents() {
  const stop = window.api.app.onPreferences?.(({change,expiresAt}) => {
    if (change) {
      const current = snapshot()
      const expected = parsePreferences(preferenceFile(change.before))
      if (Date.now() >= expiresAt || Object.entries(expected).some(([key,v]) => current[key as keyof typeof current] !== v)) {
        throw Error('偏好已变化')
      }
      apply(parsePreferences(preferenceFile(change.after)))
    }
    return snapshot()
  })
  const reminded = new Set<string>()
  let mounted = true
  async function remind() {
    if (!window.api.handover?.notes) return
    const notes = await window.api.handover.notes().catch(() => [])
    if (!mounted) return
    const due = notes.filter(n => !n.confirmedAt && n.dueAt && Date.parse(n.dueAt) <= Date.now() && !reminded.has(n.revision))
    if (due.length) {
      due.forEach(n => reminded.add(n.revision))
      notify('有 ' + due.length + ' 项交接待办已到期，请到交接班查看','info')
    }
  }
  void remind()
  const timer = setInterval(remind,60000)
  return () => {mounted = false;clearInterval(timer);stop?.()}
}
