import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { MascotKind, PetMood } from '@agent-office/world/scene'

type Vec = [number, number, number]
const cream = '#fff5dd',
  ink = '#202838',
  coral = '#ff897f',
  gold = '#ffba35'
const white = '#fcffff',
  mint = '#7bffdb',
  slate = '#344965'
const tau = 2 * Math.PI,
  { sin, cos, PI } = Math
const sides = [-1, 1]

function joint(parent: T.Group, name: string, x = 0, y = 0, z = 0) {
  const child = new T.Group()
  child.name = name
  child.position.set(x, y, z)
  parent.add(child)
  return child
}

function prism(points: [number, number][], depth: number, bevel: number) {
  const outline = new T.Shape(points.map((p) => new T.Vector2(...p)))
  return new T.ExtrudeGeometry(outline, {
    depth,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 2,
  }).translate(0, 0, -depth / 2)
}

// Bake the many small markings, whiskers and dies into a single draw per rigid
// joint. Local pivots remain available to animate the head, ears, feet and tail.
class Parts {
  private pieces = new Map<T.Group, T.BufferGeometry[]>()
  private unit = {
    ball: new T.SphereGeometry(1, 16, 12),
    bead: new T.SphereGeometry(1, 10, 7),
    shell: new RoundedBoxGeometry(2, 2, 2, 2, 0.55),
    box: new T.BoxGeometry(2, 2, 2),
    drum: new T.CylinderGeometry(1, 1, 2, 32),
    star: prism(
      Array.from({ length: 10 }, (_, i) => {
        const radius = i % 2 ? 0.47 : 0.95
        return [radius * sin((i * PI) / 5), radius * cos((i * PI) / 5)]
      }),
      0.28,
      0.06,
    ),
  }

  add(
    parent: T.Group,
    shape: keyof Parts['unit'] | T.BufferGeometry,
    paint: string | T.Color,
    size: Vec,
    at: Vec,
    [x, y, z]: Vec = [0, 0, 0],
  ) {
    const source = typeof shape === 'string' ? this.unit[shape] : shape
    const part = source.index ? source.toNonIndexed() : source.clone()
    part
      .scale(...size)
      .rotateX(x)
      .rotateY(y)
      .rotateZ(z)
      .translate(...at)
    part.deleteAttribute('uv')
    const count = part.getAttribute('position').count,
      color = new T.Color(paint)
    const colors = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) color.toArray(colors, 3 * i)
    part.setAttribute('color', new T.BufferAttribute(colors, 3))
    const list = this.pieces.get(parent) ?? []
    list.push(part)
    this.pieces.set(parent, list)
  }

  finish() {
    const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 })
    const geometries: T.BufferGeometry[] = []
    for (const [parent, pieces] of this.pieces) {
      const geometry = mergeGeometries(pieces)!
      geometries.push(geometry)
      const mesh = new T.Mesh(geometry, material)
      // The office bakes stationary shadows. Only the contact disk should
      // travel with a walking pet. Hidden props must never steal a click.
      mesh.receiveShadow = true
      mesh.raycast = (ray, hits) => {
        if (parent.visible) T.Mesh.prototype.raycast.call(mesh, ray, hits)
      }
      parent.add(mesh)
      pieces.forEach((piece) => piece.dispose())
    }
    this.pieces.clear()
    Object.values(this.unit).forEach((geometry) => geometry.dispose())
    return () => {
      material.dispose()
      geometries.forEach((geometry) => geometry.dispose())
    }
  }
}

