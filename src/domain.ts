export const stages = ['PCP', 'SEPARAÇÃO', 'ENGRUPAGEM', 'PUXAR', 'PRODUÇÃO', 'SALA DE PANO', 'ACABAMENTO EXTERNO', 'REVISÃO', 'EXPEDIÇÃO'] as const
export type Stage = typeof stages[number]
export const roles = ['ADMINISTRADOR', 'PCP', 'SUPERVISOR', 'OPERADOR', 'CONSULTA'] as const
export type Role = typeof roles[number]
export type Profile = {id: string; full_name: string; role: Role; active: boolean}
export type Permission = {stage: Stage; can_view: boolean; can_start: boolean; can_move: boolean}
export type Order = {
  id: string; op_number: string; pedido: string; cliente: string; artigo: string
  artigo_descricao: string; sit: string; cor: string; tear: string; metros: number
  delivery_date: string; original_delivery_date: string; completion_deadline: string | null
  current_stage: Stage; operational_status: string; finishing_type: 'COM' | 'SEM' | null
  has_rework: boolean; rework_count: number; priority: string; created_at: string
  entered_at: string; completed_at: string | null; version: number
  responsible_name: string | null; observation_count: number
}
export const metres = (value: number) => new Intl.NumberFormat('pt-BR', {maximumFractionDigits: 3}).format(value)
export const day = (value?: string | null) => value ? value.slice(0, 10).split('-').reverse().join('/') : '—'
export const time = (value?: string | null) => value ? new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium'
}).format(new Date(value)) : '—'
export const saoPauloToday = () => new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/Sao_Paulo'}).format()
export function deadline(order: Order, near: number, today = saoPauloToday()) {
  if (order.completed_at) {
    const completed = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo'}).format(new Date(order.completed_at))
    return completed > (order.completion_deadline || order.delivery_date)
      ? {className:'late', label:'Concluída com atraso'} : {className:'done', label:'Concluída no prazo'}
  }
  const days = (Date.parse(order.delivery_date) - Date.parse(today)) / 86_400_000
  if (days < 0) return {className:'late', label:'Atrasada'}
  if (days <= near) return {className:'near', label:'Prazo próximo'}
  return {className:'ontime', label:'No prazo'}
}
export function nextStage(order: Order): Stage | undefined {
  if (order.current_stage === 'SALA DE PANO') {
    if (order.finishing_type === 'COM') return 'ACABAMENTO EXTERNO'
    if (order.finishing_type === 'SEM') return 'EXPEDIÇÃO'
    return
  }
  return stages[stages.indexOf(order.current_stage) + 1]
}
export const message = (error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
