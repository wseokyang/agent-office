import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { launchBrowser, testDpr } from './browser.mjs'
import { startDemo } from './demo.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const shots = process.env.AGENT_OFFICE_TRAIL_SCREENSHOTS

test('track a native question, steer the camera and play the same highlighted question on mobile', { timeout: 150000 }, async t => {
  let release
  const hold = new Promise(resolve => { release = resolve })
  const demo = await startDemo(randomUUID(), {
    partTeams: true, routingMode: 'rules-only',
    async selectTool(prompt, tools) {
      if (tools.includes('subagent') && prompt.includes('HBM')) await hold
    },
  })
  t.after(() => { release(); return demo.close() })
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: testDpr })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => localStorage.setItem('agent-office:tour:viewer', 'done'))
  const shot = async name => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.waitForTimeout(1800)
    await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
  }
  await page.goto(demo.url)
  await page.getByText('사무실 11명', { exact: true }).waitFor()
  const question = page.getByLabel('후속 질문')
  await question.fill('HBM 적층 불량과 수율을 조사해줘')
  await question.press('Enter')
  await page.getByLabel('관리자 비밀번호').fill(demo.adminPassword)
  await button(page, '로그인').click()
  const camera = button(page, '자동 카메라')
  await camera.waitFor()
  assert.equal(await camera.getAttribute('aria-pressed'), 'false')
  await camera.click()
  const tag = page.locator('.question-tag:not([hidden])')
  await tag.waitFor()
  const code = await tag.textContent()
  assert.match(code, /^Q[A-Z0-9]{5}$/)
  await shot('receipt')
  release()
  await page.locator('[data-shot="complete"]').waitFor({ timeout: 60000 })
  await shot('delivery')
  await tag.click()
  const panel = page.getByRole('region', { name: '질문별 업무 경로' })
  await panel.waitFor()
  await shot('route')
  const handoffs = panel.locator('li button').filter({ hasText: '업무 위임' })
  assert.equal(await handoffs.count(), 4)
  assert.equal(await panel.locator('li button').filter({ hasText: '결과 전달' }).count(), 4)
  await handoffs.first().click()
  await button(page, '질문 경로 닫기').click()
  await page.locator('[data-shot="handoff"]').waitFor()
  await shot('handoff')
  await page.locator('.scene-view canvas').press('ArrowLeft')
  assert.equal(await camera.getAttribute('aria-pressed'), 'false')
  await button(page, '질문 경로').click()
  await panel.getByLabel('운반함과 반응 표시').uncheck()
  await tag.waitFor({ state: 'hidden' })
  await panel.getByLabel('운반함과 반응 표시').check()
  await button(panel, '하이라이트').click()
  await page.waitForURL(/replay.*lot=.*highlights=1/)
  const replay = page.locator('.replay-bar')
  await button(replay, '일시 정지').click()
  const slider = page.getByRole('slider', { name: '재생 단계' })
  const first = Number(await slider.inputValue())
  await button(replay, '다음 장면').click()
  assert.ok(Number(await slider.inputValue()) > first)
  assert.equal(await page.locator('.ticket').innerText(), code)
  await shot('replay')
  while (await button(replay, '다음 장면').isEnabled()) await button(replay, '다음 장면').click()
  await page.locator('[data-shot="complete"]').waitFor()
  await shot('briefing')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button(page, '3D 현장').click()
  while (await button(replay, '이전 장면').isEnabled()) await button(replay, '이전 장면').click()
  assert.ok(Number(await slider.inputValue()) <= first)
  await shot('mobile')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button(replay, '하이라이트').click()
  await page.getByLabel('재생 속도').waitFor()
  assert.deepEqual(errors, [])
})
