import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openFromCorner } from './cornerNavigation'

// Settings → Models → Transcription, against a stand-in Remote Transcription API on 127.0.0.1.

const main = join(import.meta.dirname, '../out/main/index.js')
const SAID = 'Written by the remote transcription API.'

async function standIn() {
  const seen = { requests: 0, down: false }
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      seen.requests++
      if (seen.down) { res.writeHead(500); res.end(); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ text: SAID, language: 'english', segments: [{ start: 0.1, end: 1, text: SAID }] }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { server, seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
}

async function launch() {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-e2e-'))
  const app = await electron.launch({ args: [main], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData } })
  if (process.env.YOGURT_E2E_LOG) for (const out of [app.process().stdout, app.process().stderr]) out?.on('data', (d) => process.stdout.write(String(d)))
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
  return { app, page, userData }
}

const lines = (page: Page) => page.evaluate(async () => {
  const id = (await window.yogurt.nav.current()).slice('/note/'.length)
  return (await window.yogurt.transcript.get(id)).map((l: { text: string }) => l.text)
})

async function turnOn(page: Page, url: string, fallback: boolean) {
  await openFromCorner(page, 'settings-open', 'models')
  const section = page.getByTestId('settings-transcription')
  await section.getByTestId('remote-asr-toggle').click()
  await section.getByTestId('remote-asr-url').fill(url)
  await section.getByTestId('remote-asr-model').fill('parakeet')
  await section.getByTestId('remote-asr-key').fill('secret')
  if (!fallback) await section.getByTestId('remote-asr-fallback').click()
  await section.getByTestId('remote-asr-save').click()
  await expect(section.getByTestId('remote-asr-save')).toHaveCount(0)
  return section
}

test('a server that answers is saved, and reads the next meeting', async () => {
  const s = await standIn()
  const { app, page, userData } = await launch()
  try {
    const section = await turnOn(page, s.url, true)
    const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).remoteAsr
    expect(saved).toMatchObject({ enabled: true, url: s.url, model: 'parakeet', fallback: true })
    expect(JSON.stringify(saved)).not.toContain('"secret"')
    if (process.env.YOGURT_SHOTS) await section.screenshot({ path: join(process.env.YOGURT_SHOTS, 'transcription-settings.png') })
    await page.keyboard.press('Escape')
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect.poll(async () => await lines(page), { timeout: 30_000 }).toContain(SAID)
    await page.getByTestId('note-stop').click()
  } finally { await app.close(); s.server.close() }
})

test('a server that fails is not saved', async () => {
  const s = await standIn()
  s.seen.down = true
  const { app, page, userData } = await launch()
  try {
    await openFromCorner(page, 'settings-open', 'models')
    const section = page.getByTestId('settings-transcription')
    await section.getByTestId('remote-asr-toggle').click()
    await section.getByTestId('remote-asr-url').fill(s.url)
    await section.getByTestId('remote-asr-model').fill('parakeet')
    await section.getByTestId('remote-asr-save').click()
    await expect(section.getByTestId('remote-asr-problem')).toBeVisible()
    const file = join(userData, 'settings.json')
    expect(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).remoteAsr : undefined).toBeUndefined()
  } finally { await app.close(); s.server.close() }
})

test('without the fallback, a meeting the server misses is finished once it is back', async () => {
  test.setTimeout(180_000)
  const s = await standIn()
  const { app, page } = await launch()
  try {
    await turnOn(page, s.url, false)
    s.seen.down = true
    await page.keyboard.press('Escape')
    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect.poll(() => s.seen.requests, { timeout: 30_000 }).toBeGreaterThanOrEqual(3)
    await page.getByTestId('note-stop').click()
    await page.getByRole('tab', { name: 'Transcript' }).click()
    await expect(page.getByText('Waiting for the remote transcription API').first()).toBeVisible({ timeout: 30_000 })
    expect(await lines(page)).toEqual([])
    if (process.env.YOGURT_SHOTS) await page.screenshot({ path: join(process.env.YOGURT_SHOTS, 'waiting.png') })
    s.seen.down = false
    await expect.poll(async () => await lines(page), { timeout: 100_000 }).toContain(SAID)
  } finally { await app.close(); s.server.close() }
})