function animal(parts: Parts, body: T.Group, head: T.Group, dog: boolean, accent: string) {
  const ginger = dog ? '#db782c' : '#ed963c',
    coal = '#43414a'
  const coat = dog ? ginger : cream
  parts.add(body, 'ball', coat, [0.285, 0.26, 0.407], [0, 0, -0.035])
  parts.add(body, 'ball', cream, [0.265, 0.207, 0.297], [0, -0.063, 0.056])
  if (!dog) {
    parts.add(body, 'ball', coal, [0.188, 0.12, 0.16], [-0.097, 0.14, -0.156])
    parts.add(body, 'ball', ginger, [0.115, 0.163, 0.16], [0.179, 0.045, -0.206])
  }
  parts.add(body, 'ball', accent, [0.305, 0.082, 0.26], [0, 0.062, 0.12], [0.2, 0, 0])
  parts.add(head, 'ball', coat, [0.36, 0.304, 0.3], [0, 0, 0])
  if (dog) {
    parts.add(head, 'ball', cream, [0.087, 0.273, 0.095], [0, 0.028, 0.19])
    parts.add(head, 'ball', cream, [0.313, 0.158, 0.24], [0, -0.099, 0.078])
  } else {
    parts.add(head, 'ball', ginger, [0.214, 0.174, 0.224], [-0.16, 0.093, 0.018], [0, 0, -0.25])
    parts.add(head, 'ball', coal, [0.19, 0.156, 0.226], [0.183, 0.103, 0.02], [0, 0, 0.3])
  }
  const ears = sides.map((s) => {
    const ear = joint(head, 'ear-' + s, s * 0.215, 0.164, -0.01)
    const shell = prism(
      [
        [-0.13, 0],
        [0.13, 0],
        [0.097, 0.15],
        [0.03, 0.242],
        [-0.019, 0.237],
        [-0.107, 0.09],
      ],
      0.042,
      0.035,
    )
    const inner = prism(
      [
        [-0.083, 0.018],
        [0.082, 0.018],
        [0.051, 0.125],
        [0.008, 0.193],
        [-0.054, 0.084],
      ],
      0.004,
      0.007,
    )
    parts.add(ear, shell, dog || s < 0 ? ginger : coal, [1, dog ? 1.04 : 0.99, 1], [0, 0, 0])
    parts.add(ear, inner, '#f09985', [1, dog ? 1.04 : 0.99, 1], [0, 0.015, 0.056])
    shell.dispose()
    inner.dispose()
    if (dog) parts.add(head, 'bead', cream, [0.042, 0.025, 0.015], [s * 0.14, 0.105, 0.247], [0, 0.4 * s, 0.15 * s])
    if (!dog)
      for (const k of [-1, 1]) {
        parts.add(head, 'box', coal, [0.085, 0.006, 0.005], [s * 0.319, -0.083 + 0.031 * k, 0.161], [0, 0.5 * s, k * s * 0.2])
      }
    parts.add(head, 'bead', cream, [0.091, 0.064, 0.054], [s * 0.06, -0.083, 0.277])
    return ear
  })
  parts.add(head, 'bead', dog ? ink : '#bd6356', dog ? [0.057, 0.037, 0.035] : [0.038, 0.026, 0.022], [0, -0.053, 0.329])
  if (dog) parts.add(head, 'bead', '#fd726e', [0.039, 0.047, 0.024], [0, -0.14, 0.291])
  const paws = [-1, 1].flatMap((front) =>
    sides.map((s) => {
      const paw = joint(body, 'paw-' + front + '-' + s, s * 0.165, -0.045, 0.22 * front - 0.025)
      parts.add(paw, 'bead', dog || (front === 1 && s < 0) ? ginger : cream, [0.096, 0.139, 0.092], [0, -0.111, 0])
      parts.add(paw, 'bead', cream, [0.105, 0.074, 0.122], [0, -0.236, 0.026])
      return { paw, phase: front * s, front, s }
    }),
  )
  const tail = joint(body, 'tail', 0, 0.02, -0.362)
  const tip = joint(tail, 'tail-tip', 0, 0.25, -0.11)
  if (dog) {
    parts.add(tail, 'bead', ginger, [0.107, 0.128, 0.09], [0, 0.084, -0.065], [0.02, 0, 0])
    parts.add(tail, 'bead', cream, [0.09, 0.079, 0.079], [0, 0.163, -0.083])
  } else {
    parts.add(tail, 'ball', ginger, [0.069, 0.183, 0.071], [0, 0.132, -0.076], [-0.47, 0, 0])
    parts.add(tip, 'bead', coal, [0.071, 0.147, 0.071], [0, 0.099, 0])
    parts.add(tip, 'bead', cream, [0.074, 0.101, 0.076], [0, 0.211, 0.02], [0.3, 0, 0])
  }
  return (mood: PetMood, t: number, step: number) => {
    const sleepy = mood === 'sleep',
      walking = mood === 'walk'
    const wag = mood === 'happy' || mood === 'play'
    tail.rotation.z = sleepy ? 1.8 : sin(t * (wag ? 12 : dog ? 4 : 2)) * (wag ? 0.86 : 0.47)
    tip.rotation.z = -0.35 + 0.32 * sin(2 * t - 1)
    for (const [i, ear] of ears.entries()) {
      ear.rotation.z = sides[i] * (sleepy ? -1.03 : dog ? -0.28 : -0.15)
      ear.rotation.x = sleepy ? 0.42 : 0.12 * sin(4 * t + i) * Math.pow(Math.max(0, cos(t + i)), 8)
    }
    for (const { paw, phase, s, front } of paws) {
      const lifted = mood === 'play' && s > 0 && front > 0
      // Diagonal pairs alternate. A paw lifts while swinging forward and
      // keeps contact during the backward half of the stride.
      paw.rotation.x = sleepy ? -front * 1.11 : lifted ? -0.93 + 0.29 * cos(t * 2.12 * tau) : walking ? phase * sin(step) * 0.57 : 0
      const plant = 0.236 * (cos(paw.rotation.x) - 1) + 0.026 * sin(paw.rotation.x)
      paw.position.y = -0.045 + (walking ? plant + Math.max(0, -phase * cos(step)) * 0.086 : 0)
    }
  }
}

