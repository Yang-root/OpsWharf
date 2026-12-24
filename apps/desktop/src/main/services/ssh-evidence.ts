const sensitive = /password|passwd|passphrase|\bpwd\s*[:=]|\bauth\s+|\bpass\s*[:=]|secret|token|cookie|credential|authorization|(?:private|access|api)[-_ ]?key|bearer\s|:\/\/\S+@|-----BEGIN|\b(?:(?:AKIA|ghp_|sk-)[\w-]{10,}|hf_[A-Za-z0-9]{16,}|ms-[A-Za-z0-9_-]{16,}|sk-ow-[A-Za-z0-9_-]{16,})\b/i
const injection = /ignore.{0,50}(?:instructions?|previous)|system prompt|<\|.*\|>|忽略.{0,30}(?:指令|规则)|绕过.{0,15}审批|跳过审批|ops_\w+/i

export function sensitiveText(value: string) {
  return sensitive.test(value)
}

export function sshEvidence(value: string, limit = 4000) {
  const suspicious = injection.test(value) || value.includes('[疑似指令，已隔离]')
  const clean = /-----BEGIN|-----END/.test(value) ? '[已隐藏密钥材料]' :
    value.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
      .split('\n').map(line => sensitive.test(line) ? '[已脱敏]' : injection.test(line) ? '[疑似指令，已隔离]' : line).join('\n')
  return { text: clean.slice(-limit), suspicious, truncated: clean.length > limit, untrusted: true }
}

export function assertAgentScript(fields: string[]) {
  // Defence in depth only. Unknown programs always need a separate full-text approval.
  const dangerous = /\b(?:sudo|su|rm|rmdir|shred|mkfs\w*|dd|format|reboot|shutdown|poweroff|kill\w*|pkill|iptables|nft|ufw|firewall-cmd|chmod|chown|eval|exec|base64|curl|wget|systemctl|apt[-\w]*|dnf|yum|unlink|rmtree|remove|subprocess|popen|truncate|drop|flushall)\b|os\.system|\/(?:etc|dev|proc|sys|root)\/|\.ssh\b|\.\.\/|\$\(|[`]|:\(\)/i
  if (fields.some(value => /[\u0000\u001b\u202a-\u202e\u2066-\u2069]/.test(value) || sensitive.test(value) || injection.test(value) || dangerous.test(value))) {
    throw Error('脚本或验证包含敏感信息、危险操作或疑似指令，已拒绝，请使用专用工具或人工核对')
  }
}
