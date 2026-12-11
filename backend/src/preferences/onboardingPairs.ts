/**
 * Pairs for the onboarding A/B step.
 *
 * The post-search Compare card draws its pair from results the shopper has just
 * seen. Onboarding has no results yet, so pairs come from the catalog instead,
 * and they are chosen for what one click can teach `applyComparison`:
 *
 * - Both sides share a garment group: the subcategory where there is one
 *   (jeans vs. jeans, not jeans vs. skirt), else the category. Shirt vs. shirt
 *   says something about taste; shirt vs. dress mostly says what the shopper
 *   happened to want today.
 * - Only everyday clothing is shown (see ONBOARDING_CATEGORIES). Accessories,
 *   intimates and swimwear make poor first impressions and, in this catalog,
 *   include yoga mats.
 * - The sides differ on brand, primary fibre or silhouette, the only three
 *   dimensions ELO updates. A pair that matches on all three teaches nothing.
 * - Pairs touching a brand the shopper selected are preferred, so the step
 *   refines the priors they just declared rather than wandering the catalog.
 * - No product appears twice, and groups are visited round-robin so eight
 *   pairs are not eight pairs of jeans.
 */

export interface PairCandidate {
  id: number
  brand: string
  /** What the two sides of a pair must share; see `garmentGroup`. */
  group: string
  primary_fiber: string | null
  silhouette: string | null
}

export const ONBOARDING_PAIRS = 8

/** Categories pairs are drawn from. */
export const ONBOARDING_CATEGORIES = [
  'top',
  'bottom',
  'knitwear',
  'dress',
  'outerwear',
  'jumpsuit',
] as const

/** Subcategories left out even inside an allowed category. */
export const EXCLUDED_SUBCATEGORIES = ['bra-top', 'bikini-top', 'bikini-bottom'] as const

/** The group two paired products must share: subcategory when known, else category. */
export function garmentGroup(category: string, subcategory: string | null): string {
  return subcategory ? `${category}/${subcategory}` : category
}

/** Hard cap on picks accepted with a profile, whatever the client sends. */
export const MAX_ONBOARDING_PICKS = 20

/** Products considered per group per round; bounds the pairwise search. */
const POOL_PER_GROUP = 40

/** Dimensions on which two products differ and both values are known. */
export function pairSignal(a: PairCandidate, b: PairCandidate): number {
  let signal = 0

  if (a.brand !== b.brand) {
    signal++
  }

  if (a.primary_fiber && b.primary_fiber && a.primary_fiber !== b.primary_fiber) {
    signal++
  }

  if (a.silhouette && b.silhouette && a.silhouette !== b.silhouette) {
    signal++
  }

  return signal
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items]

  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))

    ;[out[i], out[j]] = [out[j], out[i]]
  }

  return out
}

function bestPair<T extends PairCandidate>(pool: T[], selected: Set<string>): [T, T] | null {
  let best: [T, T] | null = null
  let bestScore = 0

  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i]
      const b = pool[j]
      let score = pairSignal(a, b)

      if (score === 0) {
        continue
      }

      if (selected.has(a.brand) || selected.has(b.brand)) {
        score += 1
      }

      // Strictly greater: the pool is shuffled, so ties resolve differently on
      // each call and two shoppers with the same answers see different pairs.
      if (score > bestScore) {
        best = [a, b]
        bestScore = score
      }
    }
  }

  return best
}

export function pickOnboardingPairs<T extends PairCandidate>(
  items: T[],
  opts: { selectedBrands?: string[]; count?: number; random?: () => number } = {},
): [T, T][] {
  const random = opts.random ?? Math.random
  const count = opts.count ?? ONBOARDING_PAIRS
  const selected = new Set(opts.selectedBrands ?? [])

  const byGroup = new Map<string, T[]>()

  for (const item of shuffle(items, random)) {
    const list = byGroup.get(item.group) ?? []

    list.push(item)
    byGroup.set(item.group, list)
  }

  const groups = [...byGroup.keys()]
  const used = new Set<number>()
  const pairs: [T, T][] = []
  let progressed = true

  while (pairs.length < count && progressed) {
    progressed = false

    for (const group of groups) {
      if (pairs.length >= count) {
        break
      }

      const pool = (byGroup.get(group) ?? [])
        .filter((item) => !used.has(item.id))
        .slice(0, POOL_PER_GROUP)
      const pair = bestPair(pool, selected)

      if (!pair) {
        continue
      }

      used.add(pair[0].id)
      used.add(pair[1].id)
      // Randomise which side each product lands on, so a left-hand habit does
      // not read as a preference for whatever the picker happened to put first.
      pairs.push(random() < 0.5 ? pair : [pair[1], pair[0]])
      progressed = true
    }
  }

  return pairs
}
