import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { launchBrowser } from './browser.mjs'
import { startDemo } from './demo.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
test('draw an office extension and meeting room, adjust a table precisely and save the draft', { timeout: 120000 }, async t => {
  const demo = await startDemo(randomUUID(), { partTeams: true })
  t.after(() => demo.close())
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const read = async () => (await page.request.get(demo.url + '/api/office')).json()
  const before = await read()
  await page.goto(demo.url)
  await button(page, '건너뛰기').click()
  await button(page, '관리자 설정').click()
  await page.getByLabel('관리자 비밀번호').fill(demo.adminPassword)
  await button(page, '로그인').click()
  await button(page, '건너뛰기').click()
  await page.getByRole('link', { name: '공간 꾸미기', exact: true }).click()
  const area = page.getByLabel('편집 구역')
  const kind = page.getByLabel('추가할 공간 종류')
  const map = page.getByRole('group', { name: '배치 지도' })
  const canvas = map.locator('canvas')
  const snapshots = process.env.AGENT_OFFICE_SPACE_SCREENSHOTS
  async function shot(name) {
    if (!snapshots) return
    await mkdir(snapshots, { recursive: true })
    await page.screenshot({ path: join(snapshots, name + '.png'), scale: 'css' })
  }
  await kind.selectOption('office')
  await button(page, '위치 지정').click()
  await canvas.scrollIntoViewIfNeeded()
  const rect = await canvas.boundingBox()
  const [l,n,r,s] = before.world.rooms.office.bounds
  const scale = Math.min(rect.width / (r - l + 32), rect.height / (s - n + 32)) / 1.12
  const point = (x,z) => [rect.x + rect.width/2 + (x-(l+r)/2)*scale, rect.y + rect.height/2 + (z-(n+s)/2)*scale]
  await page.mouse.click(...point(l-7, -21))
  await page.waitForFunction(() => document.querySelector('.decor .bar select').value !== 'office')
  const floor = await area.inputValue()
  assert.ok(!before.world.rooms[floor])
  await kind.selectOption('meeting')
  await button(page, '위치 지정').click()
  await page.mouse.move(...point(l-12, -26))
  await page.mouse.down()
  await page.mouse.move(...point(l-2, -16), { steps: 5 })
  await map.locator('.cursor').filter({ hasText: '×' }).waitFor()
  await map.locator('.cursor small').filter({ hasText: '위치 확인 중' }).waitFor({ state: 'hidden' })
  await shot('draw')
  await page.mouse.up()
  await page.waitForFunction(floor => document.querySelector('.decor .bar select').value !== floor, floor)
  const meeting = await area.inputValue()
  await button(page, '가구·설비').click()
  const items = page.getByLabel('배치 항목 선택')
  const table = await items.locator('option').evaluateAll((opts, ids) =>
    opts.find(o => o.value && !ids.includes(o.value) && o.value.startsWith('meetingTable-'))?.value,
    Object.keys(before.world.items))
  assert.ok(table)
  await items.selectOption(table)
  await page.getByText('좌표 입력', { exact: true }).click()
  await page.getByLabel('X (m)').fill(String(l-6.87))
  await page.getByLabel('Z (m)').fill('-21')
  await page.getByLabel('회전 (°)').fill('15')
  await button(page, '좌표 적용').click()
  await page.locator('.meters').filter({ hasText: '15°' }).waitFor()
  await page.getByLabel('배치 간격').selectOption('0.1')
  await map.focus()
  await page.keyboard.press('ArrowRight')
  await page.locator('.meters').filter({ hasText: (l-6.77).toFixed(2) }).waitFor()
  await page.getByLabel('격자 표시').check()
  await page.locator('[data-type="floorLamp"]').click()
  await page.getByLabel('연속 배치').check()
  await page.getByLabel('회전 간격').selectOption('45')
  await button(page, '회전 · 0°').click()
  await button(page, '회전 · 45°').waitFor()
  await canvas.scrollIntoViewIfNeeded()
  const next = await canvas.boundingBox()
  for (const x of [l-10,l-5]) {
    const [px,py] = point(x,-24)
    await page.mouse.click(px, py + next.y - rect.y)
    await page.locator('.decor footer').getByText('저장하지 않은 배치', { exact: true }).waitFor()
  }
  await button(page, '배치 종료').click()
  await button(page, '구역 맞춤').click()
  await page.getByText('좌표 입력', { exact: true }).click()
  await shot('repeat')
  await button(page, '전체 보기').click()
  await button(page, '실행 취소').click()
  await button(page, '다시 실행').click()
  await button(page, '입체').click()
  await map.locator('canvas').waitFor()
  await button(page, '구역 맞춤').click()
  if (snapshots) {
    await page.waitForTimeout(1800)
    await shot('interior')
  }
  await button(page, '평면').click()
  await button(page, '배치 저장').click()
  await page.getByText('배치를 저장했습니다.', { exact: true }).waitFor()
  const saved = await read()
  assert.equal(saved.world.rooms[floor].bounds[2], l)
  assert.equal(saved.world.rooms[meeting].parent, floor)
  assert.deepEqual(saved.world.items[table].pose, [Number((l-6.77).toFixed(2)), 0, -21, 15])
  const lamps = Object.entries(saved.world.items).filter(([id,i]) => !before.world.items[id] && i.type === 'floorLamp')
  assert.equal(lamps.length, 2)
  assert.ok(lamps.every(([,i]) => i.room === meeting && i.pose[3] === 45))
  assert.deepEqual(errors, [])
})
