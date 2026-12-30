# Stage 1 — Visual travel and encounters

**Delivery order** — Implement on `main` first. Immediately port the same change to `feature/granular-map-editor`. Then hand both builds to the user for manual feedback. [Stage 2](lorebook-permanent-location-updates.md) and [Stage 3](living-world-library.md) are separate work.

## What the player should experience

When the party actually travels, a visual representation opens automatically. The player can see where the party started, how far it moved and where it stopped. If an encounter happens, show it at the point it occurs and make clear whether the journey stopped. The player should be able to connect the encounter to the journey without opening a GM tool or reading a diagnostic log.

For example, the player sets out for a village an hour away. Twenty minutes in, riders appear on the road and the server stops travel. The display ends that leg at the meeting point. It shows what the party can perceive about the riders and leaves the next decision to the player. It must not show the party arriving at the village or advance the clock through the remaining forty minutes.

The visual format is deliberately open. A route on a map and a compact journey view are possibilities. Settle the first presentation with the user before building it. Placement, animation, dismissal and pacing remain design choices. Keep this pass focused on player travel.

## Implementation on main

1. Trace `advanceTravel`, `executeTravel` and `travelSummary` in `src/multihog/party-travel.js` through the committed result to the player view. Identify how to distinguish a new leg from a reload, a survey, a rejected attempt or a repeated delivery.
2. Expose only player-safe facts from the authoritative result. Use actual positions, elapsed time, the known route and the resolved stopping point where available. Reuse shared geometry from `map-enroute-lib.js` and `world-chart.js` where applicable. Open-country travel and unknown destinations must still make sense without inventing a road or revealing hidden geography.
3. Show confirmed encounters during travel, including interruptions. Distinguish an observable encounter from a private geometric crossing. Never send the GM traffic list, hidden identities, future encounters or private causes to the player display. Handle random travel events according to their actual outcome.
4. Keep presentation read-only. Replaying or dismissing it cannot reroll an encounter, move the party or advance time. Avoid duplicate openings on retries and stale results after switching chats. Let subsequent travel resume from the committed position.
5. Update the player guide, both themes for any new controls and offline regression coverage. Keep the change independent of the feature branch's world editor and library work.

## Verification and immediate port

- **No dyno and no browser testing in Stage 1**, including startup checks. Run the applicable automated Vitest, Jest and ESLint checks. Cover ordinary arrival, a stopped encounter, an undetected crossing, open-country movement, duplicate delivery and resumption. Start with `tests/party-travel.test.js`.
- Commit the focused change on `main`. Immediately port it to `feature/granular-map-editor` before starting any other feature. Preserve branch-specific behavior and unrelated work. Repeat automated checks on the feature branch and record both commit IDs. Keep both local unless the user requests a push.
- The user tests manually and gives feedback. Provide a short walkthrough for uninterrupted travel, an encounter and continuing afterward. Report visual appearance and interaction feel as unverified until the user evaluates them. Apply agreed refinements on main first and keep the feature branch in sync.
