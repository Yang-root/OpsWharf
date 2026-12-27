import { app } from 'electron'
import { join } from 'node:path'
import type { ProjectReport } from '../../shared/contracts/project-release'
import { readJsonFile,writeJsonFile } from './json-file'

const path = () => join(app.getPath('userData'),'project-releases.json')
let writes = Promise.resolve()
async function read() {
  const rows = await readJsonFile<ProjectReport[]>(path(),[])
  if (!Array.isArray(rows) || !rows.every(r => r?.runId && r.spec && Array.isArray(r.steps))) {
    throw Error('项目发布历史不可读，请人工核对')
  }
  return rows
}
function update(change:(rows:ProjectReport[])=>ProjectReport[]) {
  const next = writes.catch(()=>{}).then(async()=>{
    const rows = await read()
    const result = change(rows)
    if (result !== rows) await writeJsonFile(path(),result)
  })
  writes = next
  return next
}
let startup:Promise<void>|undefined
export function initializeProjects() {
  return startup ??= update(rows=>{
    if (!rows.some(r=>r.status==='running')) return rows
    return rows.map(r=>r.status!=='running' ? r : {...r,status:'manual_takeover',finishedAt:Date.now(),
      summary:'上次运行中断，请核对现场，未自动重试',
      steps:r.steps.map(s=>s.status==='running'?{...s,status:'failed',evidence:'运行中断'}:s)})
  })
}
export async function projectHistory() {
  await initializeProjects()
  await writes
  return read()
}
export async function saveProject(report:ProjectReport) {
  await initializeProjects()
  const copy = structuredClone(report)
  return update(rows=>[copy,...rows.filter(r=>r.runId!==copy.runId)]
    .sort((a,b)=>b.startedAt-a.startedAt).filter((row,index)=>index<200 || row.status==='running'))
}