function robot(parts: Parts, body: T.Group, head: T.Group, accent: string) {
  parts.add(body, 'shell', accent, [0.285, 0.194, 0.238], [0, -0.032, 0])
  parts.add(body, 'shell', white, [0.257, 0.094, 0.243], [0, -0.111, 0.01])
  parts.add(head, 'shell', white, [0.393, 0.288, 0.279], [0, 0, 0])
  parts.add(head, 'shell', slate, [0.342, 0.214, 0.116], [0, -0.01, 0.179])
  parts.add(head, 'shell', ink, [0.31, 0.19, 0.086], [0, -0.01, 0.224])
  parts.add(head, 'box', slate, [0.016, 0.095, 0.016], [-0.248, 0.292, 0], [0, 0, 0.22])
  parts.add(head, 'bead', accent, [0.063, 0.063, 0.063], [-0.272, 0.396, 0])
  // Dispatch box and security stripe on the back.
  parts.add(body, 'shell', gold, [0.214, 0.182, 0.105], [0, 0.012, -0.237])
  parts.add(body, 'box', cream, [0.035, 0.188, 0.11], [0, 0.012, -0.239])
  const axles = sides.map((s) => {
    const wheel = joint(body, 'wheel-' + s, s * 0.205, -0.224, 0)
    parts.add(wheel, 'drum', ink, [0.142, 0.081, 0.142], [0, 0, 0], [0, 0, PI / 2])
    parts.add(wheel, 'drum', accent, [0.094, 0.083, 0.094], [0, 0, 0], [0, 0, PI / 2])
    parts.add(wheel, 'box', cream, [0.085, 0.018, 0.067], [0, 0, 0])
    parts.add(head, 'drum', accent, [0.122, 0.041, 0.122], [s * 0.387, 0, 0], [0, 0, PI / 2])
    parts.add(head, 'drum', slate, [0.074, 0.046, 0.074], [s * 0.387, 0, 0], [0, 0, PI / 2])
    const arm = joint(body, 'arm-' + s, s * 0.295, 0.033, 0.027)
    parts.add(arm, 'shell', white, [0.073, 0.133, 0.092], [0, -0.06, 0])
    parts.add(arm, 'bead', slate, [0.068, 0.066, 0.084], [0, -0.175, 0])
    return { wheel, arm, s }
  })
  return (mood: PetMood, t: number) => {
    for (const { wheel, arm, s } of axles) {
      wheel.rotation.x = mood === 'walk' ? (3 * t) / 0.142 : 0
      arm.rotation.x = mood === 'play' ? -1.13 + sin(5 * t) * 0.47 : -0.26
      arm.rotation.z = s * (mood === 'happy' ? 2 + sin(10 * t) * 0.43 : 0.19 + 0.09 * sin(2 * t))
    }
  }
}

