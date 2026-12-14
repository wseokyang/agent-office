import * as THREE from 'three'
import { attachLaptopScreen, type MonitorFace } from './monitors.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import type { AssetSpec, CharacterSpec, TeamMember } from './types.js'

import { getGltfTools, loadModel } from './gltf.js'
import { AvatarAssembly } from './avatar-model.js'
import {
  avatarPartPaths,
  loadAvatarCatalog,
  presetAvatar,
  type AvatarLook,
  type AvatarCatalog,
} from './avatar.js'

export { loadModel }

const dark = '#354e63'
const glass = '#22475c'

export const material = (color: THREE.ColorRepresentation) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.75 })

export function box(
  parent: THREE.Object3D,
  color: THREE.ColorRepresentation,
  size: [number, number, number],
  at: [number, number, number],
) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material(color))
  mesh.position.set(...at)
  parent.add(mesh)
  return mesh
}

function capsule(hoodColor = '#f7f9f4') {
  const group = new THREE.Group()
  const suit = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.53, 5, 12), material('#f7f9f4'))
  suit.position.y = 0.74
  group.add(suit)
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.235, 16, 12), material(hoodColor))
  hood.position.y = 1.25
  group.add(hood)
  box(group, glass, [0.28, 0.115, 0.08], [0, 1.27, 0.185])
  box(group, '#78c7bf', [0.17, 0.022, 0.012], [-0.025, 1.29, 0.23])
  for (const x of [-0.14, 0.14]) box(group, dark, [0.16, 0.15, 0.29], [x, 0.12, 0.045])
  return group
}

export class Asset {
  readonly object = new THREE.Group()

