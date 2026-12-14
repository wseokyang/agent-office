// Pack only the static collectibles. Rebuilding a season never rewrites this group.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { dedup, getBounds, meshopt, prune, simplify, weld } from '@gltf-transform/functions'
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer'
import sharp from 'sharp'

const raw = process.argv[2]
assert(raw, 'Pass the directory of raw trump-figure.py exports.')
const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = 'assets/runtime/seasons'
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder,
})
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready])

const output = new Map()
for (const [name, height, ratio] of [['trump-desk', .48, .25], ['trump-floor', 1.82, .32]]) {
  const doc = await io.read(join(raw, name + '.glb'))
  await doc.transform(
    weld(), dedup(), prune(),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: .0016 }),
    meshopt({ encoder: MeshoptEncoder, level: 'high' }),
  )
  const bytes = await io.writeBinary(doc)
  assert(bytes.length < 150000, name + ' exceeds the prop size budget')
  const packed = (await io.readBinary(bytes)).getRoot()
  assert.equal(packed.listAnimations().length, 0)
  assert.equal(packed.listSkins().length, 0)
  assert.equal(packed.listMeshes().length, 1)
  assert(packed.listExtensionsRequired().some(e => e.extensionName === 'EXT_meshopt_compression'))
  assert(packed.listMeshes()[0].listPrimitives().every(p =>
    p.getAttribute('COLOR_0') && p.getAttribute('NORMAL') && !p.listTargets().length))
  const { min, max } = getBounds(packed.listScenes()[0])
  assert(Math.abs(min[1]) < .0005 && Math.abs(max[1] - height) < .0005)
  const image = await readFile(join(raw, name + '.webp'))
  const meta = await sharp(image).metadata()
  assert(meta.hasAlpha && meta.width === 256 && meta.height === 256)
  output.set(name + '.glb', bytes)
  output.set(name + '.webp', image)
  console.log(name, bytes.length, 'bytes', min.map(x => x.toFixed(4)), max.map(x => x.toFixed(4)))
}

const manifest = join(root, 'assets/tools/sources.json')
const sources = JSON.parse(await readFile(manifest))
const files = {}
for (const [file, bytes] of output) {
  files[file] = createHash('sha256').update(bytes).digest('hex')
  await writeFile(join(root, directory, file), bytes)
}
sources.figures = {
  title: '사무실 인물 피규어',
  author: 'Agent Office',
  credit: 'Original static meshes sculpted for Agent Office',
  generator: 'assets/tools/trump-figure.py',
  repositoryDirectory: directory,
  files,
}
await writeFile(manifest, JSON.stringify(sources, null, 2) + '\n')