function wafer(parts: Parts, body: T.Group, head: T.Group, accent: string) {
  parts.add(body, 'ball', accent, [0.235, 0.195, 0.206], [0, -0.116, 0])
  parts.add(head, 'drum', ink, [0.436, 0.067, 0.436], [0, 0, 0], [PI / 2, 0, 0])
  parts.add(head, 'drum', '#98c5db', [0.455, 0.042, 0.455], [0, 0, 0], [PI / 2, 0, 0])
  // Iridescent die colours on a slowly rotating carrier.
  const dies = joint(head, 'die-grid')
  for (let x = -4; x <= 4; x++)
    for (let y = -4; y <= 4; y++) {
      if (Math.hypot(Math.abs(x) + 0.5, Math.abs(y) + 0.5) > 5.08) continue
      const tile = new T.Color().setHSL(0.565 + 0.15 * sin(0.66 * x + 0.47 * y), 0.71, 0.38 + 0.13 * cos(0.62 * x - 0.72 * y))
      parts.add(dies, 'box', tile, [0.039, 0.039, 0.071], [x * 0.084, y * 0.084, 0])
    }
  parts.add(head, 'ball', '#202443', [0.309, 0.22, 0.09], [0, 0, 0.102])
  parts.add(head, 'drum', accent, [0.205, 0.02, 0.205], [0, 0, -0.09], [PI / 2, 0, 0])
  parts.add(head, 'star', cream, [0.147, 0.147, 0.147], [0, 0, -0.136])
  const feet = sides.map((s) => {
    parts.add(body, 'bead', slate, [0.102, 0.07, 0.124], [s * 0.143, -0.306, 0.028])
    const fin = joint(head, 'fin-' + s, 0.395 * s, -0.124, 0)
    parts.add(fin, 'bead', mint, [0.069, 0.131, 0.071], [s * 0.046, -0.052, 0], [0, 0, 0.48 * s])
    return { fin, s }
  })
  return (mood: PetMood, t: number) => {
    dies.rotation.z = sin(2 * t) * 0.11
    for (const { fin, s } of feet) fin.rotation.z = s * (0.31 + sin(t * (mood === 'walk' || mood === 'happy' ? 10 : 3)) * 0.53)
  }
}

function face(parts: Parts, head: T.Group, kind: MascotKind) {
  const display = kind === 'bot' || kind === 'wafer'
  const z = kind === 'wafer' ? 0.182 : kind === 'bot' ? 0.308 : 0.274
  const eyes = joint(head, 'eyes', 0, 0.002, z)
  const wink = joint(head, 'wink', 0, 0.002, z)
  const shade = display ? mint : ink
  for (const s of sides) {
    const x = s * 0.133
    parts.add(eyes, 'bead', shade, [display ? 0.035 : 0.053, 0.066, 0.029], [x, 0, 0])
    if (!display) parts.add(eyes, 'bead', white, [0.016, 0.017, 0.012], [x - 0.014, 0.025, 0.025])
    parts.add(wink, 'bead', shade, [0.052, 0.013, 0.019], [x, 0, 0.003])
    parts.add(
      head,
      'bead',
      coral,
      [0.037, 0.019, 0.013],
      [s * 0.213, -0.063, z - (display ? (kind === 'wafer' ? 0.018 : 0.004) : 0.034)],
    )
    if (display) parts.add(head, 'bead', mint, [0.038, 0.014, 0.016], [s * 0.027, -0.072, z + 0.012], [0, 0, 0.39 * s])
  }
  return (mood: PetMood, t: number) => {
    wink.visible = mood === 'sleep' || t % 4.8 > 4.62
    eyes.visible = !wink.visible
  }
}