  constructor(spec: AssetSpec, fallback: THREE.Object3D, onLoad?: (model: THREE.Object3D) => void) {
    this.object.add(fallback)
    if (!spec.asset || !/\.glb(?:[?#].*)?$/i.test(spec.asset)) return
    void loadModel(spec.asset)
      .then(async (gltf) => {
        const { clone } = await getGltfTools()
        const model = clone(gltf.scene)
        onLoad?.(model)
        this.object.remove(fallback).add(model)
      })
      .catch(() => {
        /* Retain the primitive when the model cannot be read. */
      })
  }
}

interface Motion {
  clip: THREE.AnimationClip
  loop: boolean
  suitSwapFrame?: number
}
type Motions = Map<string, Motion>
const libraries = new WeakMap<GLTF, Motions>()

// The carry pose already bends both elbows and keeps the palms level. Turn
// those arms inward, then trace three short strokes on the left-hand board.
const radians = THREE.MathUtils.degToRad
function noteTaking(carry: THREE.AnimationClip) {
  const times = [0, 0.22, 0.36, 0.59, 0.75, 1.0, 1.17, 1.48]
  const rightYaw = [49, 36, 45, 35, 43, 34, 39, 49]
  const pitch = [-21, -20, -22, -20, -22, -20, -23, -21]
  const tracks = carry.tracks.map((track) => {
    if (!['UpperArmL.quaternion', 'UpperArmR.quaternion', 'Head.quaternion'].includes(track.name))
      return track.clone()
    const rest = new THREE.Quaternion().fromArray(track.values)
    const values = times.flatMap((_, i) => {
      const left = track.name.startsWith('UpperArmL')
      const head = track.name === 'Head.quaternion'
      const tilt = head ? 13 : left ? 0 : pitch[i]
      const turn = head ? 0 : left ? -40 : rightYaw[i]
      return new THREE.Quaternion()
        .setFromEuler(new THREE.Euler(radians(tilt), radians(turn), 0))
        .multiply(rest)
        .toArray()
    })
    return new THREE.QuaternionKeyframeTrack(track.name, times, values)
  })
  return new THREE.AnimationClip('take_notes', times.at(-1)!, tracks)
}

function animationLibrary(gltf: GLTF): Motions {
  const cached = libraries.get(gltf)
  if (cached) return cached
  const library: Motions = new Map()
  gltf.animations.forEach((clip, i) => {
    const metadata = gltf.parser.json.animations[i].extras
    library.set(clip.name, { clip, loop: metadata?.loop ?? true, suitSwapFrame: metadata?.suitSwapFrame })
  })
  // Shared authored rigs separate lower-body channels cleanly at the hips.
  // Resample playback times to keep both halves on one seamless loop.
  function compose(name: string, lower: string, upper: string, clock: string) {
    const legs = library.get(lower),
      gesture = library.get(upper),
      timing = library.get(clock)
    if (!legs || !gesture || !timing) return
    const lowerTrack = (track: THREE.KeyframeTrack) => /^(Hips|Thigh|Shin|Foot)/.test(track.name)
    const tracks = [
      ...legs.clip.tracks
        .filter(lowerTrack)
        .map((t) => t.clone().scale(timing.clip.duration / legs.clip.duration)),
      ...gesture.clip.tracks
        .filter((t) => !lowerTrack(t))
        .map((t) => t.clone().scale(timing.clip.duration / gesture.clip.duration)),
    ]
    if (upper === 'wait_tap_foot') {
      // The authored seated legs are static. Apply each tapping joint's rotation
      // relative to its first standing frame on top of its seated rotation.
      for (let i = 0; i < tracks.length; i++) {
        const seat = tracks[i]
        const tap = gesture.clip.tracks.find((t) => t.name === seat.name)
        if (!lowerTrack(seat) || !(tap instanceof THREE.QuaternionKeyframeTrack)) continue
        const key = tap.clone()
        const offset = new THREE.Quaternion()
          .fromArray(seat.values)
          .multiply(new THREE.Quaternion().fromArray(tap.values).invert())
        const value = new THREE.Quaternion()
        for (let index = 0; index < key.values.length; index += 4) {
          value.fromArray(tap.values, index).premultiply(offset).normalize().toArray(key.values, index)
        }
        tracks[i] = key
      }
    }
    library.set(name, {
      clip: new THREE.AnimationClip(name, timing.clip.duration, tracks),
      loop: timing.loop,
    })
  }
  const carry = library.get('carry_box')
  if (carry) library.set('take_notes', { clip: noteTaking(carry.clip), loop: true })
  const listener = library.get('talk_listen')
  if (listener) {
    // Keep the authored listening gestures, with the handset held beside the right ear.
    const grip: Record<string, THREE.Euler> = {
      'UpperArmR.quaternion': new THREE.Euler(1.16, -0.8, 0.48),
      'ForearmR.quaternion': new THREE.Euler(-1.36, -0.05, 0.61),
      'HandR.quaternion': new THREE.Euler(2.32, 0.36, -0.53),
    }
    const tracks = listener.clip.tracks.map((track) =>
      grip[track.name]
        ? new THREE.QuaternionKeyframeTrack(
            track.name,
            [0],
            new THREE.Quaternion().setFromEuler(grip[track.name]).toArray(),
          )
        : track.clone(),
    )
    library.set('phone_call', {
      clip: new THREE.AnimationClip('phone_call', listener.clip.duration, tracks),
      loop: true,
    })
  }
  compose('standing:read_screen', 'idle', 'read_screen', 'read_screen')
  compose('carry_walk', 'walk_fast', 'carry_box', 'walk_fast')
  for (const name of [
    'talk',
    'talk_listen',
    'point',
    'point_screen_explain',
    'nod_yes',
    'shake_no',
    'error_shock',
    'facepalm',
    'sad',
    'wait_tap_foot',
    'wave',
    'cheer',
    'applaud',
    'coffee_drink',
    'present',
    'look_at_watch',
    'neck_stretch',
    'sleepy_nod',
    'yawn',
    'think',
    'take_notes',
    'phone_call',
  ]) {
    compose('seated:' + name, 'sit_idle', name, name)
  }
  libraries.set(gltf, library)
  return library
}

export type CharacterProp = 'coffee-cup' | 'clipboard' | 'tablet' | 'laptop' | 'foup' | 'phone' | 'printouts'
interface Outfit {
  model: THREE.Object3D
  clips: Motions
  spec: CharacterSpec
  head?: THREE.Object3D
  right?: THREE.Object3D
  left?: THREE.Object3D
}

export class TeamCharacter {
  readonly object = new THREE.Group()
  readonly ready: Promise<void>
  private presetRole?: string
  private catalog?: AvatarCatalog
  private outfits = new Map<boolean, Outfit>()
  private assembled?: AvatarAssembly
  private desiredLook?: AvatarLook
  private preparation?: { suited: boolean; status: 'loading' | 'ready' | 'failed' }
  private lookRevision = 0
  private officeSpec: CharacterSpec
  private characterDirectory: string
  private props = new Map<CharacterProp, THREE.Object3D>()
  private prop: CharacterProp | null = null
  private propDirectory: string
  private suited = false
  private skin: THREE.Object3D
  private current?: Outfit
  private mixer?: THREE.AnimationMixer
  private action?: THREE.AnimationAction
  private fading = new Set<THREE.AnimationAction>()
  private request = 'idle'
  private rate = 1
  private tint?: string
  private disposed = false
  private ownedResources = new Set<{ dispose(): void }>()
  private tintMaterials: THREE.MeshStandardMaterial[] = []
  private otherHand = new THREE.Vector3()
  private stylus?: THREE.Mesh
  private badge?: THREE.Mesh
  private glance?: { model: THREE.Object3D; spine: THREE.Object3D; neck: THREE.Object3D; torso: THREE.Quaternion; head: THREE.Quaternion }

  constructor(
    characters: Record<string, CharacterSpec>,
    member: TeamMember,
    badgeMaterial?: THREE.Material,
    private laptopFace?: MonitorFace,
    private officeLook?: (look: AvatarLook) => AvatarLook,
  ) {
    const defaults = characters.default
    const office = { ...defaults, ...characters[member.character ?? 'default'] }
    this.officeSpec = office
    const suitId = member.suit ?? (member.character ?? 'generic') + '-suit'
    const suit = { ...defaults, ...(characters[suitId] ?? characters['generic-suit'] ?? office) }
    this.object.scale.setScalar(office.scale ?? 1.35)
    if (badgeMaterial) {
      const face = new THREE.PlaneGeometry(0.096, 0.042)
      this.ownedResources.add(face)
      this.badge = new THREE.Mesh(face, badgeMaterial)
      this.badge.name = 'company-badge'
      // The lanyard is rigidly weighted to Spine, whose rest height is 0.846 m.
      this.badge.position.set(0, 0.093, 0.238)
    }
    this.skin = capsule(member.color)
    this.object.add(this.skin)
    this.skin.traverse((part) => {
      if (part instanceof THREE.Mesh) {
        this.ownedResources.add(part.geometry)
        this.ownedResources.add(part.material)
      }
    })
    const bankPath = office.animationBank ?? '/assets/characters/animations.glb'
    this.characterDirectory = bankPath.slice(0, bankPath.lastIndexOf('/') + 1)
    this.propDirectory = this.characterDirectory + 'props/'
    const role = member.character ?? 'generic'
    // Legacy manifests may supply their own geometry, independently chosen PPE,
    // or assign generic's three materials dynamically when an MCP task arrives.
    const standardPair =
      office.asset === this.characterDirectory + role + '.glb' &&
      suit.asset === this.characterDirectory + role + '-suit.glb' &&
      bankPath.endsWith('/assets/characters/animations.glb')
    const usePreset = standardPair && (!!this.officeLook || !(role === 'generic' && (member.recolor || member.id === 'generic')))
    if (usePreset) this.presetRole = role
    const colors: Record<string, string | undefined> = {
      Accent: member.recolor?.accent ?? member.color,
      Primary: member.recolor?.primary ?? (member.id === 'generic' ? member.color : undefined),
      Secondary: member.recolor?.secondary,
    }
    const load = async (spec: CharacterSpec, suited: boolean) => {
      if (!spec.asset) return
      const [gltf, bank] = await Promise.all([
        loadModel(spec.asset),
        spec.animationBank && loadModel(spec.animationBank),
      ])
      const { clone } = await getGltfTools()
      if (this.disposed) return
      const model = clone(gltf.scene)
      const materials = new Map<THREE.Material, THREE.Material>()
      const recolor = (material: THREE.Material) => {
        const color = colors[material.name]
        if (!color || !(material instanceof THREE.MeshStandardMaterial)) return material
        const cached = materials.get(material)
        if (cached) return cached
        const result = material.clone()
        this.ownedResources.add(result)
        if (member.id === 'generic' && (material.name === 'Accent' || material.name === 'Primary')) {
          this.tintMaterials.push(result)
        }
        result.color.set(color)
        materials.set(material, result)
        return result
      }
      model.traverse((part) => {
        if (part instanceof THREE.SkinnedMesh) this.ownedResources.add(part.skeleton)
        if (part instanceof THREE.Mesh) {
          part.material = Array.isArray(part.material) ? part.material.map(recolor) : recolor(part.material)
        }
      })
      if (this.tint) this.setTint(this.tint)
      this.outfits.set(suited, {
        spec,
        model,
        clips: animationLibrary(bank || gltf),
        head: model.getObjectByName('head_top'),
        right: model.getObjectByName('hand_R_prop'),
        left: model.getObjectByName('hand_L_prop'),
      })
      if (this.suited === suited) this.showOutfit()
    }
    this.ready = (async () => {
      if ((member.avatar || usePreset) && (await this.loadAvatar(member))) return
      await Promise.all([load(office, false), load(suit, true)])
    })()
    void this.ready.catch((error) => console.warn('캐릭터 GLB 로드 실패', member.id, error))
  }

  private async loadAvatar(member: TeamMember, revision = this.lookRevision) {
    let look = member.avatar
    if (!look) {
      // Deployments with an external legacy character library have no part catalog.
      const catalog = await loadAvatarCatalog(this.characterDirectory + 'avatar-catalog.json').catch(
        () => undefined,
      )
      const role = member.character ?? 'generic'
      if (!catalog || !Object.hasOwn(catalog.presets, role)) return false
      look = presetAvatar(catalog, role, member.recolor)
    }
    if (!this.disposed && revision === this.lookRevision) await this.mountAvatar(look)
    return true
  }

  private async mountAvatar(look: AvatarLook) {
    this.desiredLook = look
    this.preparation = undefined
    const suited = this.suited
    this.assembled ??= new AvatarAssembly(this.characterDirectory + 'parts/')
    this.catalog ??= await loadAvatarCatalog(this.characterDirectory + 'avatar-catalog.json')
    if (this.disposed || suited !== this.suited || look !== this.desiredLook) return
    const fit = this.assembled.update(look, suited, this.catalog, this.officeLook?.(look))
    if (fit === true && this.current?.model === this.assembled.model) {
      this.object.userData.suit = suited
      this.mountBadge()
      return
    }
    const [bank, fitted] = await Promise.all([
      loadModel(this.officeSpec.animationBank ?? this.characterDirectory + 'animations.glb'),
      fit,
    ])
    if (this.disposed || !fitted || suited !== this.suited || look !== this.desiredLook) return
    const model = this.assembled.model
    if (this.current?.model !== model) {
      const outfit = {
        spec: this.officeSpec,
        model,
        clips: animationLibrary(bank),
        head: model.getObjectByName('head_top'),
        right: model.getObjectByName('hand_R_prop'),
        left: model.getObjectByName('hand_L_prop'),
      }
      this.outfits.set(false, outfit)
      this.outfits.set(true, outfit)
      this.showOutfit()
    }
    this.object.userData.suit = suited
    this.mountBadge()
  }

  get appearance() {
    return this.assembled?.look
  }
  get usesPresetByDefault() {
    return !!this.presetRole && !!this.catalog?.presets[this.presetRole]
  }

  async resetAvatar(member: TeamMember) {
    const revision = ++this.lookRevision
    await this.ready
    if (!this.disposed && revision === this.lookRevision) await this.loadAvatar(member, revision)
  }

  async setAvatar(look: AvatarLook) {
    const revision = ++this.lookRevision
    await this.ready
    if (!this.disposed && revision === this.lookRevision) await this.mountAvatar(look)
  }

  dispose() {
    this.disposed = true
    this.assembled?.dispose()
    this.mixer?.stopAllAction()
    for (const resource of this.ownedResources) resource.dispose()
    this.ownedResources.clear()
  }

  setTint(color: string) {
    this.tint = color
    for (const material of this.tintMaterials) material.color.set(color)
  }

  setSuit(suited: boolean) {
    if (this.suited === suited) return
    this.suited = suited
    if (this.desiredLook) {
      const pending = this.mountAvatar(this.desiredLook)
      void pending.catch((error) => console.warn('방진복 전환 실패', error))
      return pending
    }
    this.showOutfit()
  }

  private showOutfit() {
    const outfit = this.outfits.get(this.suited)
    if (!outfit || this.current === outfit) return
    const name = this.action?.getClip().name ?? this.request
    const time = this.action?.time ?? 0
    if (this.current) this.mixer?.uncacheRoot(this.current.model)
    this.object.remove(this.skin).add(outfit.model)
    this.skin = outfit.model
    this.object.scale.setScalar(outfit.spec.scale ?? 1.35)
    this.object.userData.suit = this.suited
    this.current = outfit
    this.mixer = new THREE.AnimationMixer(outfit.model)
    this.action = undefined
    this.fading.clear()
    this.play(name, time)
    this.mixer.update(0)
    this.mountProp()
    this.mountBadge()
  }

  private mountBadge() {
    if (!this.badge) return
    this.badge.removeFromParent()
    if (this.suited || (this.desiredLook && !this.desiredLook.accessories.includes('lanyard'))) return
    this.current?.model.getObjectByName('Spine')?.add(this.badge)
  }

  getMotion(name: string) {
    return this.current?.clips.get(this.current.spec.anim?.[name] ?? name)
  }

  prepareSuit(suited: boolean) {
    const look = this.desiredLook
    if (this.suited === suited || !look || !this.assembled || !this.catalog) return 'ready'
    if (this.preparation?.suited === suited) return this.preparation.status
    const outfit = (!suited && this.officeLook) ? this.officeLook(look) : look
    const paths = avatarPartPaths(outfit, suited, this.catalog.suits[outfit.top].overlay)
    const pending = this.assembled.prepare(paths)
    const preparation: NonNullable<typeof this.preparation> = {
      suited,
      status: pending ? 'loading' : 'ready',
    }
    this.preparation = preparation
    void pending?.then(
      () => {
        preparation.status = 'ready'
      },
      () => {
        preparation.status = 'failed'
      },
    )
    return preparation.status
  }

  setState(name: string, rate = 1) {
    this.rate = rate
    if (this.request === name) {
      this.action?.setEffectiveTimeScale(rate)
      return
    }
    this.request = name
    if (name === 'scan_badge') this.prepareSuit(!this.suited)
    this.play(name)
  }

  private play(name: string, time = 0) {
    if (!this.current || !this.mixer) return
    const motion = this.getMotion(name)
    if (!motion) return
    const previous = this.action
    const action = this.mixer.clipAction(motion.clip)
    action.reset().setEffectiveWeight(1).setEffectiveTimeScale(this.rate)
    action.setLoop(motion.loop ? THREE.LoopRepeat : THREE.LoopOnce, motion.loop ? Infinity : 1)
    action.clampWhenFinished = !motion.loop
    action.time = time
    action.play()
    this.fading.delete(action)
    if (previous && previous !== action) {
      previous.crossFadeTo(action, 0.24, false)
      this.fading.add(previous)
    }
    this.action = action
    this.object.userData.clip = motion.clip.name
  }

  headPosition(target: THREE.Vector3) {
    return (
      this.current?.head?.getWorldPosition(target) ??
      this.object.localToWorld(target.set(0, this.current?.spec.labelHeight ?? 2.04, 0))
    )
  }

  async setProp(prop: CharacterProp | null) {
    if (prop === this.prop) return
    this.prop = prop
    if (prop === 'printouts' && !this.props.has(prop)) {
      const stack = new THREE.Group()
      stack.name = 'held-printouts'
      const paper = box(stack, '#f6f2e8', [0.3, 0.025, 0.22], [0, 0.015, 0])
      this.ownedResources.add(paper.geometry)
      this.ownedResources.add(paper.material)
      this.props.set(prop, stack)
    }
    if (prop === 'phone' && !this.props.has(prop)) {
      const handset = new THREE.Group()
      handset.name = 'held-phone'
      const shell = box(handset, '#28444c', [0.033, 0.21, 0.12], [0, 0.05, 0])
      this.ownedResources.add(shell.geometry)
      this.ownedResources.add(shell.material)
      handset.rotation.set(1.51, -0.1, -0.62)
      this.props.set(prop, handset)
    }
    this.mountProp()
    if (!prop || this.props.has(prop)) return
    try {
      const gltf = await loadModel(this.propDirectory + prop + '.glb')
      if (this.disposed) return
      if (!this.props.has(prop)) {
        const object = gltf.scene.clone(true)
        if (prop === 'laptop' && this.laptopFace) attachLaptopScreen(object, this.laptopFace)
        object.name = 'held-' + prop
        this.props.set(prop, object)
      }
      if (this.prop === prop) this.mountProp()
    } catch (error) {
      console.warn('캐릭터 소품 GLB 로드 실패', prop, error)
    }
  }

  private mountProp() {
    this.stylus?.removeFromParent()
    for (const p of this.props.values()) p.removeFromParent()
    this.object.userData.prop = null
    const p = this.prop && this.props.get(this.prop)
    if (!p || !this.current) return
    const parent =
      this.prop === 'foup' || this.prop === 'laptop' || this.prop === 'printouts'
        ? this.current.model
        : this.prop === 'tablet' || this.prop === 'clipboard'
          ? this.current.left
          : this.current.right
    if (!parent) return
    parent.add(p)
    if (this.prop === 'clipboard' && this.current.right) {
      // Compensate the supporting arm's inward turn and tip the paper up
      // toward the eyes. The grip is on the right edge of the page.
      p.quaternion
        .setFromAxisAngle(new THREE.Vector3(0, 1, 0), radians(40))
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(radians(70), Math.PI, 0)))
      p.position.set(-0.025, 0, 0.005)
      if (!this.stylus) {
        const profile = [
          [0, -0.067],
          [0.011, -0.039],
          [0.013, 0.158],
          [0.008, 0.166],
          [0, 0.166],
        ]
        this.stylus = new THREE.Mesh(
          new THREE.LatheGeometry(
            profile.map(([r, y]) => new THREE.Vector2(r, y)),
            8,
          ),
          material('#344e60'),
        )
        this.ownedResources.add(this.stylus.geometry)
        if (this.stylus.material instanceof THREE.Material) this.ownedResources.add(this.stylus.material)
        this.stylus.name = 'held-stylus'
        this.stylus.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          new THREE.Vector3(-0.58, 0.78, 0.23).normalize(),
        )
      }
      this.current.right.add(this.stylus)
    }
    this.object.userData.prop = this.prop
    this.placeProp()
  }

