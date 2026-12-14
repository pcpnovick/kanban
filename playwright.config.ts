import {defineConfig} from '@playwright/test'
const port=Number(process.env.PLAYWRIGHT_PORT??5173)
const origin=`http://127.0.0.1:${port}`
export default defineConfig({
 testDir:'./tests/browser',
 use:{baseURL:origin,channel:process.env.PLAYWRIGHT_CHANNEL||undefined},
 webServer:{command:`node node_modules/vite/bin/vite.js build --outDir node_modules/.playwright-dist && node node_modules/vite/bin/vite.js preview --outDir node_modules/.playwright-dist --host 127.0.0.1 --port ${port} --strictPort`,
  url:origin+'/kanban/',timeout:120000,
  env:{VITE_SUPABASE_URL:'http://127.0.0.1:54398',VITE_SUPABASE_PUBLISHABLE_KEY:'local-synthetic-key'}},
})