function dress(parts: Parts, head: T.Group, body: T.Group, kind: MascotKind, level: number, accent: string) {
  const collar = joint(body, 'collar')
  const tag = joint(collar, 'badge', 0, -0.085, kind === 'bot' ? 0.261 : kind === 'wafer' ? 0.19 : 0.353)
  parts.add(tag, 'drum', slate, [0.062, 0.016, 0.062], [0, 0, 0], [PI / 2, 0, 0])
  if (level >= 2) parts.add(tag, 'star', gold, [0.051, 0.051, 0.051], [0, 0, 0.025])
  if (level >= 3) {
    const bow = joint(collar, 'bow', 0, 0.028, tag.position.z + 0.014)
    for (const s of sides) parts.add(bow, 'bead', accent, [0.099, 0.072, 0.047], [s * 0.089, 0, 0], [0, 0, 0.15 * s])
    parts.add(bow, 'bead', gold, [0.045, 0.044, 0.053], [0, 0, 0.015])
  }
  if (level >= 4) {
    const flower = joint(head, 'blossom', 0.251, 0.175, kind === 'wafer' ? 0.083 : kind === 'bot' ? 0.252 : 0.186)
    for (let i = 0; i < 5; i++)
      parts.add(flower, 'bead', coral, [0.044, 0.054, 0.032], [0.065 * sin((i * tau) / 5), 0.065 * cos((i * tau) / 5), 0])
    parts.add(flower, 'bead', gold, [0.041, 0.041, 0.04], [0, 0, 0.017])
  }
  if (level >= 5) {
    const crown = joint(head, 'crown', 0, kind === 'wafer' ? 0.39 : 0.242, 0.03)
    const rim = prism(
      [
        [-0.119, 0],
        [0.119, 0],
        [0.141, 0.108],
        [0.057, 0.063],
        [0, 0.161],
        [-0.057, 0.063],
        [-0.141, 0.108],
      ],
      0.118,
      0.011,
    )
    parts.add(crown, rim, gold, [1, 1, 1], [0, 0, 0])
    parts.add(crown, 'bead', accent, [0.033, 0.033, 0.023], [0, 0.048, 0.078])
    rim.dispose()
  }
  return collar
}

function accessories(parts: Parts, parent: T.Group, accent: string, electronic: boolean) {
  const bowl = joint(parent, 'bowl', 0, 0.05, 0.578)
  parts.add(bowl, 'drum', accent, [0.173, 0.048, 0.173], [0, 0, 0])
  parts.add(bowl, 'drum', cream, [0.174, 0.011, 0.174], [0, 0.049, 0])
  parts.add(bowl, 'drum', electronic ? ink : '#754131', [0.14, 0.009, 0.14], [0, 0.059, 0])
  if (electronic) {
    // Semiconductor companions recharge on a miniature chip cradle.
    parts.add(bowl, 'box', slate, [0.083, 0.029, 0.083], [0, 0.083, 0])
    parts.add(bowl, 'box', mint, [0.051, 0.029, 0.051], [0, 0.091, 0])
    for (const x of [-0.054, 0, 0.054])
      for (const s of sides) parts.add(bowl, 'box', gold, [0.012, 0.017, 0.023], [x, 0.082, s * 0.095])
  } else
    for (let i = 0; i < 7; i++) {
      parts.add(
        bowl,
        'bead',
        i % 2 ? '#ba6e3c' : '#f1a44c',
        [0.034, 0.03, 0.034],
        [0.09 * cos((i * tau) / 7), 0.067, 0.09 * sin((i * tau) / 7)],
      )
    }
  const ball = joint(parent, 'toy')
  parts.add(ball, 'ball', coral, [0.119, 0.119, 0.119], [0, 0, 0])
  parts.add(ball, 'drum', cream, [0.122, 0.024, 0.122], [0, 0, 0])
  const heart = joint(parent, 'affection')
  const love = prism(
    [
      [0, -0.092],
      [-0.106, 0.016],
      [-0.077, 0.082],
      [-0.041, 0.082],
      [0, 0.04],
      [0.041, 0.082],
      [0.077, 0.082],
      [0.106, 0.016],
    ],
    0.02,
    0.016,
  )
  parts.add(heart, love, '#ff4470', [1, 1, 1], [0, 0, 0])
  love.dispose()
  for (const s of sides) parts.add(heart, 'star', gold, [0.074, 0.074, 0.074], [s * 0.187, -0.065, 0], [0, 0, -s * 0.4])
  const alert = joint(parent, 'alert')
  parts.add(alert, 'shell', gold, [0.042, 0.102, 0.041], [0, 0.041, 0], [0, 0, -0.13])
  parts.add(alert, 'bead', gold, [0.045, 0.045, 0.045], [-0.024, -0.122, 0])
  return (mood: PetMood, t: number) => {
    bowl.visible = mood === 'eat'
    ball.visible = mood === 'play'
    heart.visible = mood === 'happy'
    alert.visible = mood === 'alert'
    const bounce = (t * 2.12) % 1
    ball.position.set(0.165 + 0.126 * sin(PI * bounce), 0.122 + 1.08 * bounce * (1 - bounce), 0.638)
    ball.rotation.z = t * 6
    heart.position.set(0, 1.488 + 0.05 * sin(6 * t), 0)
    alert.position.set(0, 1.419 + 0.04 * sin(6 * t), 0)
  }
}

