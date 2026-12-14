import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openBridge } from '../../bridge/dist/http.js'
import test from 'node:test'
import { listen } from '../../../scripts/test-network.mjs'
import { launchBrowser, testDpr } from './browser.mjs'
import { startDemo } from './demo.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const shots = process.env.AGENT_OFFICE_ENGINE_SCREENSHOTS
const ref = () => randomBytes(24).toString('hex')

test(
  'switch all three engines, follow real inbound events, ask directly and keep a manual draft intact',
  { timeout: 150000 },
  async (t) => {
    const keys = { openwebui: ref(), hermes: ref() }
    const model = createServer((req, res) => {
      req.resume()
      if (req.url !== '/api/chat/completions') return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(
        'data: ' +
          JSON.stringify({ choices: [{ delta: { content: '개인 답변 확인' } }] }) +
          '\n\ndata: [DONE]\n\n',
      )
    })
    const url = await listen(model)
    t.after(() => model.close())
    const demo = await startDemo(randomUUID(), {
      connectors: {
        openwebui: { eventKey: keys.openwebui, url, model: 'local-test' },
        hermes: { eventKey: keys.hermes },
      },
    })
    t.after(() => demo.close())
    const browser = await launchBrowser()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1500, height: 912 }, deviceScaleFactor: testDpr })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.name))
    page.on('response', (r) => {
      if (r.status() >= 400 && r.url().includes('/api/')) errors.push([r.status(), new URL(r.url()).pathname])
    })
    await page.addInitScript(() => localStorage.setItem('agent-office:tour:viewer', 'done'))
    const shot = async (name) => {
      if (!shots) return
      await mkdir(shots, { recursive: true })
      await page.waitForTimeout(1350)
      await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
    }
    const choose = async (name, project, picture) => {
      await button(page, '실행 엔진 선택').click()
      const modal = page.getByRole('dialog', { name: '실행 엔진 선택' })
      await modal.locator('.choice').filter({ hasText: name }).click()
      if (picture) await shot('engines')
      await button(modal, name + ' 열기').click()
      await page.waitForURL(demo.url + '/p/' + project + '/')
      await page.locator('.scene-view canvas').waitFor()
    }
    const inbound = (engine) => {
      const session = ref(),
        turn = ref()
      return async (type, fields = {}) => {
        const r = await fetch(demo.url + '/api/engines/' + engine + '/events', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + keys[engine], 'content-type': 'application/json' },
          body: JSON.stringify({ type, session, turn, ...fields }),
        })
        assert.equal(r.status, 202)
      }
    }
    const received = page.locator('.external-live')
    await page.goto(demo.url)
    await page.locator('.scene-view canvas').waitFor()
    await choose('Open WebUI', 'openwebui', true)
    await received.filter({ hasText: '외부 질문 대기' }).waitFor()
    await page.getByText('사무실 10명', { exact: true }).waitFor()
    const first = inbound('openwebui')
    await first('turn.start', { part: 'spkg' })
    await received.filter({ hasText: '질문 접수' }).waitFor()
    await page
      .locator('.part-legend [data-actor^="agent/openwebui-spkg-"][data-motion=walk]')
      .first()
      .waitFor({ state: 'attached' })
    assert.equal(await button(page, '자동 카메라').getAttribute('aria-pressed'), 'true')
    await page.locator('.question-tag:not([hidden])').waitFor()
    await shot('openwebui')
    await first('turn.responding')
    await received.filter({ hasText: '답변 생성 중' }).waitFor()
    await first('turn.end', { status: 'succeeded' })
    await received.filter({ hasText: '답변 완료' }).waitFor()
    assert.equal(await page.getByLabel('후속 질문').count(), 0)
    await button(page, '새 대화').click()
    const input = page.getByLabel('후속 질문')
    await input.fill('개인 질문 확인')
    const second = inbound('openwebui')
    await second('turn.start')
    await received.filter({ hasText: '질문 접수' }).waitFor()
    assert.equal(await input.inputValue(), '개인 질문 확인')
    await second('turn.end', { status: 'cancelled' })
    await input.press('Enter')
    await page.getByLabel('관리자 비밀번호').fill(demo.adminPassword)
    await button(page, '로그인').click()
    await page.getByText('개인 답변 확인', { exact: true }).first().waitFor()
    await choose('Hermes', 'hermes')
    await received.filter({ hasText: '외부 질문 대기' }).waitFor()
    assert.equal(await page.getByText('개인 답변 확인', { exact: true }).count(), 0)
    assert.equal(await button(page, '새 대화').count(), 0)
    // A streamed question may finish before the client has painted a single frame.
    const quick = inbound('hermes')
    await page.evaluate(() => {
      const watcher = new MutationObserver(() => {
        if (document.querySelector('.part-legend [data-kind=ambient][data-motion=walk]')) {
          document.body.dataset.walked = 'true'
          watcher.disconnect()
        }
      })
      watcher.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-motion'],
      })
    })
    await quick('turn.start')
    await quick('turn.end', { status: 'succeeded' })
    await received.filter({ hasText: '답변 완료' }).waitFor()
    await page.locator('body[data-walked="true"]').waitFor()
    const hermes = inbound('hermes'),
      child = ref()
    await hermes('turn.start')
    await hermes('child.start', { child })
    await page.locator('[data-shot="handoff"]').waitFor()
    await shot('hermes')
    await hermes('child.end', { child, status: 'succeeded' })
    await hermes('turn.end', { status: 'succeeded' })
    await received.filter({ hasText: '답변 완료' }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page.locator('.scene-view canvas').waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await shot('mobile')
    await page.setViewportSize({ width: 1500, height: 912 })
    await page.reload()
    await choose('OpenCode', 'default')
    await page.getByLabel('후속 질문').waitFor()
    assert.equal(await received.count(), 0)
    assert.deepEqual(errors, [])
  },
)

