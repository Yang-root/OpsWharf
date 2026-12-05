export type SqlDialect = 'mysql' | 'postgres' | 'sqlite'

/** 按方言引用标识符，内部引号双写转义。SQLite 与 PostgreSQL 一致使用双引号。 */
export function quoteIdentifier(name: string, dialect: SqlDialect): string {
  if (dialect === 'postgres' || dialect === 'sqlite') {
    return `"${name.replace(/"/g, '""')}"`
  }
  return `\`${name.replace(/`/g, '``')}\``
}

export function buildSelectSql(namespace: string, table: string, dialect: SqlDialect): string {
  return `SELECT *\nFROM ${quoteIdentifier(namespace, dialect)}.${quoteIdentifier(table, dialect)}\nLIMIT 100;`
}

export function namespaceLabel(dialect: SqlDialect): string {
  return dialect === 'postgres' ? 'Schema' : '数据库'
}
