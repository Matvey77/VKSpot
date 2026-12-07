import { expect, test } from '@playwright/test'
import { getAppState, importSyntheticCollection, updateAppSettings } from './mocks'
import { openLibrary } from './navigation'
import { setWindowContentSize, withTestApp } from './support'

test('inspector triage, hotkeys, bulk auto-pruning, review sub-filters and diff badges speed up review', async () => {
  await withTestApp('vkspot-speedup-', async ({ app }) => {
    const page = await app.firstWindow()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const imported = await importSyntheticCollection(page, {
      name: 'Speedup fixture',
      origin: 'Synthetic',
      tracks: [
        { artist: 'FACE & madk1d', title: 'ПОХУЙ', duration: 159 },
        {
          artist: 'WHYK3NNY, FRIENDLY THUG 52NGG',
          title: 'All My Members CEO (MASH)',
          duration: 118,
        },
        { artist: 'Britney Spears', title: 'i wanna go [NOYSE remix]', duration: 203 },
        { artist: 'SEREBRO', title: 'Угар', duration: 221 },
        { artist: 'Unknown Artist', title: 'Obscure Track', duration: 180 },
      ],
    })
    await page.evaluate(
      async ({ collectionId, rows }) => {
        const candidatesByIndex = [
          [
            {
              uri: 'spotify:track:' + '1'.repeat(22),
              url: 'https://open.spotify.com/track/' + '1'.repeat(22),
              title: 'ПОХУЙ',
              artists: ['FACE', 'madk1d'],
              duration: 166,
              album: 'Single',
            },
          ],
          [
            {
              uri: 'spotify:track:' + '2'.repeat(22),
              url: 'https://open.spotify.com/track/' + '2'.repeat(22),
              title: 'All My Members CEO',
              artists: ['FRIENDLY THUG 52 NGG'],
              duration: 151,
              album: 'Album',
            },
          ],
          [
            {
              uri: 'spotify:track:' + '3'.repeat(22),
              url: 'https://open.spotify.com/track/' + '3'.repeat(22),
              title: 'I Wanna Go',
              artists: ['Britney Spears'],
              duration: 210,
              album: 'Femme Fatale',
            },
          ],
          [
            {
              uri: 'spotify:track:' + '4'.repeat(22),
              url: 'https://open.spotify.com/track/' + '4'.repeat(22),
              title: 'Угар',
              artists: ['SEREBRO', 'DJ M.E.G.'],
              duration: 221,
              album: 'Single',
            },
          ],
          [
            {
              uri: 'spotify:track:' + '5'.repeat(22),
              url: 'https://open.spotify.com/track/' + '5'.repeat(22),
              title: 'Completely Different Song',
              artists: ['Another Person'],
              duration: 240,
              album: 'Other',
            },
          ],
        ]
        for (const [index, row] of rows.entries()) {
          const patched = await window.vkspot.patchRows(collectionId, [row.id], {
            searchedQuery: `${row.working.artist} ${row.working.title}`,
            candidates: candidatesByIndex[index],
          })
          if (!patched.ok) throw new Error(patched.error)
        }
      },
      { collectionId: imported.id, rows: imported.rows },
    )

    await openLibrary(page)

    // 1. Sub-filters appear progressively only when 'review' is selected
    await expect(page.getByRole('group', { name: 'Причина проверки' })).toHaveCount(0)
    await page
      .getByRole('combobox', { name: 'Результат поиска', exact: true })
      .selectOption('review')
    const subfilters = page.getByRole('group', { name: 'Причина проверки' })
    await expect(subfilters).toBeVisible()
    await expect(subfilters.getByRole('button', { name: /^Почти совпадают/ })).toContainText('1')
    await expect(subfilters.getByRole('button', { name: /^Ремиксы и версии/ })).toContainText('2')
    await expect(subfilters.getByRole('button', { name: /^Другой артист/ })).toContainText('1')
    await expect(subfilters.getByRole('button', { name: /^Непохожие/ })).toContainText('1')

    // Filter to Ремиксы и версии -> rows 2 and 3
    await subfilters.getByRole('button', { name: /^Ремиксы и версии/ }).click()
    await expect(page.getByRole('row')).toHaveCount(3) // header + 2 rows

    // Reset back to All review
    await subfilters.getByRole('button', { name: /^Все/ }).click()
    await expect(page.getByRole('row')).toHaveCount(6)

    // 2. OR search & exclusion + inline clear button preserving filters
    await page.getByLabel('Найти запись', { exact: true }).fill('MASH | remix')
    await expect(page.getByRole('row')).toHaveCount(3) // rows 2 and 3
    await page.getByLabel('Найти запись', { exact: true }).fill('MASH | remix -NOYSE')
    await expect(page.getByRole('row')).toHaveCount(2) // row 2 only
    await page.getByRole('button', { name: 'Очистить поиск', exact: true }).click()
    await expect(page.getByLabel('Найти запись', { exact: true })).toHaveValue('')
    await expect(page.getByRole('combobox', { name: 'Результат поиска', exact: true })).toHaveValue(
      'review',
    )

    // 3. Visual sort + footer notice & reset
    await page.getByLabel('Сортировка списка', { exact: true }).selectOption('artist')
    await expect(page.locator('.collection-footer')).toContainText('порядок VK сохранён')
    await expect(page.getByRole('row').nth(1)).toContainText('Britney Spears')
    await page.locator('.collection-footer').getByRole('button', { name: 'Вернуть' }).click()
    await expect(page.getByLabel('Сортировка списка', { exact: true })).toHaveValue('vk')

    // 4. Filter to unresolved for triage flow
    await page.getByLabel('Решение о переносе', { exact: true }).selectOption('unresolved')

    // Mode separation: clicking a row opens inspector without showing bulk bar
    await page.getByRole('row', { name: 'Запись 1: ПОХУЙ', exact: true }).click()
    const inspector = page.locator('.inspector')
    await expect(inspector).toBeVisible()
    await expect(page.locator('.selection-bar')).toHaveCount(0)

    // Diff badges are rendered in candidate card and VK original card shows VK brand icon
    await expect(inspector.locator('.candidate-evidence')).toContainText('Исполнитель ✓')
    await expect(inspector.locator('.candidate-evidence')).toContainText('Название ✓')
    await expect(inspector.locator('.candidate-evidence')).toContainText('Время +7с')
    await expect(
      inspector.locator('.inspector-column-vk h3').first().locator('[data-brand="vk"]'),
    ).toBeVisible()

    // Shortcuts cheat sheet and inline badges are visible by default with active toggle state
    const shortcutsToggle = inspector.getByRole('button', { name: 'Горячие клавиши', exact: true })
    const shortcutsBar = inspector.getByRole('region', { name: 'Горячие клавиши разбора' })
    await expect(shortcutsToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(shortcutsBar).toBeVisible()
    await expect(shortcutsBar).toContainText('Q')
    await expect(shortcutsBar).toContainText('W')
    await expect(shortcutsBar).toContainText('E')
    await expect(inspector.locator('.inspector-decisions .hotkey-hint').first()).toBeVisible()

    // Toggling off hides both shortcuts bar and inline keycap hints and clears active state
    await shortcutsToggle.click()
    await expect(shortcutsToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(shortcutsBar).toHaveCount(0)
    await expect(inspector.locator('.inspector-decisions .hotkey-hint').first()).toBeHidden()

    // Toggling back on restores active state and hints
    await shortcutsToggle.click()
    await expect(shortcutsToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(shortcutsBar).toBeVisible()
    await expect(inspector.locator('.inspector-decisions .hotkey-hint').first()).toBeVisible()

    // Ensure hotkeys do NOT fire while typing in Working Copy input
    await inspector.getByLabel('Заметка', { exact: true }).fill('q')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №1')
    await inspector.getByLabel('Заметка', { exact: true }).fill('')
    await inspector.locator('.inspector-track-heading h2').focus()

    // Digit1 chooses candidate #1 and auto-advances to Запись №2
    await page.keyboard.press('Digit1')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №2')

    // KeyJ / ArrowDown navigates live and updates inspector, KeyK navigates back
    await page.keyboard.press('KeyJ')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №3')
    await page.keyboard.press('KeyK')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №2')

    // Turn off auto-advance: applying local decision via KeyQ leaves inspector on Запись №2 even though it left 'unresolved',
    // and clicking 'Следующая запись' moves to Запись №3 (not back to row 1!)
    await inspector.getByLabel('Автопереход к следующей записи', { exact: true }).uncheck()
    await page.keyboard.press('KeyQ')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №2')
    await expect(inspector.locator('.destination-state')).toContainText('ожидает привязки')
    await inspector.getByRole('button', { name: 'Следующая запись', exact: true }).click()
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №3')

    // Ctrl+Z undoes Запись №2 localPending
    await page.keyboard.press('Control+KeyZ')
    await expect(page.getByRole('row', { name: /Запись 2:/ })).toBeVisible()

    // Re-enable auto-advance and triage Запись №3 -> deferred via KeyW, advances to Запись №4
    await inspector.getByLabel('Автопереход к следующей записи', { exact: true }).check()
    await page.keyboard.press('KeyW')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №4')

    // KeyE excludes Запись №4 and advances to Запись №5; Ctrl+Z restores it
    await page.keyboard.press('KeyE')
    await expect(inspector.locator('.inspector-track-heading')).toContainText('Запись №5')
    await page.keyboard.press('Control+KeyZ')
    await expect(page.getByRole('row', { name: /Запись 4:/ })).toBeVisible()

    // With auto-advance off, KeyE excludes Запись №5 and KeyR resets it back to unresolved
    await inspector.getByLabel('Автопереход к следующей записи', { exact: true }).uncheck()
    await page.keyboard.press('KeyE')
    await expect(inspector.locator('.destination-state')).toContainText('исключена')
    await page.keyboard.press('KeyR')
    await expect(inspector.locator('.destination-state')).toContainText('не выбрано')

    // Responsive & theme layout check with inspector + subfilters + sort visible
    for (const theme of ['light', 'dark'] as const) {
      await updateAppSettings(page, { theme })
      for (const [w, h] of [
        [1440, 920],
        [940, 640],
      ] as const) {
        await setWindowContentSize(app, w, h)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true)
      }
    }
    await setWindowContentSize(app, 1440, 920)
    await page.keyboard.press('Escape')

    // 5. Bulk auto-pruning: select 2 remaining unresolved rows via checkboxes and mark localPending
    await page.getByLabel('Выбрать запись 2', { exact: true }).check()
    await page.getByLabel('Выбрать запись 4', { exact: true }).check()
    await expect(page.locator('.selection-bar')).toContainText('Выбрано 2')
    await page
      .locator('.selection-bar')
      .getByRole('button', { name: 'Нужен локальный файл', exact: true })
      .click()
    // Both rows left 'unresolved', so selection bar disappears instead of showing stale 'вне выборки'
    await expect(page.locator('.selection-bar')).toHaveCount(0)

    const finalState = await getAppState(page)
    expect(finalState.collections[0].rows[0].working.destination).toBe('spotify')
    expect(finalState.collections[0].rows[1].working.localPending).toBe(true)
    expect(finalState.collections[0].rows[2].working.reviewDeferred).toBe(true)
    expect(finalState.collections[0].rows[3].working.localPending).toBe(true)
  })
})
