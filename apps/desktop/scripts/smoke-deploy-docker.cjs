// 真实工具注册与部署服务，隔离 SSH、systemd 和包管理器。
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const cwd = join(__dirname, '..')
function run(file, args) {
  const result = spawnSync(file, args, { cwd, windowsHide: true, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}
run(process.platform === 'win32' ? 'python' : 'python3', ['-B', 'scripts/check-docker-init.py'])
run(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=3',
  'src/main/ai/mcp/registry.test.ts', 'src/main/ai/mcp/tool-contract.test.ts',
  'src/main/ai/cross-module.test.ts', 'src/main/connectors/docker.connector.test.ts',
  'src/main/services/docker-init.service.test.ts', 'src/main/services/deploy.service.test.ts',
  'src/main/ai/mcp/docker-tool.test.ts', 'src/main/services/deploy-probe.service.test.ts',
  'src/main/connectors/deployment-executor.test.ts', 'src/main/ai/mcp/task-restriction.test.ts'
])
console.log('PASS 106: Docker setup, approval, Compose, cancellation, verification and recovery')