test(
  'a standalone Hermes office maps observed tools and shows installation for unconfigured engines',
  { timeout: 90000 },
  async (t) => {
    const admin = ref(),
      key = ref()
    const stateDir = await mkdtemp(join(tmpdir(), 'engine-ui-'))
    const bridge = await openBridge({
      url: '',
      engine: 'hermes',
      adminPassword: admin,
      connectors: { hermes: { eventKey: key } },
      stateDir,
      staticDir: process.env.AGENT_OFFICE_TEST_WEB_DIR,
    })
    t.after(async () => {
      await bridge.close()
      await rm(stateDir, { recursive: true, force: true })
    })
    const url = await listen(bridge.server),
      turn = ref(),
      session = ref(),
      call = ref()
    for (const item of [
      { type: 'turn.start' },
      { type: 'tool.start', call, tool: 'read_catalog' },
      { type: 'tool.end', call, status: 'succeeded' },
      { type: 'turn.end', status: 'succeeded' },
    ]) {
      const response = await fetch(url + '/api/engines/hermes/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ session, turn, ...item }),
      })
      assert.equal(response.status, 202)
    }
    const browser = await launchBrowser()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: testDpr })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.name))
    page.on('response', (res) => {
      if (res.status() >= 400 && res.url().includes('/api/'))
        errors.push([res.status(), new URL(res.url()).pathname])
    })
    await page.goto(url)
    await page.waitForURL(url + '/p/hermes/')
    await page.locator('.external-live').filter({ hasText: '답변 완료' }).waitFor()
    await button(page, '실행 엔진 선택').click()
    const dialog = page.getByRole('dialog', { name: '실행 엔진 선택' })
    await dialog.locator('.choice').filter({ hasText: 'Open WebUI' }).click()
    assert.ok(await button(dialog, 'Open WebUI 열기').isDisabled())
    assert.equal(
      await dialog.getByRole('link', { name: 'Open WebUI 필터 받기' }).getAttribute('href'),
      '/api/engines/openwebui/agent_office.py',
    )
    await button(dialog, '엔진 선택 닫기').click()
    await button(page, '관리자 설정').click()
    await page.getByLabel('관리자 비밀번호').fill(admin)
    await button(page, '로그인').click()
    const menu = page.getByRole('navigation', { name: '설정 메뉴' })
    await menu.getByRole('link', { name: '애니메이션' }).click()
    const motion = page.getByLabel('read_catalog 동작', { exact: true })
    await motion.waitFor()
    assert.equal(await menu.getByRole('link', { name: '연결 · 모델' }).count(), 0)
    await motion.selectOption('document')
    await button(page, '변경 저장').click()
    await page.getByText('저장했습니다.', { exact: true }).waitFor()
    await page.reload()
    await page.getByLabel('관리자 비밀번호').fill(admin)
    await button(page, '로그인').click()
    await motion.waitFor()
    assert.equal(await motion.inputValue(), 'document')
    assert.deepEqual(errors, [])
  },
)
