import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { loadModel } from '../dist/models.js';
function mockAssets(t) {
  globalThis.document = { baseURI: 'https://office.invalid/' };
  globalThis.location = new URL(document.baseURI);
  const NativeRequest = globalThis.Request;
  t.mock.method(globalThis, 'Request', class extends NativeRequest {
    constructor(input, options) { super(new URL(input, 'https://office.invalid'), options); }
  });
  globalThis.ProgressEvent ??= class ProgressEvent {};
  const requests = [];
  t.mock.method(globalThis, 'fetch', async request => {
    const path = new URL(request.url).pathname;
    requests.push(path);
    return new Response(readFileSync(new URL('../../../assets/runtime/' + path.slice('/assets/'.length), import.meta.url)));
  });
  return requests;
}

test('two placements of an authored clock share a download and independently tint and animate', async t => {
  const { OfficeFurnitureModels } = await import('../dist/props/furniture-models.js');
  const requests = mockAssets(t);
  const furniture = new OfficeFurnitureModels(() => {});
  const first = new THREE.Group(), second = new THREE.Group();
  const path = '/assets/furniture/wallClock.glb';
  const gltf = await loadModel(path);
  function paints(root) {
    const result = new Map();
    root.traverse(node => {
      if (node.isMesh) for (const material of [node.material].flat()) {
        result.set(material.name, '#' + material.color.getHexString());
      }
    });
    return result;
  }
  const originals = paints(gltf.scene);
  const [name, color] = [...originals].find(([name]) => name !== 'Accent');
  await Promise.all([
    furniture.add(first, 'wallClock', { colors: { [color]: '#123456' }, accent: '#efba19', scale: [2, 1, 3] }),
    furniture.add(second, 'wallClock'),
  ]);
  assert.deepEqual(requests, [path]);
  assert.deepEqual(first.scale.toArray(), [2, 1, 3]);
  assert.equal(paints(first).get(name), '#123456');
  assert.equal(paints(first).get('Accent'), '#efba19');
  assert.deepEqual(paints(second), originals);
  const pose = () => {
    const values = [];
    first.traverse(node => values.push(...node.quaternion.toArray()));
    return values;
  };
  const rest = pose();
  furniture.update(1.0, true);
  assert.deepEqual(pose(), rest, 'reduced motion freezes the clock');
  furniture.update(1.0, false);
  assert.notDeepEqual(pose(), rest, 'the clock hands advance');
});

test('the gate clip clears the passage, reverses on approach and snaps with reduced motion', async t => {
  const { SpeedGate } = await import('../dist/speed-gate.js');
  mockAssets(t);
  const mount = new THREE.Group();
  const gate = new SpeedGate(mount, () => {});
  await loadModel('/assets/furniture/speedGate.glb');
  const wings = ['WingLeft', 'WingRight'].map(name => mount.getObjectByName(name));
  function clearance() {
    const bounds = wings.map(wing => new THREE.Box3().setFromObject(wing, true));
    return bounds[1].min.x - bounds[0].max.x;
  }
  const closed = clearance();
  assert.ok(closed < 0.1);
  gate.update(true, 1, false);
  const open = clearance();
  assert.ok(open > 1, 'more than one metre of clear passage');
  gate.update(false, 0.25, false);
  const closing = clearance();
  assert.ok(closing > closed && closing < open);
  gate.update(true, 0.1, false);
  assert.ok(clearance() > closing);
  gate.update(false, 0, true);
  assert.equal(clearance(), closed);
  gate.update(true, 0, true);
  assert.equal(clearance(), open);
});

test('the two lobby sculptures fit their catalog bounds and share a desk-scale doll design', async t => {
  mockAssets(t);
  const { world } = JSON.parse(readFileSync(new URL('../../world/data/office.json', import.meta.url)));
  for (const name of ['query-launcher', 'wren']) {
    const item = world.items[name + '-statue'];
    const statue = await loadModel(item.asset);
    const bounds = new THREE.Box3().setFromObject(statue.scene, true);
    const [l, n, r, s] = item.footprint;
    const tolerance = .001; // Millimetre precision after Meshopt quantization.
    assert.ok(bounds.min.x >= l-tolerance && bounds.min.z >= n-tolerance);
    assert.ok(bounds.max.x <= r+tolerance && bounds.max.z <= s+tolerance);
    assert.ok(bounds.max.y >= 1.2 && bounds.max.y <= 1.5);
    for (const variant of ['doll', 'winter']) {
      const doll = await loadModel('/assets/seasons/' + name + '-' + variant + '.glb');
      assert.ok(doll.parser.json.extensionsRequired.includes('EXT_meshopt_compression'));
      const size = new THREE.Box3().setFromObject(doll.scene, true).getSize(new THREE.Vector3());
      assert.ok(size.y > .2 && size.y < .32);
    }
  }
});

