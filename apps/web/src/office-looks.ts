import type { AvatarLook } from '@agent-office/scene/avatar'
import type { Avatar } from '@agent-office/world/scene'

// These are ordinary, editable parts. No new preset IDs need to travel through
// the bridge and selecting a look never changes an employee's skin tone.
export interface OfficeLook {
  name: string
  parts: Omit<AvatarLook, 'colors'>
  colors: Omit<AvatarLook['colors'], 'skin'>
}

export const officeLooks: OfficeLook[] = [
  {
    name: '새벽 연구원',
    parts: { body: 'slim', eyes: 'soft', brows: 'gentle', mouth: 'smile', hair: 'hime', facialHair: 'none',
      top: 'lab-coat', bottom: 'tapered', shoes: 'sneakers', accessories: ['round-glasses', 'lanyard'] },
    colors: { hair: '#243053', hairAccent: '#334775', top: '#E2F5F8', topAccent: '#237F9D',
      bottom: '#253C52', shoes: '#5187A6', accessory: '#275A77' },
  },
  {
    name: '노을 정비사',
    parts: { body: 'broad', eyes: 'bright', brows: 'low', mouth: 'grin', hair: 'cropped', facialHair: 'goatee',
      top: 'coveralls', bottom: 'straight', shoes: 'boots', accessories: ['safety-glasses', 'tool-belt'] },
    colors: { hair: '#442F2C', hairAccent: '#95553E', top: '#D86A35', topAccent: '#FCD76B',
      bottom: '#384654', shoes: '#49352D', accessory: '#623C2D' },
  },
  {
    name: '별빛 발명가',
    parts: { body: 'regular', eyes: 'wide', brows: 'raised', mouth: 'grin', hair: 'two-tone-pony', facialHair: 'none',
      top: 'hoodie', bottom: 'wide', shoes: 'sneakers', accessories: ['earrings', 'tablet-holster'] },
    colors: { hair: '#6048A6', hairAccent: '#53E6D0', top: '#7455BD', topAccent: '#6AD8C0',
      bottom: '#303654', shoes: '#F4E7D6', accessory: '#F4BC4F' },
  },
  {
    name: '숲속 멘토',
    parts: { body: 'regular', eyes: 'round', brows: 'gentle', mouth: 'smile', hair: 'silver-part', facialHair: 'beard',
      top: 'button-cardigan', bottom: 'slacks', shoes: 'loafers', accessories: ['square-glasses'] },
    colors: { hair: '#AEB5BA', hairAccent: '#EBE7DD', top: '#417360', topAccent: '#E3C795',
      bottom: '#4D463F', shoes: '#72462D', accessory: '#253D3B' },
  },
  {
    name: '야간 관제사',
    parts: { body: 'slim', eyes: 'narrow', brows: 'arched', mouth: 'calm', hair: 'shaved-lines', facialHair: 'none',
      top: 'zip-hoodie', bottom: 'tapered', shoes: 'sneakers', accessories: ['headset'] },
    colors: { hair: '#293B49', hairAccent: '#73B6BE', top: '#293E61', topAccent: '#58D2F0',
      bottom: '#171E30', shoes: '#5CABCB', accessory: '#70C5EB' },
  },
  {
    name: '사막 탐험가',
    parts: { body: 'regular', eyes: 'bright', brows: 'straight', mouth: 'smile', hair: 'short', facialHair: 'none',
      top: 'vest', bottom: 'wide', shoes: 'boots', accessories: ['bucket-hat', 'backpack'] },
    colors: { hair: '#6A4933', hairAccent: '#A97546', top: '#B98339', topAccent: '#EDE0BE',
      bottom: '#526453', shoes: '#5C4232', accessory: '#D4AB69' },
  },
  {
    name: '재즈 예술가',
    parts: { body: 'broad', eyes: 'soft', brows: 'arched', mouth: 'grin', hair: 'afro', facialHair: 'moustache',
      top: 'scarf-blazer', bottom: 'slacks', shoes: 'loafers', accessories: ['round-sunglasses'] },
    colors: { hair: '#332C35', hairAccent: '#644458', top: '#93415C', topAccent: '#EDAD62',
      bottom: '#302838', shoes: '#573742', accessory: '#E0A256' },
  },
  {
    name: '바다 설계사',
    parts: { body: 'regular', eyes: 'round', brows: 'raised', mouth: 'calm', hair: 'space-buns', facialHair: 'none',
      top: 'overshirt', bottom: 'straight', shoes: 'sneakers', accessories: ['earrings', 'round-glasses'] },
    colors: { hair: '#263D4A', hairAccent: '#406477', top: '#53B4B2', topAccent: '#F5F4DE',
      bottom: '#3B5677', shoes: '#F0B575', accessory: '#254C66' },
  },
]

export type LookOverrides = Pick<Avatar, 'parts' | 'colors'>

export function dress(base: LookOverrides, style: OfficeLook, outfitOnly: boolean): Required<LookOverrides> {
  const { top, bottom, shoes } = style.parts
  const c = style.colors
  return {
    parts: {
      ...base.parts,
      ...(outfitOnly ? { top, bottom, shoes } : { ...style.parts, accessories: [...style.parts.accessories] }),
    },
    colors: {
      ...base.colors,
      ...(outfitOnly ? { top: c.top, topAccent: c.topAccent, bottom: c.bottom, shoes: c.shoes } : c),
    },
  }
}

export function wearing(look: AvatarLook, style: OfficeLook, outfitOnly: boolean) {
  const { parts, colors } = dress({}, style, outfitOnly)
  return Object.entries(parts).every(([key, value]) =>
    Array.isArray(value)
      ? value.length === look.accessories.length && value.every(id => look.accessories.includes(id))
      : value === look[key as keyof AvatarLook]) &&
    Object.entries(colors).every(([key, value]) =>
      value.toLowerCase() === look.colors[key as keyof AvatarLook['colors']]?.toLowerCase())
}
