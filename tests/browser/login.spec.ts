import {test,expect} from '@playwright/test'
for (const width of [360,1280]){
 test('entrada responsiva em '+width+' px',async({page})=>{
  await page.setViewportSize({width,height:800})
  await page.goto('/kanban/')
  await expect(page.getByRole('heading',{name:'Kanban de produção'})).toBeVisible()
  await expect(page.getByRole('img',{name:'EcoSimple'})).toBeVisible()
  await expect(page.getByRole('textbox',{name:'E-mail'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Entrar'})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
 })
}
