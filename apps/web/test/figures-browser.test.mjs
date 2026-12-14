import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openBridge } from '../../bridge/dist/http.js'
import { listen } from '../../../scripts/test-network.mjs'
import { launchBrowser, testDpr } from './browser.mjs'

const shots = process.env.AGENT_OFFICE_FIGURE_SCREENSHOTS
const button = (root, name) => root.getByRole('button', { name, exact: true })

test('place, rotate, scale and locate both portrait figures without creating staff', { timeout: 150000 }, async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'office-figures-'))
  const adminPassword = randomUUID()
  const bridge = await openBridge({ engine: 'openwebui', url: '', adminPassword, stateDir,
    staticDir: process.env.AGENT_OFFICE_TEST_WEB_DIR })
  t.after(async () => { await bridge.close(); await rm(stateDir, { recursive: true, force: true }) })
  const url = await listen(bridge.server)
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1512, height: 968 },
    deviceScaleFactor: testDpr, reducedMotion: 'reduce', locale: 'ko-KR' })
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  page.on('response', r => {
    if (r.status() >= 400 && r.url().includes('trump-')) errors.push(r.status())
  })
  await page.addInitScript(() => {
    window.__THREE_DEVTOOLS__ = new EventTarget()
    window.__THREE_DEVTOOLS__.addEventListener('observe', e => {
      if (!e.detail.isWebGLRenderer && !e.detail.domElement) return
      const render = e.detail.render
      e.detail.render = function (scene, camera) {
        if (scene.getObjectByName('Office seasonal decor')) {
          window.site = scene
          window.siteCamera = camera
        }
        return render.call(this, scene, camera)
      }
    })
  })
  const shot = async name => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.waitForTimeout(650)
    await page.screenshot({path: join(shots, name + '.png'), scale:'css'})
  }
  const office = async () => (await fetch(url + '/api/office')).json()
  const before = await office()
  assert.ok(!Object.values(before.world.items).some(i => i.tags.includes('figure')))
  await page.goto(url + '/p/openwebui/settings/space')
  const login = page.getByRole('dialog')
  await login.getByLabel('관리자 비밀번호').fill(adminPassword)
  await button(login, '로그인').click()
  await page.getByLabel('카탈로그 분류').selectOption('피규어')
  await page.getByLabel('편집 구역').selectOption('meeting')
  await page.getByLabel('설비 찾기').fill('트럼프')
  await page.locator('button[data-type="trump-desk"] img').evaluate(el => el.decode())
  await page.locator('button[data-type="trump-floor"] img').evaluate(el => el.decode())
  assert.equal(await page.locator('button.figure').count(), 2)
  await shot('catalog')
  await button(page, '벽·모서리').click()
  const room = before.world.rooms.meeting
  const corner = async name => {
    const b = await button(page, room.label + ' ' + name + ' 모서리').boundingBox()
    return [b.x + b.width / 2, b.y + b.height / 2]
  }
  const nw = await corner('북서'), se = await corner('남동')
  await button(page, '가구·설비').click()
  const stage = page.getByRole('group', { name: '배치 지도' })
  const rect = await stage.boundingBox()
  const [w, n, e, s] = room.bounds
  async function place(type, x, z) {
    await page.locator('[data-type="' + type + '"]').dragTo(stage, { targetPosition: {
      x: nw[0] + (se[0] - nw[0]) * (x - w) / (e - w) - rect.x,
      y: nw[1] + (se[1] - nw[1]) * (z - n) / (s - n) - rect.y,
    } })
    await page.waitForFunction(type => document.querySelector('[aria-label="배치 항목 선택"]').value.startsWith(type + '-'), type)
    return page.getByLabel('배치 항목 선택').inputValue()
  }
  const [tx, , tz] = before.world.items['meeting-table'].pose
  const desk = await place('trump-desk', tx - .5, tz + .5)
  const scale = page.getByLabel('크기 배율')
  await scale.fill('1.3')
  await scale.press('Tab')
  assert.equal(await page.getByLabel('표시 시기').count(), 0)
  const floor = await place('trump-floor', w + 3, n + 4)
  await page.getByLabel('회전 간격').selectOption('15')
  await button(page, '회전').click()
  await button(page, '배치 저장').click()
  await page.getByText('배치를 저장했습니다.', { exact: true }).waitFor()
  const saved = await office()
  assert.deepEqual(saved.parts, before.parts)
  assert.deepEqual(saved.world.items[desk].scale, [1.3, 1.3, 1.3])
  assert.ok(Math.abs(saved.world.items[desk].pose[1] - .881) < .001)
  assert.ok(saved.world.items[floor].pose[1] < .03)
  assert.equal(saved.world.items[floor].pose[3], 15)
  await page.goto(url)
  await page.getByText('사무실 10명', { exact: true }).waitFor()
  await page.getByLabel('현장 시간대').selectOption('day')
  for (const [id, name, height] of [[desk, 'desk', .48 * 1.3], [floor, 'floor', 1.82]]) {
    await page.waitForFunction(id => {
      const mount = window.site?.children.find(child => child.userData.entity === id)
      return mount?.children.length > 0
    }, id)
    await button(page, '사람 또는 장소 선택').click()
    const picker = page.getByRole('dialog')
    await picker.getByRole('combobox').selectOption(id)
    await button(picker, '위치 보기').click()
    await page.waitForFunction(height => {
      const cam = window.siteCamera
      const span = (cam.top - cam.bottom) / cam.zoom
      return span > height * 1.4 && span < height * 1.7
    }, height)
    const geometry = await page.evaluate(id => {
      const mount = window.site.children.find(child => child.userData.entity === id)
      let meshes = 0
      mount.traverse(o => { if (o.isMesh && !o.isSkinnedMesh && !o.morphTargetInfluences) meshes++ })
      return meshes
    }, id)
    assert.ok(geometry > 0)
    await shot(name)
  }
  assert.deepEqual(errors, [])
})
