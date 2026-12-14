// Browser-safe geometry and display contracts. Migration and file access stay in the bridge.
export type * from './types.js'
export * from './life.js'
export * from './motion-cards.js'
export type { Assignment, SceneSnapshot } from './projection.js'
export { deriveNavigation } from './paths.js'
export { deriveOht, equipmentDock, dockApproach, previewOhtOptimization, type OhtPreview, type OhtMetrics } from './oht.js'
export { legacyPortTour, ohtRoute } from './oht-optimize.js'
export { transform, local, matches, zoneOf, itemBounds, showerFootprint, subtractIntervals, type Interval } from './geometry.js'
export { OHT_HEIGHT, buildOhtNetwork, type OhtNetwork } from './rail-network.js'
export { isInstrumentType, equipmentTag } from './equipment.js'

import { createInterpreter, assignmentPlaces } from './projection.js'
import { compileOfficeRule, type Tool } from './rules.js'
import type { Office } from './types.js'
export { compileRule, globMatcher, toolKey, type Tool } from './rules.js'

export function residentActorIds(office: Office) {
  const residents = new Set(office.parts.flatMap(part => part.memberIds))
  if (office.routing.leaderAgent) residents.add(office.routing.leaderAgent)
  return residents
}

/** Simulate the first call in a fresh session, using the same dispatch and place selection as live work. */
export function previewTool(office: Office, tool: Tool, agent?: string) {
  const rule = office.rules.find(rule => compileOfficeRule(rule)(tool.server, tool.tool, tool.description))
  const assignment = createInterpreter(office).apply({
    ...tool, server: tool.server ?? undefined, agent, id: 'preview', kind: 'tool.start',
    sessionID: 'preview', created: 0,
  }).assignments[0]
  const matched = !!rule
  const activity = assignment?.activity ?? rule?.activity ?? 'other'
  const actor = assignment?.actor ?? null
  const place = assignment?.place ?? null
  const places = matched && assignment ? assignmentPlaces(office, assignment) : place ? [place] : []
  return { matched, activity, actor, place, places }
}

export { officeExteriorSegments } from './office-windows.js'
export { siteAccess } from './access.js'
export { createInterpreter, sceneHash, defaultActorId, eventActorId, motionCardAvailable, motionCardPlaces, motionPreviewActor } from './projection.js'

export * from './office-theme.js'
export * from './seasonal-items.js'

export * from './motion-mapping-view.js'
