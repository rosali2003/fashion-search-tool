import { useEffect } from 'react'
import { formatPrice } from '../api/client.js'
import type { PairItem } from '../api/types.js'

export interface PairState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  pairs: PairItem[][]
  /** The pair on screen. Equal to pairs.length once every pair is answered or skipped. */
  index: number
  /** Winner id per pair index. A skipped pair has no entry. */
  winners: Record<number, number>
}

export const emptyPairState: PairState = { status: 'idle', pairs: [], index: 0, winners: {} }

/** Turn answered pairs into the picks sent with the profile. */
export function picksFrom(state: PairState): { winnerId: number; loserId: number }[] {
  return Object.entries(state.winners).flatMap(([i, winnerId]) => {
    const pair = state.pairs[Number(i)]

    if (!pair || pair.length !== 2) {
      return []
    }

    const loser = pair[0].id === winnerId ? pair[1] : pair[0]

    return [{ winnerId, loserId: loser.id }]
  })
}

/**
 * The onboarding A/B step: two photographs, click the one you would rather wear.
 *
 * One pair at a time and never swiped: a swipe is a verdict on one item, while
 * a choice between two is what the ELO update actually models. Skipping records
 * nothing, matching the post-search Compare card, so indifference is never
 * mistaken for a dislike. Keys 1 and 2 (or the arrow keys) pick left and right.
 */
export function PairStep({
  state,
  onPick,
  onSkip,
  onBack,
}: {
  state: PairState
  onPick: (winnerId: number) => void
  onSkip: () => void
  onBack: () => void
}) {
  const pair = state.pairs[state.index]
  const total = state.pairs.length
  const picked = Object.keys(state.winners).length

  useEffect(() => {
    if (!pair) {
      return
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return
      }

      if (e.key === '1' || e.key === 'ArrowLeft') {
        onPick(pair[0].id)
      } else if (e.key === '2' || e.key === 'ArrowRight') {
        onPick(pair[1].id)
      }
    }

    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [pair, onPick])

  if (state.status === 'idle' || state.status === 'loading') {
    return <p className="step__hint">Finding pairs from the catalog…</p>
  }

  if (state.status === 'error' || total === 0) {
    return (
      <div className="banner">
        Pairs could not be loaded right now. Continue without them — you can still compare items
        from your search results later.
      </div>
    )
  }

  if (!pair) {
    return (
      <div className="pairstep__done">
        <p>
          {picked === 0
            ? 'You skipped every pair, so nothing was recorded.'
            : `${picked} ${picked === 1 ? 'pick' : 'picks'} saved with your profile when you finish.`}
        </p>
        <button className="btn btn--link" onClick={onBack}>
          Change the last pair
        </button>
      </div>
    )
  }

  const chosen = state.winners[state.index]

  return (
    <div className="pairstep">
      <div className="pairstep__count" aria-live="polite">
        Pair {state.index + 1} of {total}
      </div>

      <div className="compare__pair compare__pair--large">
        {pair.map((item, i) => (
          <button
            key={item.id}
            className="compare__opt"
            aria-pressed={chosen === item.id}
            aria-keyshortcuts={String(i + 1)}
            onClick={() => onPick(item.id)}
          >
            {item.image_url ? (
              <img src={item.image_url} alt={item.name} />
            ) : (
              <span className="compare__noimg">No photo</span>
            )}
            <div className="compare__meta">
              <div className="b">{item.brand}</div>
              <div className="n">{item.name}</div>
              <div className="n u-num">
                {formatPrice(item.price_cents)}
                {item.material_badge ? ` · ${item.material_badge}` : ''}
              </div>
            </div>
          </button>
        ))}
      </div>

      <div className="pairstep__actions">
        {state.index > 0 && (
          <button className="btn btn--link" onClick={onBack}>
            Previous pair
          </button>
        )}
        <button className="btn btn--link" onClick={onSkip}>
          Neither — skip
        </button>
      </div>
    </div>
  )
}
