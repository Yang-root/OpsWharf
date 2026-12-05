import type { ConnectionType } from '../../shared/api'
import type { SqlDialect } from './sql-lexer'

/**
 * 连接类型到 SQL 方言的映射。
 * 非 SQL 连接（redis / ssh / mongodb）不会走到 SQL 守卫，按 MySQL 处理即可。
 */
export function dialectOf(type: ConnectionType | undefined): SqlDialect {
  if (type === 'postgres') return 'postgres'
  if (type === 'sqlite') return 'sqlite'
  return 'mysql'
}
