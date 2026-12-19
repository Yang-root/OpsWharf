// Node 24，只操作自行创建的临时目录，模拟两次读取同一版本后分别提交。
import {mkdtemp,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readJsonFile,writeJsonFile} from '../../apps/desktop/src/main/models/json-file.ts'
const dir=await mkdtemp(join(tmpdir(),'ops077-snapshot-'))
const file=join(dir,'example.json')
try {
  await writeJsonFile(file,{})
  const [a,b]=await Promise.all([readJsonFile(file,{}),readJsonFile(file,{})])
  a.orders=1
  b.inventory=1
  await Promise.all([writeJsonFile(file,a),writeJsonFile(file,b)])
  const result=await readJsonFile(file,{})
  console.log(JSON.stringify({submitted:['orders','inventory'],retained:Object.keys(result)}))
} finally {
  await unlink(file)
  await rmdir(dir)
}
