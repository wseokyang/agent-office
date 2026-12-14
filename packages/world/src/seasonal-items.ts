import type { Bounds, Item, Position } from './types.js'
import type { OfficeTheme } from './office-theme.js'

function prop(label: string, season: OfficeTheme, mount: 'floor' | 'table' | 'wall', [left, front, right, back]: Bounds,
  lift = 0, modelScale = 1) {
  const footprint: Bounds = [left * modelScale, front * modelScale, right * modelScale, back * modelScale]
  return { label, season, mount, footprint, lift, modelScale }
}
// Footprints and base offsets follow the authored GLBs in metres.
const dollScale = 1.5
const figures: Record<string, ReturnType<typeof prop> & { height: number }> = {
  'trump-desk': { ...prop('트럼프 탁상 피규어', 'default', 'table', [-.13, -.125, .125, .125]), height: .48 },
  'trump-floor': { ...prop('트럼프 전시 피규어', 'default', 'floor', [-.505, -.49, .47, .425]), height: 1.82 },
}
const seasonalItems: Record<string, ReturnType<typeof prop>> = {
  ...figures,
  'big-tree': prop('대형 크리스마스트리', 'winter', 'floor', [-0.99, -1.01, 1.03, 1.01]),
  'tree': prop('크리스마스트리', 'winter', 'floor', [-0.47, -0.48, 0.5, 0.51]),
  'garland': prop('크리스마스 가랜드', 'winter', 'wall', [-0.92, -0.04, 0.92, 0.06], 0.03),
  'string-lights': prop('꼬마전구', 'winter', 'wall', [-0.97, -0.02, 0.97, 0.02], 0.03),
  'wreath': prop('크리스마스 리스', 'winter', 'wall', [-0.3, -0.04, 0.3, 0.08], 0.02),
  'winter-sprig': prop('겨울 가지 화병', 'winter', 'table', [-0.09, -0.08, 0.09, 0.08]),
  'blossoms': prop('벚꽃 화분', 'spring', 'table', [-0.18, -0.17, 0.2, 0.17]),
  'spring-leaves': prop('새잎 화분', 'spring', 'table', [-0.24, -0.2, 0.24, 0.21]),
  'palm': prop('야자 화분', 'summer', 'table', [-0.26, -0.2, 0.27, 0.21]),
  'fan': prop('탁상 선풍기', 'summer', 'table', [-0.14, -0.09, 0.14, 0.09]),
  'iced-cups': prop('아이스 음료', 'summer', 'table', [-0.15, -0.09, 0.15, 0.09], 0.01),
  'maple': prop('단풍 화분', 'autumn', 'table', [-0.23, -0.16, 0.24, 0.16]),
  'harvest-bowl': prop('수확 바구니', 'autumn', 'table', [-0.16, -0.16, 0.16, 0.16]),
  'runner': prop('가을 테이블 러너', 'autumn', 'table', [-0.16, -0.52, 0.16, 0.52], 0.01),
  'shelf': prop('마스코트 선반', 'default', 'wall', [-0.52, -0.18, 0.52, 0.18], 0.13),
  'spring-pin': prop('봄 핀', 'spring', 'table', [-0.03, -0.01, 0.03, 0.02], 0.03),
  'spring-rug': prop('봄 러그', 'spring', 'floor', [-3.0, -2.01, 3.0, 2.01]),
  'summer-pin': prop('여름 핀', 'summer', 'table', [-0.03, -0.02, 0.04, 0.02], 0.02),
  'summer-rug': prop('여름 러그', 'summer', 'floor', [-3.0, -2.01, 3.0, 2.01]),
  'autumn-pin': prop('가을 핀', 'autumn', 'table', [-0.02, -0.02, 0.02, 0.02], 0.03),
  'autumn-rug': prop('가을 러그', 'autumn', 'floor', [-3.0, -2.01, 3.0, 2.01]),
  'winter-rug': prop('겨울 러그', 'winter', 'floor', [-3.0, -2.01, 3.0, 2.01]),
  'wren-winter': prop('wren 겨울 인형', 'winter', 'table', [-0.16, -0.07, 0.11, 0.07], 0, dollScale),
  'wren-doll': prop('wren 인형', 'default', 'table', [-0.16, -0.07, 0.11, 0.07], 0, dollScale),
  'wren-statue': prop('wren 조각상', 'default', 'floor', [-0.41, -0.4, 0.41, 0.39]),
  'query-launcher-winter': prop('query-launcher 겨울 인형', 'winter', 'table', [-0.08, -0.05, 0.08, 0.05], 0, dollScale),
  'query-launcher-doll': prop('query-launcher 인형', 'default', 'table', [-0.08, -0.05, 0.08, 0.05], 0, dollScale),
  'query-launcher-statue': prop('query-launcher 조각상', 'default', 'floor', [-0.37, -0.23, 0.36, 0.23], 0.01),
}

export function seasonalEntry(item: Item) {
  if (!Object.hasOwn(seasonalItems, item.type) || item.asset !== '/assets/seasons/' + item.type + '.glb') return
  return seasonalItems[item.type]
}

export function figureHeight(item: Item | undefined) {
  if (!item || !Object.hasOwn(figures, item.type) || !seasonalEntry(item)) return
  return figures[item.type].height * (item.scale?.[1] ?? 1)
}

export function seasonalModelScale(asset: string | undefined, scale: Position = [1, 1, 1]): Position {
  const type = asset?.match(/^\/assets\/seasons\/([\w-]+)\.glb$/)?.[1]
  if (!type || !Object.hasOwn(seasonalItems, type)) return scale
  const { modelScale } = seasonalItems[type]
  return [scale[0] * modelScale, scale[1] * modelScale, scale[2] * modelScale]
}

export function seasonalVisible(item: Item, theme: OfficeTheme) {
  const entry = seasonalEntry(item)
  return !entry || item.seasonVisibility === 'always' || (!item.seasonVisibility && entry.season === 'default') || entry.season === theme
}

export function seasonalTemplates(room: string): Item[] {
  return Object.entries(seasonalItems).map(([type, { label, season, footprint }]) => ({
    type, label, asset: '/assets/seasons/' + type + '.glb', room, footprint,
    pose: [0, 0, 0, 0], tags: Object.hasOwn(figures, type) ? ['seasonal', 'figure'] : ['seasonal'],
    capabilities: [], workSpots: [], oht: false, visitable: false,
    seasonVisibility: season === 'default' ? 'always' : 'season',
  }))
}
