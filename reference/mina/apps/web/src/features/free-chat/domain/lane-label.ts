import type { FreeChatLane } from '@mina/contracts/modules/free-chat'

/** `Lane 2 · Critic`; a lane without a preset is just `Lane 2`. */
export const laneTitle = (lane: Pick<FreeChatLane, 'ordinal' | 'name'>, laneWord: string): string =>
  lane.name ? `${laneWord} ${lane.ordinal} · ${lane.name}` : `${laneWord} ${lane.ordinal}`
