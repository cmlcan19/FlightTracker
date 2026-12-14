import { expect, test } from '@playwright/test'
import { mockBackend } from './mock-api'

let pageErrors: string[] = []

test.beforeEach(async ({ page }) => {
  pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await mockBackend(page)
  await page.goto('/')
})

// Hiçbir senaryoda yakalanmamış JavaScript hatası olmamalı.
test.afterEach(() => {
  expect(pageErrors).toEqual([])
})

test('canlı harita uçak sayısını ve bölgeleri gösterir', async ({ page }) => {
  await expect(page.locator('#status .status-stats')).toContainText('3')
  await expect(page.locator('#status')).toContainText('güncel uçak')
  await expect(page.locator('.flight-region-picker')).toBeVisible()
  await expect(page.locator('.flight-region-pin').first()).toBeVisible()
})

test('uçak seçilince detay paneli, rota ve geçmiş açılır', async ({ page }) => {
  await page.locator('.flight-region-pin').first().click()
  const marker = page.locator('.leaflet-marker-pane svg').first()
  await expect(marker).toBeVisible()
  await marker.click({ force: true })

  const panel = page.locator('#flight-panel')
  await expect(panel).toBeVisible()
  await expect(page.locator('#flight-route')).toContainText('IST')
  await expect(page.locator('#flight-route')).toContainText('FRA')
  await expect(panel.locator('.panel-stats')).toContainText('11.000 m')
  await expect(page.locator('#session-select')).toBeVisible()

  await page.locator('#close-panel').click()
  await expect(panel).toBeHidden()
})

test('arama alanı uçakları süzer ve temizlenir', async ({ page }) => {
  await page.locator('#flight-search').fill('DLH')
  await expect(page.locator('#status .status-stats')).toContainText('1')
  await page.locator('#clear-search').click()
  await expect(page.locator('#flight-search')).toHaveValue('')
})

test('İstanbul görünümü rota kataloğunu yükleyip havalimanı filtrelerini gösterir', async ({ page }) => {
  const catalog = page.waitForResponse(response => /istanbul-routes/.test(response.url()))
  await page.locator('#scope-istanbul').click()
  await catalog
  await expect(page.locator('#scope-istanbul')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#hub-filters')).toBeVisible()
  await expect(page.locator('#hub-filters [data-hub="IST"]')).toContainText('IST')
})

test('arşiv sekmesi kayıtları getirir', async ({ page }) => {
  await page.locator('#tab-archive').click()
  await expect(page.locator('#archive-controls')).toBeVisible()
  await expect(page.locator('#scope-switch')).toBeHidden()

  await page.locator('#archive-load').click()
  await expect(page.locator('#status')).toContainText('gösterilen')
})

test('destek penceresi mesaj gönderip yanıtı gösterir', async ({ page }) => {
  await page.locator('#open-map-chat').click()
  const dialog = page.locator('#map-chat-dialog')
  await expect(dialog).toBeVisible()

  await page.locator('#map-chat-input').fill('Merhaba')
  await page.locator('#map-chat-form button[type=submit]').click()
  await expect(dialog.locator('.chat-reply')).toContainText('nasıl yardımcı')

  await page.locator('#close-map-chat').click()
  await expect(dialog).toBeHidden()
})