  private placeProp() {
    if (this.prop !== 'foup' && this.prop !== 'laptop' && this.prop !== 'printouts') return
    const p = this.props.get(this.prop)
    if (!p || !this.current?.left || !this.current.right) return
    this.current.right.getWorldPosition(p.position)
    this.current.left.getWorldPosition(this.otherHand)
    this.current.model.worldToLocal(p.position.lerp(this.otherHand, 0.5))
    if (this.prop === 'laptop') p.position.y -= 0.035
  }

  tick(dt: number, clipTime?: number, glance = 0) {
    // Restore the authored pose before sampling again. GLB clips without a neck
    // channel must not accumulate the small, additive glance on every frame.
    const last = this.glance
    if (last) {
      last.spine.quaternion.copy(last.torso)
      last.neck.quaternion.copy(last.head)
      if (!glance || last.model !== this.current?.model) this.glance = undefined
    }
    // The passage supplies its exact authored time, including a changed playback
    // rate or an outfit that finished loading after the phase started.
    const sampled =
      clipTime !== undefined && this.action?.getClip() === this.getMotion(this.request)?.clip
        ? this.action
        : undefined
    if (sampled) {
      sampled.time = clipTime!
      sampled.paused = true
    }
    this.mixer?.update(dt)
    if (sampled) sampled.paused = false
    for (const outgoing of this.fading) {
      if (!outgoing.enabled) {
        outgoing.stop()
        this.fading.delete(outgoing)
      }
    }
    if (clipTime === undefined && this.action?.clampWhenFinished && this.action.paused) {
      const name = this.action.getClip().name
      const seated = name.startsWith('seated:') || name === 'sit_down' || name === 'mouse_click'
      this.play(seated ? 'sit_idle' : 'idle')
    }
    if (glance && this.current) {
      if (!this.glance) {
        const spine = this.current.model.getObjectByName('Spine')
        const neck = this.current.model.getObjectByName('Neck')
        if (spine && neck) this.glance = { model: this.current.model, spine, neck, torso: new THREE.Quaternion(), head: new THREE.Quaternion() }
      }
      if (this.glance) {
        const { spine, neck, torso, head } = this.glance
        torso.copy(spine.quaternion)
        head.copy(neck.quaternion)
        spine.rotateY(glance * .35)
        neck.rotateY(glance * .65)
      }
    }
    this.placeProp()
  }
}

export function teamCharacter(characters: Record<string, CharacterSpec>, member: TeamMember) {
  return new TeamCharacter(characters, member)
}
