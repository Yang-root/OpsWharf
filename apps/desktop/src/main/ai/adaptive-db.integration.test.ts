import { expect,it,vi } from 'vitest'
import {listMysqlColumns, runMysqlQuery} from '../connectors/mysql.connector'
import {listPostgresColumns, runPostgresQuery} from '../connectors/postgres.connector'
import {CopilotReadTurn} from '../../renderer/src/lib/copilot-read'
import {schemaRelations} from './copilot-schema'

vi.mock('../services/sql-objects.service',()=>({}))

it.skipIf(process.env.OPS_TEST_ADAPTIVE_DB!=='1').each(['MYSQL','POSTGRES'])('%s 用只读账号查目录并纠正未知列',async dialect=>{
  const key='OPS_TEST_'+dialect+'_'
  const mysql=dialect==='MYSQL'
  const target={host:'127.0.0.1',port:Number(process.env[key+'PORT']),database:process.env[key+'DATABASE']!,
    username:'ops_test',password:process.env[key+'PASSWORD']!}
  const columns=mysql?listMysqlColumns:listPostgresColumns
  const run=mysql?runMysqlQuery:runPostgresQuery
  const ns=mysql?'shop':'public'
  const turn=new CopilotReadTurn('m','session','查询订单信息','db','r1','tab','',false)
  turn.relations=schemaRelations(new Map([
    ['t_user',await columns(target,ns,'t_user')],
    ['t_ad_order',await columns(target,ns,'t_ad_order')]
  ]))
  expect(turn.relations).toEqual(['t_ad_order.user_id=t_user.id'])
  const bad="SELECT o.id FROM t_ad_order o JOIN t_user u ON o.user_id=u.id WHERE u.company='Alpine'"
  expect(turn.next(bad)).toBe('execute')
  const error=await run(target,bad).then(()=>'',e=>String(e))
  expect(turn.repair(error,bad),error).toBe(true)
  const fixed=bad.replace('u.company','u.company_name')
  expect(turn.next(fixed)).toBe('execute')
  expect((await run(target,fixed)).rows).toEqual([[77]])
  expect(turn.repair(error,fixed)).toBe(false)
},30000)
