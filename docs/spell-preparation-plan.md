# Spell preparation and Long Rest

Design handoff for the next chat. No runtime work has started. Read the root AGENTS.md first. Start with the small slot-editing experiment below before building the full sequence.

## Player experience

Ignis finishes a long rest with zero of three level 1 slots remaining. The narrator calls Long Rest once the fiction establishes completion. The harness applies eligible recovery once. Ignis now has three slots and the same prepared spells. The agent asks “Would you like to prepare spells or keep your current selection?”

- **Keep current** resumes play immediately. No spellbook retrieval or preparation model call.
- **Begin preparation** opens a separate exchange for eligible party members. Load only their relevant rules and spell sources. Let the player pick spells or ask for a suggested selection. Show additions, removals and capacity before confirmation.
- **Confirm** updates the selected caster’s prepared names. Preserve slot counts, learned spells, unrelated annotations and other characters. Return a short outcome to narration. Keep reference documents and working dialogue out of ordinary chat.
- **Cancel, close or fail** leaves prior selections and committed recovery intact. Retrying preparation must never replay the rest.

The narrator chooses when to invoke tools. Existing scheduled work (State Tracker, Lorebook Agent, map classification) keeps its own triggers. Define one owner for each mutation so the tracker cannot repeat a tool’s recovery or expenditure.

## What goes where

| Information | Proposed home | When needed |
| --- | --- | --- |
| Castable spells, cantrips and slot counts | Existing plain-text SPELLS and PARTY lines | Ordinary play |
| Personal learned repertoire | Editable character-specific text, separately retrievable | Learning, level-up and preparation |
| Class spell lists and rules | Reusable text documents assigned through the Progression Documents system | Only for explicitly enabled sequences |
| Casting model, eligibility, capacity and exceptions | Per-character rules, exact editing surface undecided | Character creation, progression, rest and preparation |

Keep existing campaigns working as spontaneous casters by default. Never infer a complete learned repertoire from a prepared subset. When enabling preparation, offer the current list as a starting point for player review.

Support two preparation sources. A wizard learns from a class list or discovered scrolls and prepares from a personal book. A divine caster may prepare from the eligible class list directly. A spontaneous caster learns at level-up and skips preparation. Keep cantrips and always-available exceptions separate from ordinary capacity. Defer per-copy Vancian casting and mana systems.

## Implementation order

### 1. Prove surgical slot edits

Trace tracker prompt, response handling and revision-checked commit before choosing command syntax. Start with a pure text edit and tests. A proposed instruction carries caster, slot level and signed change. Upcasting spends the actual slot level. Never infer the caster from the first matching line.

```diff
 [SPELLS]
 Cantrips: Fire Bolt, Mage Hand
-Level 1 (3/3): Shield, Magic Missile
+Level 1 (2/3): Shield, Magic Missile
 [/SPELLS]
```

In the same fixture include a bard with `Spells: Level 1 (3/3): Healing Word` inside PARTY. Assert byte-for-byte preservation outside the intended digits, including line endings, spacing and homebrew notes. Cover multiple casters, duplicate names, missing targets, exhausted slots, over-recovery and repeated delivery. Skip and report ambiguous or invalid operations. Never block manual saves or silently replace a whole block. Keep plain text as the sheet, with no parallel JSON representation.

### 2. Add Long Rest as a narrator tool

Trace Level Up invocation and reuse its lifecycle where practical. Define recovery from applicable game and character rules. Start with slots, then account for HP, charges and other resources already handled by the tracker. Distinguish intending to rest from completing one. Handle interrupted rests, retries, partial recognition and simultaneous tracker work explicitly. Offer preparation only after acknowledged recovery and only for eligible casters.

### 3. Add on-demand documents and an isolated preparation draft

Extend existing document assignments with explicit purposes such as learning and preparation. Preserve existing progression behavior. Begin with a tiny original Markdown fixture grouped by spell level. Test that ordinary turns, declined offers and unrelated characters receive no extra documents. Never fall back to inventing a missing spell list.

Bind the draft to the chat UUID, caster, source selection and expected revisions. Use the existing SQLite component writers and conflict handling. A stale draft must not overwrite manual edits or another chat. Recheck the selection against available rules on confirmation. When free-form rules are unclear, show the uncertainty and leave manual editing available. Keep working context bounded.

### 4. Connect learning and build the library

At level-up, supply eligible class entries and existing knowledge, offer new choices, then commit learning separately. Reuse preparation when permitted. Character creation and scroll learning can follow. Extract shared sequence code only where Level Up and Preparation demonstrate the same need.

No edition is locked in. Prefer original text and material verified against the [official SRD releases](https://www.dndbeyond.com/srd) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Record source version, attribution, license and modifications with distributed documents. Review other licenses separately. Test one class and a few spells before expanding. Check balance against Multihog saves, shared slots and rest rules.

## Where to start reading

- `public/scripts/extensions/multihog/constants.js` and `src/state/defaults.js` within that extension for memo conventions and tracker guidance.
- `src/multihog/state-tracker-executor.js` and `src/multihog/manual-tracker-plan.js` for execution and document attachment.
- `public/scripts/multihog/` for `level-up-agent.js`, `level-up-working-state.js`, `level-up-contract.js`, `level-up-docs-ui.js` and `progression-guidance.js`. Also inspect `src/multihog/level-up-generation.js`.
- Extension tests for Level Up, direct progression plans and tracker behavior. Add focused tests for each phase. Run extension `npm test`, ESLint on changed JS, relevant storage suites if touched, and `git diff --check`.

## Decisions for the next design pass

1. How should the tracker address a companion unambiguously while preserving arbitrary names and free-form text?
2. Where can players edit personal books without injecting them into every turn? How should copies and branches inherit them?
3. Which rules determine rest eligibility, preparation capacity and exceptions? How should the UI handle several eligible companions?
4. Can existing Level Up controls support a reviewable text diff, or do we need a dedicated picker? Keep button labels on one line and let groups wrap.
