/** 只统计本进程已受理的调用。满载立即拒绝，不排队重放。 */
export class AdmissionWindow {
  private readonly starts:number[]=[]
  constructor(readonly limit:number,private readonly windowMs=60000,private readonly clock=Date.now) {}
  take():boolean {
    const now=this.clock()
    while(this.starts.length && this.starts[0]<=now-this.windowMs) this.starts.shift()
    if(this.starts.length>=this.limit) return false
    this.starts.push(now)
    return true
  }
}

export class AgentToolGate {
  private reads=0
  private writing=false
  private readonly starts=new AdmissionWindow(90)

  enter(write:boolean):(()=>void)|string {
    if(write && this.writing) return '限流，已有写工具正在审批或执行，请等待原回执'
    if(!write && this.reads>=6) return '限流，只读工具并发达到 6 个'
    if(!this.starts.take()) return '限流，工具调用达到每分钟 90 次'
    if(write) this.writing=true
    else this.reads++
    let held=true
    return ()=>{
      if(!held) return
      held=false
      if(write) this.writing=false
      else this.reads--
    }
  }
}
