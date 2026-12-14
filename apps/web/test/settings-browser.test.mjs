import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDemo } from './demo.mjs'
import { placeItems } from '@agent-office/world/decor'
import { runDecorFlow } from './decor-flow.mjs'
import { launchBrowser, testDpr } from './browser.mjs'
const pages = {
  connections: '연결 · 모델',
  capabilities: '통합 도구',
  agents: '에이전트',
  permissions: '권한',
  animations: '애니메이션',
  space: '공간 꾸미기',
  display: '화면 · 제목',
  privacy: '공개 범위',
}
async function visit(page, id) {
  await page.getByRole('link', { name: pages[id], exact: true }).click()
  await page.getByRole('heading', { name: pages[id], exact: true, level: 1 }).waitFor()
}
async function openAppearance(page) {
  const appearance = page.locator('details#appearance')
  if ((await appearance.getAttribute('open')) === null)
    await appearance.getByText('외형 · 자리', { exact: true }).click()
  await appearance.getByRole('combobox', { name: '자리', exact: true }).waitFor()
}
async function login(page, password) {
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('관리자 비밀번호').fill(password)
  await dialog.getByRole('button', { name: '로그인', exact: true }).click()
  await page.getByRole('button', { name: '로그아웃' }).waitFor()
}
test('R3 settings on real opencode, stub provider and demo MCP', { timeout: 330000 }, async (t) => {
  const demo = await startDemo('settings-browser-test', { settings: true })
  let browser
  t.after(async () => {
    try {
      await browser?.close()
    } finally {
      await demo.close()
    }
  })
  browser = await launchBrowser()
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    // Keep CSS layout and hit testing at desktop size while drawing both software-rendered views.
    deviceScaleFactor: testDpr,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage(),
    viewer = await context.newPage(),
    errs = []
  for (const tab of [page, viewer]) {
    tab.on('pageerror', (e) => {
      errs.push(e.message)
      t.diagnostic(e.message)
    })
  }
  await viewer.setViewportSize({ width: 1024, height: 640 })
  const office = async () => await (await fetch(demo.url + '/api/office')).json()
  const save = async () => {
    await page.getByRole('button', { name: '변경 저장' }).click()
    await page.getByText('저장했습니다.', { exact: true }).waitFor()
  }
  await t.test('settings entry prompts for login and cancellation preserves the entry route', async () => {
    await page.goto(demo.url)
    const settings = page.getByRole('button', { name: '관리자 설정' })
    const cancel = page.getByRole('dialog').getByRole('button', { name: '취소' })
    await settings.click()
    await cancel.click()
    assert.equal(new URL(page.url()).pathname, '/p/default/')
    assert.ok(await settings.isVisible())
    await settings.click()
    await login(page, demo.adminPassword)
    assert.equal(new URL(page.url()).pathname, '/p/default/settings/agents')

    await page.goto(demo.url + '/settings/display')
    await cancel.click()
    assert.equal(new URL(page.url()).pathname, '/p/default/settings/display')
    await page.getByRole('status').filter({ hasText: '설정을 편집하려면 관리자로 로그인하세요.' }).waitFor()
    assert.ok(await page.getByLabel('제품명').isDisabled())
    await page.getByRole('button', { name: '관리자 로그인' }).click()
    await login(page, demo.adminPassword)
  })
  await t.test(
    'create provider, default model, MCP and worker via forms; reload native configuration',
    async () => {
      const { runRuntimeFlow } = await import('./runtime-flow.mjs')
      await runRuntimeFlow(page, demo)
      assert.match(await readFile(join(demo.project, 'opencode.jsonc'), 'utf8'), /hand-edited fixture/)
      assert.equal((await demo.reload()).status, 204)
      await page.waitForFunction(async () => {
        const s = await (await fetch('/api/settings/runtime')).json()
        return (
          s.registry &&
          s.models.some((m) => m.providerID === 'r3-stub' && m.id === 'fixture') &&
          !s.models.some((m) => m.providerID === 'r3-stub' && m.id === 'paused-model') &&
          s.agents.some((a) => a.id === 'r3-worker' && a.model?.providerID === 'r3-stub') &&
          s.tools.some((t) => t.server === 'r3_catalog')
        )
      })
    },
  )
  await t.test(
    'agent appearance persists across reload and the connected viewer loads its selected parts',
    async () => {
      // A fresh generated floor has one seat per resident. Add the vacant seat this reassignment exercises.
      const response = await fetch(demo.url + '/api/office')
      const floor = await response.json()
      const seat = Object.values(floor.world.items).find(i => i.deskOwner === 'agent/r3-worker')
      const [, , east, south] = floor.world.rooms[seat.room].bounds
      const spare = placeItems(floor, seat, east - 2, south - 2, false)
      const seeded = await fetch(demo.url + '/api/office', {
        method: 'PUT',
        headers: { authorization: 'Bearer ' + demo.adminPassword, 'content-type': 'application/json', 'if-match': response.headers.get('etag') },
        body: JSON.stringify(spare.office),
      })
      assert.equal(seeded.status, 200)
      await viewer.goto(demo.url)
      await viewer
        .locator('.scene-footer span')
        .filter({ hasText: /사무실 [1-9]/ })
        .waitFor({ timeout: 60000 })
      await visit(page, 'display')
      const monitor = page.getByLabel('모니터 화면')
      assert.equal(await monitor.inputValue(), 'random')
      await monitor.selectOption('codex')
      const cutaway = page.getByLabel('설비 내부 보기')
      assert.equal(await cutaway.inputValue(), 'working')
      await cutaway.selectOption('off')
      await page.getByLabel('제품명').fill('공정 조사실')
      await save()
      await viewer
        .locator('.brand strong')
        .filter({ hasText: '공정 조사실' })
        .waitFor()
        .catch(async (cause) => {
          throw new Error(
            'Viewer did not refresh its title: ' + (await viewer.locator('body').innerText()).slice(0, 600),
            { cause },
          )
        })
      await viewer.route('**/office/calendar', route =>
        route.fulfill({ json: { date: '2040-12-01', refreshAfterMs: 3600000 } }))
      await page.getByRole('link', { name: '사무실 테마는 왼쪽 메뉴에서 바꿀 수 있습니다' }).click()
      const seasons = page.getByRole('group', { name: '계절 테마' })
      await Promise.all([
        viewer.waitForResponse(r => /\/seasons\/(big-)?tree\.glb$/.test(r.url()) && r.ok(), { timeout: 60000 }),
        seasons.getByRole('button', { name: /자동/ }).click(),
      ])
      for (const name of ['테마 의상', '마스코트 인형']) {
        await page.getByRole('switch', { name, checked: true }).click()
        await page.getByRole('switch', { name, checked: false }).waitFor()
      }
      await page.getByRole('button', { name: '관리자 설정' }).click()
      await visit(page, 'agents')
      const choose = (id) => page.locator('[data-actor="' + id + '"]').click()
      const field = (name) => page.getByLabel(name, { exact: true })
      const workerFile = join(demo.project, '.opencode/agents/r3-worker.md')
      const workerMarkdown = await readFile(workerFile, 'utf8')
      await choose('agent/r3-worker')
      await openAppearance(page)
      await field('표시 이름').fill('수율 조사원')
      const assignedDesk = spare.ids[0]
      await field('자리').selectOption(assignedDesk)
      await field('아바타 프리셋').selectOption('query')
      await field('머리').selectOption('mohawk')
      await field('수염').selectOption('goatee')
      await page.getByRole('checkbox', { name: 'bandana', exact: true }).check()
      await page.locator('.dyes button').first().click()
      await field('상의 색상').fill('#88aacc')
      await field('방진복 착용 동작').selectOption('gown_wave')
      await page.getByRole('img', { name: '캐릭터 3D 미리보기' }).waitFor()
      const wardrobe = page.getByRole('group', { name: '직원 옷장' })
      const skin = await field('피부 색상').inputValue()
      const top = await field('상의').inputValue()
      const inventor = wardrobe.getByRole('button', { name: '별빛 발명가' })
      await inventor.click()
      assert.equal(await inventor.getAttribute('aria-pressed'), 'true')
      assert.equal(await field('머리').inputValue(), 'two-tone-pony')
      assert.equal(await field('상의').inputValue(), 'hoodie')
      assert.equal(await field('피부 색상').inputValue(), skin)
      await wardrobe.getByRole('checkbox', { name: '의상만 변경' }).check()
      assert.equal(await field('머리').inputValue(), 'mohawk')
      assert.equal(await field('상의').inputValue(), 'hoodie')
      assert.equal(await page.getByRole('checkbox', { name: 'bandana', exact: true }).isChecked(), true)
      await wardrobe.getByRole('button', { name: '선택 전으로' }).click()
      assert.equal(await field('상의').inputValue(), top)
      assert.equal(await field('상의 색상').inputValue(), '#88aacc')
      assert.equal(await field('자리').inputValue(), assignedDesk)
      await page.getByRole('button', { name: '착용 미리보기' }).click()
      await Promise.all([
        ...['hair/mohawk', 'facialHair/goatee', 'accessories/bandana'].map((part) =>
          viewer.waitForResponse((response) => response.url().endsWith('/' + part + '.glb') && response.ok(), {
            timeout: 60000,
          }),
        ),
        page.getByRole('button', { name: '에이전트 저장' }).click(),
      ])
      await page.getByText('에이전트를 저장했습니다.', { exact: true }).waitFor()
      assert.equal(await readFile(workerFile, 'utf8'), workerMarkdown)
      const saved = await office()
      assert.equal(saved.display.officeTheme, 'auto')
      assert.equal(saved.display.themeOutfits, false)
      assert.equal(saved.display.mascotDolls, false)
      const calendar = await (await page.request.get(demo.url + '/api/office/calendar')).json()
      assert.match(calendar.date, /^\d{4}-\d{2}-\d{2}$/)
      assert.ok(calendar.refreshAfterMs > 0 && calendar.refreshAfterMs <= 25*3600000)
      assert.equal(saved.display.monitorScreen, 'codex')
      assert.equal(saved.display.housingCutaway, 'off')
      const actor = saved.avatars['agent/r3-worker']
      assert.equal(actor.colors.top, '#88aacc')
      assert.ok(actor.colors.hair && actor.colors.hairAccent)
      assert.equal(actor.gowning, 'gown_wave')
      assert.equal(saved.world.items[assignedDesk].deskOwner, 'agent/r3-worker')
      await viewer.getByRole('button', { name: '사람 또는 장소 선택' }).click()
      const dialog = viewer.getByRole('dialog')
      await dialog.getByRole('combobox').selectOption('agent/r3-worker')
      await dialog.getByRole('button', { name: '위치 보기' }).click()
      await viewer.locator('.callout b').filter({ hasText: '수율 조사원' }).waitFor()
      await page.reload()
      await login(page, demo.adminPassword)
      await openAppearance(page)
      await field('머리').waitFor()
      assert.equal(await field('머리').inputValue(), 'mohawk')
      assert.equal(await field('수염').inputValue(), 'goatee')
      assert.equal(await field('자리').inputValue(), assignedDesk)
      assert.equal(await field('bandana').isChecked(), true)
      await choose('agent/office-researcher')
      await field('수염').selectOption('moustache')
      await page.getByRole('button', { name: '에이전트 저장' }).click()
      await page.getByText('에이전트를 저장했습니다.', { exact: true }).waitFor()
      const leader = (await office()).avatars['agent/office-researcher']
      assert.equal(leader.parts.facialHair, 'moustache')
      assert.equal(leader.legacySuit, saved.avatars['agent/office-researcher']?.legacySuit)
    },
  )
  await t.test(
    'drag/rotate/delete/undo a machine, resize meeting room, reload and inspect second viewer',
    async () => {
      try {
        await runDecorFlow(page, viewer)
      } finally {
        await viewer.close()
      }
    },
  )
  await t.test(
    'a question delegates to the edited worker and the mapped equipment receives the worker',
    async () => {
      await visit(page, 'animations')
      await page.getByText('고급', { exact: true }).click()
      await page.getByRole('textbox', { name: '규칙 1', exact: true }).fill('r3_catalog:*')
      await page.locator('.mapping-row select').first().selectOption('terminal')
      await page.getByLabel('편집할 활동').selectOption('terminal')
      const layout = await office()
      const line = layout.lines.find(line => line.id === 'cpkg')
      const [machine, equipment] = Object.entries(layout.world.items).find(([, item]) => line.bayIds.includes(item.bay) && item.oht)
      await page.getByLabel('주 작업 장소').fill(machine)
      await page.getByLabel('장소 1', { exact: true }).fill(machine)
      await save()
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.getByRole('link', { name: '현장으로 돌아가기' }).click()
      const residents = Object.values((await office()).world.items).filter(i => i.deskOwner)
      await page.getByText('사무실 ' + residents.length + '명', { exact: true }).waitFor()
      await page.getByLabel('후속 질문').fill('R3-DELEGATE 수율 자료를 조사해 주세요.')
      await page.getByLabel('후속 질문').press('Enter')
      await page.waitForFunction(
        async place => {
          const { scene } = await (await fetch('/api/snapshot')).json()
          return (
            scene.timeline.some((s) => s.kind === 'delegation') &&
            scene.assignments.some(
              (a) =>
                a.actor === 'agent/r3-worker' &&
                a.place === place &&
                a.spot &&
                a.status === 'succeeded',
            )
          )
        },
        machine,
        { timeout: 45000 },
      )
      const member = page.locator('.chat-entry[data-actor="agent/r3-worker"]')
      await page.locator('[data-kind=delegation]').getByText(/→ 수율 조사원에게 요청/).first().waitFor()
      await member.locator('.chat-reply').getByText('조회 결과를 확인했습니다.', { exact: true }).first().waitFor()
      const row = member.getByRole('button', { name: /r3_catalog\.catalog_search/ }).first()
      await row.click()
      assert.ok(await member.locator('.work-chip.chosen').count())
      await member.locator('.tool-list').getByText('r3_catalog.catalog_search', { exact: true }).waitFor()
      await page.getByRole('button', { name: '위치 보기', exact: true }).click()
      await page.waitForFunction(
        name =>
          document.querySelector('.callout small')?.textContent.includes(name) &&
          document.querySelector('.callout small')?.textContent.trim().endsWith('작업'),
        equipment.label,
        { timeout: 100000 },
      )
    },
  )
  if (!(await page.getByRole('navigation', { name: '설정 메뉴' }).isVisible()))
    await page.getByRole('button', { name: '관리자 설정' }).click()
  const shots = process.env.AGENT_OFFICE_SETTINGS_SCREENSHOTS
  if (shots)
    await t.test('all settings screens and agent appearance in both color schemes', async () => {
      await mkdir(shots, { recursive: true })
      for (const theme of ['light', 'dark']) {
        if ((await page.locator('html').getAttribute('data-theme')) !== theme)
          await page.getByRole('button', { name: theme === 'dark' ? '어두운 화면' : '밝은 화면' }).click()
        for (const slug of Object.keys(pages)) {
          await visit(page, slug)
          if (slug === 'agents') await page.locator('.r-row').filter({ hasText: 'r3-worker' }).first().click()
          if (slug === 'space') await page.getByRole('group', { name: '배치 지도' }).waitFor()
          await page.evaluate(() => document.fonts.ready)
          await page.screenshot({ path: join(shots, slug + '-' + theme + '.png'), animations: 'disabled' })
          if (slug === 'agents') {
            await openAppearance(page)
            await page.getByRole('img', { name: '캐릭터 3D 미리보기' }).waitFor()
            await page.screenshot({ path: join(shots, 'agents-appearance-' + theme + '.png') })
          }
        }
      }
    })
  await t.test('deleting a full-permission agent preserves both documents on a stale revision', async () => {
    const id = 'r6-delete'
    const key = 'agent/' + id
    const file = join(demo.project, '.opencode/agents', id + '.md')
    const markdown = [
      '---',
      'mode: subagent',
      'description: 삭제 충돌 검증',
      'permissions:',
      "  - action: '*'",
      "    resource: '*'",
      '    effect: allow',
      '---',
      '삭제 검증을 위한 에이전트입니다.',
      '',
    ].join('\n')
    await writeFile(file, markdown, { flag: 'wx' })
    const floor = await office()
    const deskId = Object.keys(floor.world.items).find(id => floor.world.items[id].deskOwner === key)
    assert.ok(deskId, 'the externally added agent has a reconciled desk')
    await visit(page, 'display')
    await visit(page, 'agents')
    const row = page.locator('[data-actor="' + key + '"]')
    await row.click()
    const section = (name) => page.getByRole('button', { name, exact: true }).click()
    await openAppearance(page)
    await page.getByLabel('표시 이름', { exact: true }).fill('충돌 시험')
    await page.getByRole('combobox', { name: '자리', exact: true }).selectOption(deskId)
    await section('에이전트 저장')
    await page.getByText('에이전트를 저장했습니다.', { exact: true }).waitFor()
    const assertAssignment = async () => {
      const current = await office()
      assert.equal(current.avatars[key]?.displayName, '충돌 시험')
      assert.equal(current.world.items[deskId].deskOwner, key)
    }
    const remove = async () => {
      page.once('dialog', (dialog) => dialog.accept())
      await section('에이전트 삭제')
    }

    const source = await fetch(demo.url + '/api/office')
    const external = await source.json()
    external.display.titles.teamName = '삭제 동시 편집 검증'
    const written = await fetch(demo.url + '/api/office', {
      method: 'PUT',
      headers: {
        authorization: 'Bearer ' + demo.adminPassword,
        'if-match': source.headers.get('etag'),
        'content-type': 'application/json',
      },
      body: JSON.stringify(external),
    })
    assert.equal(written.status, 200)
    await remove()
    await page.getByRole('button', { name: '초안 버리고 원본 다시 불러오기' }).waitFor()
    assert.equal(await readFile(file, 'utf8'), markdown)
    await assertAssignment()
    const files = Promise.withResolvers()
    await page.route('**/native/agents', async (route) => {
      await files.promise
      await route.continue()
    }, { times: 1 })
    try {
      await Promise.all([
        page.waitForRequest('**/native/agents'),
        section('초안 버리고 원본 다시 불러오기'),
      ])
      assert.equal(await row.count(), 0, 'agent selection waits for the native roster')
    } finally {
      files.resolve()
    }
    await row.click()
    await page.getByRole('button', { name: '에이전트 삭제', exact: true }).and(page.locator(':enabled')).waitFor()
    const changed = markdown + '외부 편집\n'
    await writeFile(file, changed)
    await remove()
    await page.getByRole('alert').filter({ hasText: '원본 파일이 변경됐습니다.' }).waitFor()
    assert.equal(await readFile(file, 'utf8'), changed)
    await assertAssignment()
    await section('되돌리기')
    await remove()
    await page.getByText('에이전트를 삭제했습니다.', { exact: true }).waitFor()
    const deleted = await office()
    assert.equal(deleted.avatars[key], undefined)
    assert.ok(!Object.values(deleted.world.items).some(item => item.deskOwner === key))
    assert.ok(!deleted.parts.some(p => p.memberIds.includes(key)))
    assert.equal(await row.count(), 0)
    await assert.rejects(readFile(file), { code: 'ENOENT' })
  })
  await t.test('deleting the created worker removes its desk assignment and restores the two-agent menu', async () => {
    const key = 'agent/r3-worker'
    const before = await office()
    const desk = Object.keys(before.world.items).find(id => before.world.items[id].deskOwner === key)
    assert.ok(desk)
    await page.locator('[data-actor="' + key + '"]').click()
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: '에이전트 삭제' }).click()
    await page.getByText('에이전트를 삭제했습니다.', { exact: true }).waitFor()
    const roster = ['agent/office-analyst', 'agent/office-researcher']
    assert.deepEqual(await page.locator('.r-list [data-actor]').evaluateAll(rows =>
      rows.map(row => row.dataset.actor).sort()), roster)
    const after = await office()
    assert.deepEqual(after.parts.flatMap(p => p.memberIds).sort(), roster)
    assert.equal(after.avatars[key], undefined)
    assert.ok(!Object.values(after.world.items).some(item => item.deskOwner === key))
    assert.ok(!Object.values(after.activities).some(a => a.owner === key))
    await assert.rejects(readFile(join(demo.project, '.opencode/agents/r3-worker.md')), { code: 'ENOENT' })
  })
  await t.test('stale office edit preserves the draft and privacy hides history', async () => {
    await visit(page, 'display')
    await page.getByLabel('제품명').fill('충돌 초안')
    const response = await fetch(demo.url + '/api/office')
    const edited = await response.json()
    edited.display.titles.teamName = '다른 편집자'
    const write = await fetch(demo.url + '/api/office', {
      method: 'PUT',
      headers: {
        authorization: 'Bearer ' + demo.adminPassword,
        'if-match': response.headers.get('etag'),
        'content-type': 'application/json',
      },
      body: JSON.stringify(edited),
    })
    assert.equal(write.status, 200)
    await page.getByRole('button', { name: '변경 저장' }).click()
    await page.getByRole('button', { name: '초안 버리고 원본 다시 불러오기' }).waitFor()
    assert.equal(await page.getByLabel('제품명').inputValue(), '충돌 초안')
    await visit(page, 'privacy')
    await page.getByRole('switch').uncheck()
    await save()
    assert.equal((await fetch(demo.url + '/api/conversations')).status, 403)
    await page.getByRole('link', { name: '현장으로 돌아가기' }).click()
    const thread = page.locator('.chat-thread')
    await thread.locator('.work-chip').first().waitFor()
    assert.equal(await thread.locator('.chat-question, .chat-reply').count(), 0)
    assert.doesNotMatch(await thread.innerText(), /R3-DELEGATE|조회 결과를 확인했습니다/)
  })
  for (const local of [true, false]) {
    await t.test(
      local ? 'unset password makes settings read-only' : 'URL-only settings remain read-only after login',
      async () => {
        const bridge = await demo.readOnlyBridge(local)
        const ro = await context.newPage()
        try {
          await ro.goto(bridge.url + '/settings/display')
          if (!local) await login(ro, demo.adminPassword)
          await ro
            .locator('.read-only')
            .filter({ hasText: local ? 'AGENT_OFFICE_ADMIN_PASSWORD' : '외부 URL' })
            .waitFor()
          assert.ok(await ro.getByLabel('제품명').isDisabled())
          await visit(ro, 'connections')
          await ro.getByRole('button', { name: '프로젝트 설정 보기' }).click()
          await ro.getByLabel('기본 URL', { exact: true }).waitFor()
          assert.ok(await ro.getByLabel('기본 URL', { exact: true }).isDisabled())
          if (local) {
            assert.equal(await ro.getByRole('dialog').count(), 0)
            await ro.getByRole('link', { name: '현장으로 돌아가기' }).click()
            await ro.getByRole('button', { name: '관리자 설정' }).click()
            await ro.getByRole('heading', { name: '에이전트', exact: true, level: 1 }).waitFor()
            assert.ok(await ro.getByRole('button', { name: '관리자 로그인' }).isDisabled())
            assert.equal(await ro.getByRole('dialog').count(), 0)
          }
        } finally {
          await ro.close()
          const closing = bridge.close()
          bridge.server.closeAllConnections()
          await closing
        }
      },
    )
  }
  assert.deepEqual(errs, [])
})
