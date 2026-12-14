import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { launchBrowser, testDpr } from './browser.mjs'
import { startDemo } from './demo.mjs'

test('real OpenCode queries type at the desk, then share one gowning and return from the mapped line', { timeout: 220000 }, async t => {
  const password = 'query-motion-test'
  const demo = await startDemo(password, {
    toolDelayMs: 3000,
    selectTool(prompt) {
      const count = prompt.includes('연속') ? 4 : 1
      return { name: 'execute', args: { code:
        'const results = []; for (let i = 0; i < ' + count + '; i++) results.push(await tools.plant_clickhouse.clickhouse_query({sql:"SELECT 1 AS verified"})); return results' } }
    },
  })
  t.after(() => demo.close())
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: testDpr })
  const headers = { authorization: 'Bearer ' + password, 'content-type': 'application/json' }
  const officeResponse = await fetch(demo.url + '/api/office')
  const office = await officeResponse.json()
  office.display.shortQueries = { windowSeconds: 90 }
  assert.equal((await fetch(demo.url + '/api/office', { method: 'PUT',
    headers: { ...headers, 'if-match': officeResponse.headers.get('etag') }, body: JSON.stringify(office) })).status, 200)
  const actor = 'agent/office-analyst'
  const desk = Object.keys(office.world.items).find(id => office.world.items[id].deskOwner === actor)
  const response = await fetch(demo.url + '/api/conversations', { method: 'POST', headers, body: JSON.stringify({ title: '조회 동선' }) })
  assert.equal(response.status, 201)
  const session = await response.json()
  const prompt = async text => assert.ok((await fetch(demo.url + '/api/conversations/' + session.id + '/prompt', {
    method: 'POST', headers, body: JSON.stringify({ text }),
  })).ok)
  await page.goto(demo.url + '/c/' + session.id)
  await page.getByRole('button', { name: '사람 또는 장소 선택' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').selectOption(actor)
  await dialog.getByRole('button', { name: '위치 보기' }).click()
  await page.waitForSelector('.callout[data-phase="대기"][data-place="' + desk + '"]', { timeout: 60000 })
  const activity = page.getByRole('complementary', { name: '에이전트 활동' })
  await page.keyboard.press('Escape')
  await activity.waitFor({ state: 'hidden' })
  const workRow = page.locator('[data-actor="' + actor + '"] .work-chip').first()
  await prompt('간단 조회')
  const name = office.avatars[actor]?.displayName ?? actor.slice(6)
  await page.getByRole('button', { name: name + ' 활동 보기', exact: true }).first().click()
  const currentWork = activity.getByRole('region', { name: '지금 하는 일' })
  await activity.getByText('도구 실행 중', { exact: true }).waitFor()
  await currentWork.getByText(/plant_clickhouse.*clickhouse_query/).waitFor()
  await currentWork.getByText(office.display.titles.stage3 ?? office.activities.terminal.verb, { exact: true }).waitFor()
  await currentWork.getByText('SELECT 1 AS verified', { exact: true }).waitFor()
  await activity.getByRole('region', { name: '맡은 질문' }).getByText('간단 조회').waitFor()
  assert.ok(await page.evaluate(() => {
    const canvas = document.querySelector('.site canvas').getBoundingClientRect()
    const panel = document.querySelector('.agent-activity').getBoundingClientRect()
    return canvas.right <= panel.left
  }))
  await page.evaluate(() => {
    window.motionHistory = []
    const el = document.querySelector('.callout')
    new MutationObserver(() => {
      const { phase, place, motion, suited } = el.dataset
      const row = { phase, place, motion, suited }
      if (JSON.stringify(window.motionHistory.at(-1)) !== JSON.stringify(row)) window.motionHistory.push(row)
    }).observe(el, { attributes: true })
  })
  const shot = async name => {
    if (process.env.AGENT_OFFICE_R30_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.AGENT_OFFICE_R30_SCREENSHOTS, 'r30-' + name + '.png') })
  }
  const phase = (selector, timeout = 65000) => page.locator('.callout' + selector).waitFor({ timeout })
  const jobs = async () => (await (await fetch(demo.url + '/api/snapshot')).json()).scene.assignments
    .filter(job => job.session === session.id && job.tool?.includes('clickhouse_query'))
  await phase('[data-phase="작업"][data-place="' + desk + '"][data-motion="typing"]')
  const recent = activity.getByRole('region', { name: '최근 활동' })
  const query = recent.getByRole('listitem').filter({ hasText: 'plant_clickhouse' }).first()
  await query.getByText('SELECT 1 AS verified').waitFor()
  await query.getByText('완료', { exact: true }).waitFor()
  await shot('desk')
  await phase('[data-phase="대기"][data-place="' + desk + '"]')
  const [quick] = await jobs()
  assert.equal(quick.status, 'succeeded')
  assert.deepEqual(quick.tour, [desk])
  assert.equal(quick.gowning, undefined)
  assert.ok((await page.evaluate(() => window.motionHistory)).every(row => row.suited !== 'true'))
  // Keep the hold deadline ahead of the viewer while it animates the work tour.
  // Only Date is controlled. The native calls and animation frames run in real time.
  await page.clock.setFixedTime(new Date())
  await prompt('연속 조회')
  await phase('[data-phase="환복"]')
  await shot('gown')
  await phase('[data-phase="작업"][data-motion="typing"][data-suited="true"]')
  await shot('terminal')
  await page.waitForFunction(async id => {
    const { scene } = await (await fetch('/api/snapshot')).json()
    const queries = scene.assignments.filter(job => job.session === id && job.tool?.includes('clickhouse_query'))
    return queries.length === 5 && queries.every(job => job.status === 'succeeded')
  }, session.id)
  const all = await jobs()
  assert.equal(all.length, 5)
  assert.ok(all.every(job => job.status === 'succeeded'))
  const [terminal, ...machines] = all.slice(2)
  assert.equal(office.world.items[terminal.place].type, 'queryTool')
  assert.ok(machines.every(job => job.fabSession === terminal.fabSession && job.place !== terminal.place))
  await page.waitForFunction(place => window.motionHistory.some(row => row.phase === '작업' && row.place === place),
    machines[0].place)
  await shot('machine')
  await phase('[data-phase="후속 조회 대기"]')
  const returnAt = machines.at(-1).returnAt
  assert.ok(await page.evaluate(() => Date.now()) < returnAt)
  await page.clock.setFixedTime(new Date(returnAt))
  await phase('[data-phase="대기"][data-place="' + desk + '"][data-suited="false"]', 100000)
  await shot('returned')
  const history = await page.evaluate(() => window.motionHistory)
  for (const side of ['gown_', 'degown_'])
    assert.equal(history.filter((row, index) => row.phase === '환복' && row.motion?.startsWith(side) &&
      history[index - 1]?.phase !== '환복').length, 1)
  for (const job of machines)
    assert.ok(history.some(row => row.place === job.place && row.motion === job.workMotions[job.place]))
  assert.ok(await page.evaluate(() => Date.now()) >= returnAt)

  await page.keyboard.press('Escape')
  await activity.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 390, height: 780 })
  // The responsive media-query handler closes the desktop sidebar. Wait for
  // that transition instead of trying to click a disappearing backdrop.
  await page.locator('button.scrim').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '조사 기록', exact: true }).click()
  await workRow.click()
  await activity.waitFor()
  assert.ok(await page.evaluate(() => {
    const panel = document.querySelector('.agent-activity').getBoundingClientRect()
    return panel.left >= 0 && panel.right <= innerWidth && panel.bottom === innerHeight &&
      document.documentElement.scrollWidth === innerWidth
  }))
  await activity.getByRole('button', { name: '에이전트 활동 닫기' }).click()
  await activity.waitFor({ state: 'hidden' })
})
