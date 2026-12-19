import { K8sGraphView } from './K8sGraphView'

/**
 * 仪表盘视图：K8s 多集群资源图谱面板。
 * 点击集群 / 服务器节点查看详情，支持拖拽、缩放、搜索、环境筛选与一键复位。
 */
export function DashboardView() {
  return <K8sGraphView />
}