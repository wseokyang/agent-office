import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { avatarPartPaths, savedLook } from '@agent-office/scene/avatar'
import { assertOffice, createDefaultOffice } from '@agent-office/world'
import { officeAppearance, officeAssignment } from '../src/runtime-forms.ts'
import { dress, officeLooks, wearing } from '../src/office-looks.ts'

const assets = new URL('../../../assets/runtime/characters/', import.meta.url)
const catalog = JSON.parse(readFileSync(new URL('avatar-catalog.json', assets), 'utf8'))

test('the wardrobe saves through the existing avatar schema and every garment and suit can load', () => {
  const actor = 'agent/wardrobe'
  const office = createDefaultOffice([actor])
  office.avatars[actor] = { displayName: '수율 담당', preset: 'query', gowning: 'gown_wave', colors: { skin: '#765039' } }
  const base = officeAppearance(office, actor)
  assert.equal(new Set(officeLooks.map(s => s.name)).size, 8)
  for (const style of officeLooks) {
    const dressed = { ...base, ...dress(base, style, false) }
    const next = officeAssignment(office, actor, dressed)
    assertOffice(next)
    const saved = officeAppearance(next, actor)
    const look = savedLook(catalog, saved)
    assert.equal(look.colors.skin, base.colors.skin)
    for (const field of ['desk', 'displayName', 'preset', 'gowning']) assert.equal(saved[field], base[field])
    assert.ok(wearing(look, style, false))
    for (const suited of [false, true]) {
      for (const path of avatarPartPaths(look, suited, catalog.suits[look.top].overlay)) {
        assert.ok(existsSync(new URL('parts/' + path + '.glb', assets)), path)
      }
    }
  }
})

test('outfit-only choices preserve custom face, hair, body and accessories without mutating the draft', () => {
  const base = {
    preset: 'research',
    parts: { hair: 'wolf-cut', body: 'broad', mouth: 'calm', facialHair: 'goatee', accessories: ['cap'] },
    colors: { skin: '#EE9966', hair: '#7B5241', hairAccent: '#E37223', accessory: '#7A7968' },
  }
  const original = structuredClone(base)
  for (const style of officeLooks) {
    const result = dress(base, style, true)
    const look = savedLook(catalog, { ...base, ...result })
    assert.ok(wearing(look, style, true))
    assert.ok(!wearing(look, style, false))
    for (const [key, value] of Object.entries(base.parts)) assert.deepEqual(look[key], value)
    for (const [key, value] of Object.entries(base.colors)) assert.equal(look.colors[key], value)
    const full = dress(base, style, false)
    full.parts.accessories.splice(0)
    assert.ok(style.parts.accessories.length)
  }
  assert.deepEqual(base, original)
})
