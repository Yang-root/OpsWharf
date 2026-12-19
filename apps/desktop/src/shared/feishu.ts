import type { AlertSeverity } from './api'

export interface FeishuOptions {
  enabled: boolean
  alert: boolean
  recovery: boolean
  inspection: boolean
  fault: boolean
  diagnosis: boolean
  independent: boolean
  minimum: AlertSeverity
}

export interface FeishuInput extends FeishuOptions {
  revision: string
  url?: string
  secret?: string
  muteMinutes?: number
}

export interface Delivery {
  id: string
  at: number
  kind: 'alert' | 'recovery' | 'inspection' | 'fault' | 'diagnosis' | 'test'
  status: 'unknown' | 'sent' | 'muted' | 'limited' | 'failed' | 'rejected' | 'cancelled'
  source: string
  reference: string
  independent: boolean
}

export interface FeishuState extends FeishuOptions {
  revision: string
  configured: boolean
  mutedUntil: number
  history: Delivery[]
  preview: string
}

export type FeishuResult = { ok: true; state: FeishuState } | { ok: false; error: string }
export interface FeishuApi {
  state(): Promise<FeishuResult>
  save(input: FeishuInput): Promise<FeishuResult>
  test(revision: string): Promise<FeishuResult>
  clear(revision: string): Promise<FeishuResult>
}
