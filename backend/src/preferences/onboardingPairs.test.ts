import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  garmentGroup,
  pairSignal,
  pickOnboardingPairs,
  type PairCandidate,
} from './onboardingPairs.js'

const item = (
  id: number,
  brand: string,
  group: string,
  fiber: string | null = 'cotton',
  sil: string | null = 'fitted',
): PairCandidate => ({ id, brand, group, primary_fiber: fiber, silhouette: sil })

/** Deterministic Park–Miller generator, so tests do not depend on Math.random. */
const seeded = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647

  return (seed - 1) / 2147483646
}

test('pairSignal counts only dimensions where both values are known and differ', () => {
  assert.equal(pairSignal(item(1, 'gap', 'top'), item(2, 'gap', 'top')), 0)
  assert.equal(pairSignal(item(1, 'gap', 'top'), item(2, 'uniqlo', 'top')), 1)
  assert.equal(
    pairSignal(
      item(1, 'gap', 'top', 'cotton', 'fitted'),
      item(2, 'uniqlo', 'top', 'linen', 'relaxed'),
    ),
    3,
  )
  assert.equal(pairSignal(item(1, 'gap', 'top', null), item(2, 'gap', 'top', 'linen')), 0)
})

test('pairs never cross garment groups', () => {
  const items = [
    item(1, 'gap', 'top'),
    item(2, 'uniqlo', 'dress'),
    item(3, 'aritzia', 'top'),
    item(4, 'rihoas', 'dress'),
  ]
  const pairs = pickOnboardingPairs(items, { random: seeded(1) })

  assert.equal(pairs.length, 2)

  for (const [a, b] of pairs) {
    assert.equal(a.group, b.group)
  }
})

test('pairs that teach nothing are never offered', () => {
  const items = [item(1, 'gap', 'top'), item(2, 'gap', 'top'), item(3, 'gap', 'top')]

  assert.deepEqual(pickOnboardingPairs(items, { random: seeded(2) }), [])
})

test('no product appears in two pairs, and count is respected', () => {
  const brands = ['gap', 'uniqlo', 'aritzia', 'rihoas']
  const items = Array.from({ length: 40 }, (_, i) =>
    item(i + 1, brands[i % 4], i % 2 ? 'top' : 'bottom'),
  )
  const pairs = pickOnboardingPairs(items, { count: 8, random: seeded(3) })
  const ids = pairs.flat().map((p) => p.id)

  assert.equal(pairs.length, 8)
  assert.equal(new Set(ids).size, ids.length)
})

test('garment groups are visited round-robin', () => {
  const brands = ['gap', 'uniqlo']
  const items = [
    ...Array.from({ length: 20 }, (_, i) => item(i + 1, brands[i % 2], 'top')),
    item(100, 'gap', 'dress'),
    item(101, 'uniqlo', 'dress'),
  ]
  const pairs = pickOnboardingPairs(items, { count: 3, random: seeded(4) })

  assert.ok(pairs.some(([a]) => a.group === 'dress'))
})

test('pairs touching a selected brand are preferred', () => {
  const items = [
    item(1, 'gap', 'top', 'cotton', 'fitted'),
    item(2, 'uniqlo', 'top', 'cotton', 'fitted'),
    item(3, 'rihoas', 'top', 'cotton', 'fitted'),
  ]

  for (let seed = 1; seed <= 20; seed++) {
    const [pair] = pickOnboardingPairs(items, {
      count: 1,
      selectedBrands: ['rihoas'],
      random: seeded(seed),
    })

    assert.ok(
      pair.some((p) => p.brand === 'rihoas'),
      `seed ${seed}`,
    )
  }
})

test('garmentGroup uses the subcategory when known', () => {
  assert.equal(garmentGroup('bottom', 'jeans'), 'bottom/jeans')
  assert.equal(garmentGroup('dress', null), 'dress')
})
