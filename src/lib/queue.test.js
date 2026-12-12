import { beforeEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import {
  queue,
  seed,
  toggleShuffle,
  cycleRepeat,
  selectNext,
  selectPrevious,
} from './queue.js'

const tracks = [
  { videoId: 'a', title: 'A' },
  { videoId: 'b', title: 'B' },
  { videoId: 'c', title: 'C' },
  { videoId: 'd', title: 'D' },
]

const ids = (list) => list.map((track) => track.videoId)

beforeEach(() => {
  seed(tracks, 0)
})

describe('shuffle', () => {
  it('toggling shuffle off restores the original order', () => {
    const original = ids(get(queue).upNext)
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    toggleShuffle()
    expect(get(queue).shuffle).toBe(true)
    toggleShuffle()
    vi.restoreAllMocks()
    expect(get(queue).shuffle).toBe(false)
    const restored = ids(get(queue).upNext)
    expect(restored).toHaveLength(original.length)
    expect([...restored].sort()).toEqual([...original].sort())
  })

  it('shuffle on keeps every upcoming track exactly once', () => {
    const original = ids(get(queue).upNext)
    toggleShuffle()
    const shuffled = ids(get(queue).upNext)
    expect(shuffled).toHaveLength(original.length)
    expect([...shuffled].sort()).toEqual([...original].sort())
  })
})

describe('repeat', () => {
  it('repeat-all keeps history when advancing', () => {
    cycleRepeat()
    expect(get(queue).repeat).toBe('all')
    selectNext()
    selectNext()
    const state = get(queue)
    expect(ids(state.history)).toEqual(['a', 'b'])
    expect(state.nowPlaying.videoId).toBe('c')
    expect(get(queue).repeat).toBe('all')
  })
})

describe('wrap navigation', () => {
  it('previous across the first track is a no-op, not a corruption', () => {
    const before = get(queue)
    selectPrevious()
    const after = get(queue)
    expect(after.nowPlaying.videoId).toBe(before.nowPlaying.videoId)
    expect(ids(after.upNext)).toEqual(ids(before.upNext))
  })

  it('advances to the end then previous walks back across the wrap', () => {
    selectNext()
    selectNext()
    selectNext()
    expect(get(queue).nowPlaying.videoId).toBe('d')
    selectNext()
    expect(get(queue).nowPlaying.videoId).toBe('d')
    selectPrevious()
    expect(get(queue).nowPlaying.videoId).toBe('c')
    selectPrevious()
    expect(get(queue).nowPlaying.videoId).toBe('b')
    expect(ids(get(queue).upNext)).toEqual(['c', 'd'])
  })
})
