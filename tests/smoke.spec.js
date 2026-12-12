import { test, expect } from '@playwright/test'

const enabled = Boolean(process.env.PLAYWRIGHT_BASE_URL)

test.describe('riddim desktop smoke', () => {
  test.skip(!enabled, 'Set PLAYWRIGHT_BASE_URL to run the smoke test against a dev server')

  test('load, search, play, pause, next, theatre', async ({ page }) => {
    // The player can open Theatre Mode by itself when a track starts, so every
    // step that needs the player bar first puts the overlay away.
    const closeTheatre = async () => {
      const overlay = page.locator('.theatre')
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if ((await overlay.count()) === 0) return
        const closer = page.locator('.close-button').first()
        if (await closer.isVisible().catch(() => false)) await closer.click({ timeout: 2000 }).catch(() => {})
        else await page.keyboard.press('Escape')
        await page.waitForTimeout(300)
      }
      await expect(overlay).toHaveCount(0)
    }

    await page.goto('/')
    await expect(page.locator('body')).toBeVisible()

    const search = page.locator('input[type="search"], input[placeholder*="Search"]').first()
    await search.fill('Nines')
    await search.press('Enter')

    const firstResult = page.locator('.search-list .search-main').first()
    await expect(firstResult).toBeVisible({ timeout: 45_000 })
    await firstResult.click()

    const transport = page.locator('.transport').first()
    await expect(transport.locator('button[aria-label="Pause"]').first()).toBeVisible({ timeout: 30_000 })

    await closeTheatre()
    await transport.locator('button[aria-label="Pause"]').first().click()
    await expect(transport.locator('button[aria-label="Play"]').first()).toBeVisible()

    await closeTheatre()
    await transport.locator('button[aria-label="Next track"]').first().click()

    await closeTheatre()
    await transport.locator('button[aria-label="Open Theatre Mode"]').first().click()
    await expect(page.locator('.theatre')).toBeVisible({ timeout: 15_000 })

    await page.locator('.close-button').first().click()
    await expect(page.locator('.theatre')).toHaveCount(0)
  })
})
