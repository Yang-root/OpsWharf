export function ErrorNotice({ message }: { message: string }) {
  let summary = message
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|network error/i.test(message)) summary = '无法连接目标服务，请检查地址、端口、网络与服务状态后重试。'
  else if (/JSON.*(?:Expected|Unexpected|格式|合法)|Unexpected token|Expected property name/i.test(message)) summary = '输入内容不是有效的 JSON，请检查引号、逗号和括号后重试。'
  else if (/access denied|authentication failed|password authentication failed/i.test(message)) summary = '身份验证失败，请检查用户名、密码或账号权限。'
  else if (/timeout|timed out|超时/i.test(message)) summary = '操作超时，请缩小查询范围，或检查目标服务后重试。'
  else if (!/[\u3400-\u9fff]/.test(message) || message.length > 300) summary = '操作未完成，请检查输入与连接配置；具体原因可查看错误详情。'
  return <div className="min-w-0 text-[12px] leading-5"><p className="break-words">{summary}</p>{summary !== message && <details className="mt-1.5"><summary className="cursor-pointer">查看错误详情</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-current/20 p-2 font-mono text-[12px]">{message}</pre></details>}</div>
}
