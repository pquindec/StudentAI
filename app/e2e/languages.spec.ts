import { type Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const go = (page: Page, section: string) =>
  page.getByRole('navigation').getByRole('button', { name: section, exact: true }).click()

// Fase 11: conversación escrita con el tutor (falso), corrección, resumen, tarjetas y repaso.
// La voz y el micrófono son nativos (Rust): en el navegador se avisa de que no están.
test('practicar inglés: corrección, tarjetas de errores y repaso', async ({ page, backend }) => {
  await page.goto('/')
  await go(page, 'Idiomas')
  await expect(page.getByRole('heading', { name: 'Idiomas · Inglés' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Tema' }).selectOption({ label: 'La universidad' })
  await page.getByRole('button', { name: 'Empezar a conversar' }).click()

  await expect(page.getByText('How are your classes going?')).toBeVisible()
  await expect(
    page.getByText('La voz y el micrófono solo están en la app de escritorio.'),
  ).toBeVisible()
  const box = page.getByRole('textbox', { name: /Escribe en inglés/ })
  await box.fill('Yesterday I go to the library')
  await box.press('Enter')
  await expect(page.getByText('That sounds nice! What did you do next?')).toBeVisible()
  await expect(page.getByText('Tiempo verbal')).toBeVisible()
  await expect(
    page.getByText('Pasado simple para algo que ya ocurrió.', { exact: false }),
  ).toBeVisible()
  await expect(page.locator('ins', { hasText: 'went' }).first()).toBeVisible()

  await box.fill('It was very quiet.')
  await page.getByRole('button', { name: 'Enviar' }).click()
  await expect(page.getByText('Sin errores')).toBeVisible()

  await page.getByRole('button', { name: 'Terminar y ver resumen' }).click()
  await expect(page.getByText('2 mensajes · 10 palabras · 1 correcciones')).toBeVisible()
  await page.getByRole('button', { name: 'Crear 1 tarjeta' }).click()
  await expect(page.getByRole('status')).toHaveText('1 tarjeta creada')
  const cards = await backend.api<{ front: string }[]>('GET', '/languages/cards')
  expect(cards.map((c) => c.front)).toEqual(['Yesterday I go to the library'])

  await page.getByRole('button', { name: 'Repasar mis errores' }).click()
  await expect(page.getByText('Yesterday I go to the library')).toBeVisible()
  await page.keyboard.press(' ')
  await expect(page.getByText('Yesterday I went to the library', { exact: false })).toBeVisible()
  await page.keyboard.press('4')
  await expect(page.getByRole('heading', { name: '¡Hecho por ahora!' })).toBeVisible()

  // La conversación queda en la lista con su resumen.
  await go(page, 'Idiomas')
  await expect(page.getByText('2 mensajes · 1 corrección')).toBeVisible()
})