test('winter tree lamps follow twilight and both rocket displays freeze their plume under reduced motion', async t => {
  mockAssets(t);
  const { createDefaultOffice } = await import('@agent-office/world');
  const { themeAnchors } = await import('@agent-office/world/scene');
  const { seasonalDecor } = await import('../dist/season-decor.js');
  const office = createDefaultOffice(['agent/a', 'agent/b']);
  const scene = new THREE.Scene();
  const decor = seasonalDecor(scene, office, 'winter', () => {});
  t.after(() => decor.dispose());
  // Initial lighting can arrive before the compressed GLBs finish loading.
  decor.setLampPower(1);
  await Promise.all(themeAnchors(office, 'winter').map(a => loadModel('/assets/seasons/' + a.asset + '.glb')));
  const meshes = [];
  scene.traverse(o => { if (o.isMesh) meshes.push(o); });
  const bulb = meshes.find(o => ['tree', 'big-tree'].includes(o.name) && o.material.name === 'Warm bulbs');
  const sprigs = meshes.filter(o => o.name === 'winter-sprig');
  const sprigCount = themeAnchors(office, 'winter').filter(a => a.asset === 'winter-sprig').length;
  assert.ok(sprigCount > 1);
  assert.equal(sprigs.length, 1);
  assert.equal(sprigs[0].count, sprigCount);
  const night = bulb.material.emissiveIntensity;
  decor.setLampPower(0);
  assert.ok(bulb.material.emissiveIntensity < night);

  const source = (await loadModel('/assets/seasons/query-launcher-statue.glb')).scene;
  const statue = source.clone(true);
  const core = root => {
    let found;
    root.traverse(o => { if (o.material?.name === 'Exhaust core') found = o; });
    return found;
  };
  statue.traverse(o => { if (o.isMesh) decor.attachPlume(o); });
  const doll = meshes.find(o => o.name === 'query-launcher-winter' && o.material.name === 'Exhaust core');
  const snapshot = () => [doll.material.emissiveIntensity, doll.morphTexture.source.data.data[1],
    core(statue).material.emissiveIntensity, core(statue).morphTargetInfluences[0]];
  const rest = snapshot();
  decor.update(.16, false);
  const animated = snapshot();
  assert.ok(animated.every((v, i) => v !== rest[i]));
  assert.equal(core(source).morphTargetInfluences[0], 0);
  assert.equal(core(source).material.emissiveIntensity, rest[2]);
  decor.update(1, true);
  const staticPose = snapshot();
  decor.update(1, true);
  assert.deepEqual(snapshot(), staticPose);
});