/** A local, articulated companion, standing on y=0 and facing +Z. The caller
 * owns navigation and clock, including a stationary sample for reduced motion. */
export function createMascotModel(kind: MascotKind, accent: string, level: number) {
  const group = new T.Group()
  group.name = 'mascot-' + kind
  const rig = joint(group, 'rig')
  const parts = new Parts()
  const body = joint(rig, 'body')
  const head = joint(body, 'head')
  const fur = kind === 'dog' || kind === 'cat'
  const move = fur
    ? animal(parts, body, head, kind === 'dog', accent)
    : kind === 'bot'
      ? robot(parts, body, head, accent)
      : wafer(parts, body, head, accent)
  const blink = face(parts, head, kind)
  const collar = dress(parts, head, body, kind, level, accent)
  const props = accessories(parts, rig, accent, !fur)
  const release = parts.finish()
  const shadow = new T.Mesh(
    new T.CircleGeometry(0.358, 24),
    new T.MeshBasicMaterial({ color: '#1c2639', opacity: 0.22, depthWrite: false, transparent: true }),
  )
  shadow.name = 'contact'
  shadow.rotation.x = -PI / 2
  shadow.position.y = 0.028
  shadow.raycast = () => {}
  group.add(shadow)
  rig.scale.setScalar(0.93 + 0.02 * T.MathUtils.clamp(level, 1, 5))

  function update(mood: PetMood, time: number, reduced: boolean) {
    const t = reduced ? 0 : Math.max(0, time),
      step = t * 3 * tau
    const sleep = mood === 'sleep',
      eat = mood === 'eat',
      walk = mood === 'walk'
    const flight = Math.min(1, (t % 0.75) / 0.335)
    const jump = mood === 'happy' ? 4 * flight * (1 - flight) : 0
    const dip = eat ? 0.5 + 0.5 * cos(7 * t) : 0
    const bob = kind === 'wafer' && !sleep ? 0.043 + 0.034 * sin(3 * t) : 0
    body.position.y = 0.377 + bob + 0.135 * jump - (sleep && fur ? 0.083 : 0)
    body.rotation.z = kind === 'bot' ? 0 : walk ? 0.035 * sin(step) : mood === 'play' ? 0.058 * sin(6 * t) : 0
    const rest = kind === 'wafer' ? 0.27 : 0.34
    const neck = sleep ? (fur ? 0.063 : 0.193) : eat ? (fur ? 0.146 : 0.196) - 0.062 * dip : rest
    head.position.set(0, neck + 0.007 * sin(t * 2.6), fur ? (sleep ? 0.31 : eat ? 0.33 : 0.2) : eat ? 0.129 : 0.018)
    collar.position.y = !fur && (eat || sleep) ? -0.109 : 0
    head.rotation.set(
      sleep ? 0.242 : eat ? 0.37 + 0.235 * dip : mood === 'watch' ? -0.45 : -0.185 + 0.034 * sin(2.33 * t),
      mood === 'watch' ? 0.39 * sin(t * 2) : mood === 'idle' ? 0.171 * sin(t * 1.27) : 0,
      mood === 'alert' ? -0.18 : mood === 'watch' ? 0.185 : sleep ? 0.124 : 0.037 * sin(t * 1.77),
    )
    shadow.scale.set(1 - jump * 0.115, fur ? 1.36 : 0.84, 1)
    move(mood, t, step)
    blink(mood, t)
    props(mood, t)
  }
  update('idle', 0, true)
  let disposed = false
  return {
    group,
    update,
    dispose() {
      if (disposed) return
      disposed = true
      shadow.geometry.dispose()
      shadow.material.dispose()
      release()
      group.clear()
    },
  }
}
