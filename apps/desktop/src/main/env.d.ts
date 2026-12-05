/** electron-vite 的 `?nodeWorker` 虚拟模块：返回创建 worker 的工厂函数。 */
declare module '*?nodeWorker' {
  import type { Worker, WorkerOptions } from 'node:worker_threads'

  const createWorker: (options?: WorkerOptions) => Worker
  export default createWorker
}