test('seasonal desk models clear the rendered workstation equipment, name card and mascots', async t => {
  mockAssets(t);
  const { buildFurnitureProp } = await import('../dist/furniture.js');
  const { deskAccessories } = await import('../dist/props/catalog.js');
  const { createDefaultOffice } = await import('@agent-office/world');
  const { themeAnchors, local } = await import('@agent-office/world/scene');
  const ids = new Map();
  for (let i = 0; ids.size < 15 && i < 1000; i++) {
    const id = 'agent/desk-' + i;
    const { left, right } = deskAccessories(id);
    ids.set(left + '/' + right, id);
  }
  assert.equal(ids.size, 15);
  const office = createDefaultOffice([...ids.values()]);
  const desks = Object.values(office.world.items).filter(item => item.deskOwner);
  const equipment = new Map();
  for (const desk of desks) {
    const mount = new THREE.Group();
    buildFurnitureProp(mount, { type: 'workstation' }, desk.deskOwner, {},
      (w,h) => new THREE.Mesh(new THREE.PlaneGeometry(w,h)), new THREE.MeshStandardMaterial());
    mount.updateMatrixWorld(true);
    const props = [];
    mount.traverse(mesh => {
      if (!mesh.isMesh) return;
      mesh.geometry.computeBoundingBox();
      const count = mesh.isInstancedMesh ? mesh.count : 1;
      for (let i = 0; i < count; i++) {
        const matrix = new THREE.Matrix4();
        if (mesh.isInstancedMesh) mesh.getMatrixAt(i, matrix);
        const box = mesh.geometry.boundingBox.clone().applyMatrix4(matrix.premultiply(mesh.matrixWorld));
        if (box.max.y > .856) props.push(box);
      }
    });
    // Horizontal name card on the front left of each pod workstation.
    props.push(new THREE.Box3(new THREE.Vector3(-1.19,.888,.315), new THREE.Vector3(-.21,.892,.525)));
    equipment.set(desk, props);
  }

  for (const theme of ['spring','summer','autumn','winter']) {
    const anchors = themeAnchors(office, theme);
    const dolls = [];
    for (const desk of desks) {
      const onDesk = anchors.filter(a => {
        const [x,y,z] = local(a.position, desk.pose, desk.scale);
        return a.room === desk.room && Math.abs(y-.856)<.001 && Math.abs(x)<1.25 && Math.abs(z)<.565;
      });
      const bounds = [];
      for (const a of onDesk) {
        const model = await loadModel('/assets/seasons/'+a.asset+'.glb');
        const scale = a.scale.map((n,i) => n/(desk.scale?.[i] ?? 1));
        const position = local(a.position, desk.pose, desk.scale);
        const box = new THREE.Box3().setFromObject(model.scene,true).applyMatrix4(
          new THREE.Matrix4().makeScale(...scale).setPosition(...position));
        if (a.asset.startsWith('query-launcher-') || a.asset.startsWith('wren-')) {
          dolls.push(a.asset);
          assert.deepEqual(scale, [1.5, 1.5, 1.5]);
          assert.ok(Math.abs(box.min.y - .855) < .002, a.asset + ' must touch the desktop');
        }
        bounds.push(box);
        assert.ok(box.min.x >= -1.25 && box.max.x <= 1.25 && box.min.z >= -.565 && box.max.z <= .565,
          a.asset+' overhangs '+desk.deskOwner);
        assert.ok(equipment.get(desk).every(prop => !prop.intersectsBox(box)), a.asset+' intersects '+desk.deskOwner);
      }
      assert.ok(bounds.length === 1 || bounds.length === 2);
      if (bounds.length === 2) assert.ok(!bounds[0].intersectsBox(bounds[1]), 'mascot overlaps seasonal item');
    }
    const variant = theme === 'winter' ? 'winter' : 'doll';
    assert.deepEqual(dolls.sort(), ['query-launcher-' + variant, 'query-launcher-' + variant, 'wren-' + variant]);
  }
});

test('new and saved catalog dolls render 1.5 times their authored size with matching collision bounds', async t => {
  mockAssets(t);
  document.createElement = () => ({ getContext: () => ({ fillRect() {} }) });
  const { buildSite } = await import('../dist/site.js');
  const { placeItems, scaleSeasonalItem } = await import('@agent-office/world/decor');
  const { itemBounds, seasonalTemplates } = await import('@agent-office/world/scene');
  let office = {
    display: { autoDecor: false }, parts: [], lines: [],
    world: { rooms: { office: { kind: 'office', bounds: [-2, -2, 16, 2] } }, walls: {}, bays: {}, items: {} },
  };
  const dolls = seasonalTemplates('office').filter(i => /^(query-launcher|wren)-(doll|winter)$/.test(i.type));
  const placed = [];
  for (const [index, template] of dolls.entries()) {
    const x = index * 4;
    office.world.items['desk-' + index] = {
      type: 'desk', room: 'office', pose: [x, 0, 0, 0], footprint: [-1.2, -.62, 1.2, .62],
      capabilities: [], workSpots: [], tags: [],
    };
    const { office: updated, ids: [id] } = placeItems(office, { ...template, seasonVisibility: 'always' }, x, 0, true);
    office = updated;
    const authoredFootprint = template.type.startsWith('wren') ? [-.16, -.07, .11, .07] : [-.08, -.05, .08, .05];
    assert.deepEqual(template.footprint, authoredFootprint.map(n => n * 1.5));
    placed.push({ id, authoredFootprint, factor: 1 });
  }
  assert.equal(placed.length, 4);
  // A pre-existing item keeps its size adjustment and receives the new asset footprint.
  const saved = placed[0];
  saved.factor = .8;
  office.world.items[saved.id].footprint = saved.authoredFootprint;
  office = scaleSeasonalItem(office, saved.id, saved.factor);

  const site = buildSite(new THREE.Scene(), office, () => {});
  t.after(() => site.dispose());
  for (const { id, authoredFootprint, factor } of placed) {
    const item = office.world.items[id];
    const { scene: authored } = await loadModel(item.asset);
    const mount = site.entities.get(id);
    const size = new THREE.Box3().setFromObject(mount, true).getSize(new THREE.Vector3());
    const original = new THREE.Box3().setFromObject(authored, true).getSize(new THREE.Vector3());
    for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(size[axis] / original[axis] - 1.5 * factor) < 1e-6);
    assert.ok(Math.abs(new THREE.Box3().setFromObject(mount, true).min.y - 1.0275) < .002);
    const x = item.pose[0];
    const expected = authoredFootprint.map((n, i) => n * 1.5 * factor + (i % 2 ? 0 : x));
    itemBounds(item).forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-6));
  }
});

