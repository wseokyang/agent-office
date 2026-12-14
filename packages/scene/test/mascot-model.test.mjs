import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, Color, Raycaster, Vector3 } from 'three'
import { mascots } from '@agent-office/world/scene'
import { createMascotModel } from '../dist/mascot-model.js'

const teal = '#229fa4'
const all = Object.keys(mascots)
const props = { happy: 'affection', alert: 'alert', eat: 'bowl', play: 'toy' }

function visibleBounds(group) {
  const box = new Box3()
  group.updateMatrixWorld(true)
  group.traverseVisible((obj) => {
    if (obj.isMesh && obj.name !== 'contact') box.union(new Box3().setFromObject(obj, true))
  })
  return box
}

test('four original rigs grow in stages, accept accent colours and release their own GPU resources', () => {
  assert.deepEqual([...all].sort(), ['bot', 'cat', 'dog', 'wafer'])
  const tint = new Color(teal)
  for (const kind of all) {
    for (const level of [1, 2, 3, 4, 5]) {
      const pet = createMascotModel(kind, teal, level)
      const group = pet.group
      const bounds = visibleBounds(group)
      assert.ok(bounds.max.y > 1 && bounds.max.y < 1.4)
      assert.ok(Math.abs(bounds.min.y) < 0.05 || kind === 'wafer')
      assert.equal(!!group.getObjectByName('bow'), level >= 3)
      assert.equal(!!group.getObjectByName('blossom'), level >= 4)
      assert.equal(!!group.getObjectByName('crown'), level >= 5)
      const resources = new Set()
      let draws = 0,
        painted = false
      group.traverse((obj) => {
        if (!obj.isMesh) return
        resources.add(obj.geometry)
        resources.add(obj.material)
        const colors = obj.geometry.getAttribute('color')
        for (let i = 0; colors && i < colors.count && !painted; i++)
          painted = Math.abs(colors.getX(i) - tint.r) + Math.abs(colors.getY(i) - tint.g) + Math.abs(colors.getZ(i) - tint.b) < 1e-5
      })
      group.traverseVisible((obj) => {
        if (obj.isMesh) draws++
      })
      assert.ok(painted)
      assert.ok(draws <= 18, 'bounded idle draw calls')
      let freed = 0
      for (const r of resources) r.addEventListener('dispose', () => freed++)
      pet.dispose()
      pet.dispose()
      assert.equal(freed, resources.size)
      assert.equal(group.children.length, 0)
    }
  }
})

test('moods activate only the associated props, preserve world placement and remain stationary with reduced motion', () => {
  for (const kind of all) {
    const pet = createMascotModel(kind, teal, 5)
    const { group } = pet
    const pose = () => {
      const transforms = []
      group.updateMatrixWorld(true)
      group.traverseVisible((obj) => transforms.push(...obj.matrixWorld.elements))
      return transforms
    }
    for (const mood of ['idle', 'walk', 'watch', 'sleep', ...Object.keys(props)]) {
      pet.update(mood, 0.1, false)
      const first = pose()
      pet.update(mood, 0.4, false)
      assert.notDeepEqual(first, pose())
      assert.deepEqual(group.position.toArray(), [0, 0, 0])
      for (const [action, prop] of Object.entries(props)) assert.equal(group.getObjectByName(prop).visible, mood === action)
      assert.equal(group.getObjectByName('eyes').visible, mood !== 'sleep')
      const extent = visibleBounds(group)
      assert.ok(extent.min.y >= -0.002 && extent.max.y < 1.75, kind + ' ' + mood)
      pet.update(mood, 3, true)
      const still = pose()
      pet.update(mood, 40, true)
      assert.deepEqual(still, pose())
    }
    pet.dispose()
  }
})

test('a stowed energy tray does not intercept a floor click', () => {
  const model = createMascotModel('bot', teal, 5)
  const ray = new Raycaster(new Vector3(0, 2, 0.64), new Vector3(0, -1, 0))
  for (const mood of ['idle', 'eat', 'watch']) {
    model.update(mood, 0, true)
    model.group.updateMatrixWorld(true)
    assert.equal(ray.intersectObject(model.group, true).length > 0, mood === 'eat')
  }
  model.dispose()
})
