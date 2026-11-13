import { createClient } from '@supabase/supabase-js'
const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
export const db = url && key ? createClient(url, key) : null
export async function rpc<T>(name: string, args: Record<string, unknown> = {}) {
  if (!db) throw new Error('Configure a conexão com o Supabase.')
  const {data, error} = await db.rpc(name, args)
  if (error) throw error
  return data as T
}