test('the catalog Christmas tree fits below the office ceiling with a wide skirt and warm bulbs', async t => {
  mockAssets(t);
  const { scene } = await loadModel('/assets/seasons/big-tree.glb');
  const size = new THREE.Box3().setFromObject(scene, true).getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.y - 2.9) < .01 && size.x > 1.9);
  let triangles = 0, lit = false;
  scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    triangles += mesh.geometry.index.count / 3;
    if (mesh.material.name === 'Warm bulbs') lit = mesh.material.emissive.getHex() !== 0;
  });
  assert.ok(triangles < 25000 && lit);
});

test('portrait figures are static, correctly sized, and remain independent of staff and seasons', async t => {
  mockAssets(t);
  const { createDefaultOffice } = await import('@agent-office/world');
  const { figureHeight, seasonalTemplates, seasonalVisible } = await import('@agent-office/world/scene');
  const { placeItems, scaleSeasonalItem } = await import('@agent-office/world/decor');
  const office = createDefaultOffice();
  const figures = seasonalTemplates('office').filter(item => item.tags.includes('figure'));
  assert.deepEqual(figures.map(i => i.type).sort(), ['trump-desk', 'trump-floor']);
  assert.equal(Object.values(office.world.items).some(i => i.tags.includes('figure')), false);
  const [x, , z] = office.world.items['meeting-table'].pose;
  for (const item of figures) {
    const desk = item.type === 'trump-desk';
    const height = desk ? .48 : 1.82;
    const model = await loadModel(item.asset);
    assert.deepEqual(model.animations, []);
    assert.equal(figureHeight(item), height);
    const box = new THREE.Box3().setFromObject(model.scene, true);
    assert.ok(Math.abs(box.min.y) < .001 && Math.abs(box.max.y - height) < .001);
    const [west, north, east, south] = item.footprint;
    assert.ok(box.min.x >= west && box.min.z >= north && box.max.x <= east && box.max.z <= south);
    let faces = 0;
    model.scene.traverse(node => {
      if (!node.isMesh) return;
      assert.ok(!node.isSkinnedMesh && !node.morphTargetInfluences);
      assert.ok(node.geometry.attributes.color && node.geometry.attributes.normal);
      faces += node.geometry.index.count / 3;
    });
    assert.ok(faces > 0 && faces < 32000);
    for (const season of ['default', 'spring', 'summer', 'autumn', 'winter'])
      assert.equal(seasonalVisible(item, season), true);
    const { office: next, ids: [id] } = placeItems(office, item, desk ? x - .5 : x - 4, z, true);
    assert.equal(next.world.items[id].pose[1], desk ? .881 : .02);
    const resized = scaleSeasonalItem(next, id, 1.25);
    assert.equal(figureHeight(resized.world.items[id]), height * 1.25);
    assert.deepEqual(resized.parts, office.parts);
    assert.deepEqual(resized.avatars, office.avatars);
  }
});
