import type { Assignment } from '@agent-office/world/scene'

interface PickNode {
  parent: PickNode | null
  userData: Record<string, unknown>
}
export function pickedEntity(node: PickNode | null): string | undefined {
  while (node) {
    if (typeof node.userData.entity === 'string') return node.userData.entity
    node = node.parent
  }
}

export function cameraExtent(width: number, depth: number, aspect: number) {
  return Math.max(depth, width / Math.max(0.1, aspect)) * 1.12
}
export function clampTarget(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max))
}

export function workAnimation(assignment: Assignment, seated: boolean, place = assignment.place) {
  if (place && assignment.workMotions?.[place]) return assignment.workMotions[place]
  if (assignment.status === 'running') return assignment.motion
  return seated ? 'typing' : 'operate_panel'
}
export function workProp(clip?: string) {
  if (clip?.endsWith('coffee_drink')) return 'coffee-cup'
  if (clip?.endsWith('phone_call')) return 'phone'
  return clip?.endsWith('take_notes') || clip === 'clipboard_check' ? 'clipboard' : null
}
export function suitAt(time: number, duration: number, frame?: number) {
  return time >= (frame === undefined ? duration / 2 : frame / 24)
}
