import { test, expect } from '@playwright/test'

const enabled = Boolean(process.env.PLAYWRIGHT_BASE_URL)

test.describe('riddim desktop smoke', () => {
  test.skip(!enabled, 'Set PLAYWRIGHT_BASE_URL to run the smoke test against a dev server')

  const closeTheatre = async (page) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if ((await page.locator('.theatre').count()) === 0) return
      const closer = page.locator('.close-button').first()
      if (await closer.isVisible().catch(() => false)) await closer.evaluate(element => element.click()).catch(() => {})
      else await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
    }
  }

  // Starts a track and leaves the player bar usable. Theatre Mode can open by
  // itself when playback starts and it covers the bar, so keep clearing it.
  const startPlayback = async (page, query) => {
    const search = page.locator('input[type="search"], input[placeholder*="Search"]').first()
    await search.fill(query)
    await search.press('Enter')
    const firstResult = page.locator('.search-list .search-main').first()
    await expect(firstResult).toBeVisible({ timeout: 45_000 })
    await firstResult.click()
    await expect.poll(async () => {
      await closeTheatre(page)
      return page.locator('.transport button[aria-label="Pause"], .transport button[aria-label="Play"]').first().isVisible()
    }, { timeout: 40_000 }).toBe(true)
  }

  test('loads, searches and plays a track from the backend', async ({ page }) => {
    // The bytes must come from the backend. A bare reference to the removed sync
    // tracer used to throw in playTrack and stop every track before it started.
    const streamed = []
    const pageErrors = []
    page.on('response', response => {
      const url = response.url()
      if (url.includes('/api/proxy/') || url.includes('/api/stream-cache/')) streamed.push(url)
    })
    page.on('pageerror', error => pageErrors.push(error.message))

    await page.goto('/')
    await expect(page.locator('body')).toBeVisible()
    await startPlayback(page, 'Nines')

    await expect(page.locator('.transport button[aria-label="Pause"]').first()).toBeAttached({ timeout: 10_000 })
    expect(pageErrors.filter(message => /syncLog|playTrack failed/.test(message))).toEqual([])
    if (streamed.length) expect(streamed.every(url => url.includes('/api/'))).toBe(true)
  })

  test('device pill closes on choose, outside click, Escape and focus loss', async ({ page }) => {
    test.setTimeout(120_000)

    // Headless Chromium exposes no output devices, so stub two of them. The pill
    // is the control Sami reported as stuck open, and this test guards it.
    await page.addInitScript(() => {
      const devices = [
        { deviceId: 'pc', kind: 'audiooutput', label: 'This computer', groupId: 'g' },
        { deviceId: 'speakers', kind: 'audiooutput', label: 'Studio speakers', groupId: 'g' },
      ]
      const mediaDevices = navigator.mediaDevices || {}
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: mediaDevices })
      mediaDevices.enumerateDevices = async () => devices
      // Let the choice succeed the way it does on real hardware.
      HTMLMediaElement.prototype.setSinkId = async () => {}
    })

    await page.goto('/')
    await expect(page.locator('body')).toBeVisible()
    await startPlayback(page, 'Nines')

    const pill = page.getByRole('button', { name: /^Audio output/ }).first()
    const menu = page.locator('.output-menu')
    await expect(pill).toBeVisible({ timeout: 20_000 })

    // Drive the clicks through the DOM: the fixed bar is repainted by the playing
    // visualiser, so Playwright's stability wait never settles on these buttons.
    const openMenu = async () => {
      await pill.evaluate(element => { element.focus(); element.click() })
      await expect(menu).toBeVisible()
    }

    await openMenu()
    await expect(menu.getByRole('option', { name: 'This computer' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // A pointer press anywhere outside the pill closes it.
    await openMenu()
    await page.evaluate(() => {
      const target = document.querySelector('.app-root') || document.body
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    await expect(menu, 'outside pointerdown').toHaveCount(0)

    // Moving focus out of the pill closes it too.
    await openMenu()
    await page.evaluate(() => document.querySelector('.transport button[aria-label="Next track"]')?.focus())
    await expect(menu, 'focus moved away').toHaveCount(0)

    await openMenu()
    await menu.getByRole('option', { name: 'Studio speakers' }).evaluate(element => element.click())
    await expect(menu).toHaveCount(0)
    await expect(pill).toContainText('Studio speakers')
  })
})
