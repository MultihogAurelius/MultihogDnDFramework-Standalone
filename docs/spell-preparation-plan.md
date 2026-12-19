# Conversational spell preparation

Design for Multihog at `9917e5f`. This replaces the earlier spellbook plan. It describes proposed behavior.

A player should be able to say “Enemy mages wrecked us yesterday. What can we do about that?” and leave with a useful set of spells. They can accept a recommendation in seconds or spend twenty turns learning how their magic works. Both paths end with the same editable preview and an explicit choice to apply it.

## Long Rest banner and eligibility

Show the banner as soon as the Long Rest wizard starts, before it begins checking participants. Keep the same banner visible through processing and update it in place. Preserve existing spell selections throughout recovery.

Use the Level Up banner pattern above the chat composer, with a distinct label, icon and muted purple accent. Keep button labels on one line and let controls wrap on narrow screens.

1. **Loading.** Render a spinner and **Long Rest · Checking who can prepare spells…** before starting the eligibility request. Keep preparation actions unavailable while the result is pending.
2. **Mark participants.** In its first pass, the Long Rest wizard assesses each resting actor using their sheet, class, archetype and explicit campaign guidance. Mark eligible actors **Can prepare spells** on the rest roster. Spell slots alone do not establish eligibility. The model makes this judgment without a hardcoded class table or mandatory casting-mode setting.
3. **Finish recovery.** Keep the banner busy while recovery is pending. Carry the marks with this chat's rest result. They apply only to this rest. Do not write a permanent casting trait into the memo.
4. **Ready.** Once recovery succeeds, use the marked roster for both the banner count and the caster picker. If nobody qualifies, clear the loading banner without offering preparation. Otherwise update it in place as shown below.

> ✦ **Spell preparation available** · 3 characters can prepare spells
> **Prepare spells** · **Dismiss**

- Spontaneous casters such as sorcerers learn or replace spells through ordinary progression and may still be edited manually.
- If eligibility fails, replace the spinner with an explanation and a retry action. An unknown result must never be treated as an empty roster. Retrying eligibility must never replay recovery.
- Dismiss keeps everyone's selections. The Long Rest wizard handles eligibility. The separate Preparation Agent runs only when the player requests advice for a caster. Ignoring, cancelling or failing preparation leaves the completed rest intact.
- Open directly on a sole eligible actor. Otherwise show a caster picker. After applying one actor's preparation, let the player choose another or finish. Never generate for the whole party automatically.
- If Level Up is also pending, keep both actions accessible. Read the latest sheet when starting a session so completed progression is reflected.

**Integration dependency.** This baseline has Level Up banner infrastructure but no dedicated Long Rest completion hook identified. Connect the banner to wizard start, eligibility results and recovery completion for the same chat and rest. Offer preparation once even when resources were already full. Ignore stale results. A mention of resting, a slot refill, a retry or a replay of earlier narration must never independently open preparation.

## The wizard

Use the familiar Level Up presentation with a Companion-style conversation alongside an editable **Proposed preparation** pane. Stack the panes on small screens. Keep the actor's name visible. Let the player enter a request before the first call or ask for an immediate recommendation.

Start with one recommended complete loadout and a short explanation tied to the adventure. Mention two other tactical directions in prose when useful. If the player asks a specific question, answer it directly. There is no mandatory menu or fixed sequence of steps.

| Player says | Advisor behavior |
| --- | --- |
| “We're infiltrating a manor. Keep Misty Step.” | Offer a stealth-oriented selection that keeps the requested spell. |
| “Why would I ever take Grease?” | Explain when it helps, its drawbacks and how allies might exploit it. Leave the preview alone. |
| “Does anyone else already cover that?” | Consult the visible party sheet and flag uncertainty where information is missing. |
| “Go with the first idea, but give me a way out if things go wrong.” | Revise the proposal using the conversation and the latest edited preview. |
| “You know where we're going. Sort me out.” | Give a ready-to-apply recommendation with minimal explanation. |

The advisor should be concise by default, teach on request and explain trade-offs in practical language. Respect a player's preference for theme, mischief or experimentation. Distinguish ordinary rules, campaign overrides and rulings that need the GM. Use only what the party could reasonably know. Never reveal hidden encounters or privileged narrator information.

Keep the conversation private to the current chat, actor and preparation session. Support repeated turns with bounded context, retaining the current draft and relevant player instructions. Keep it out of the adventure transcript, Companion history and State Tracker lookbacks. Warn before discarding an edited draft on actor switch or close. Cancel leaves the recovered sheet unchanged.

## What the agent receives

- The selected actor's current sheet, including class, archetype, level, abilities, current spells, slot rows and relevant notes.
- Enough visible party information to discuss complementary choices, plus recent player-visible adventure context.
- **Spell Preparation**, a compact built-in Markdown document containing only the preparation section of Multihog Core.
- Optional player-supplied preparation documents assigned to this actor, the current request, relevant session conversation and the latest editable draft.

### Shared preparation guidance

Author the preparation section once in [progression-guidance.js](../public/scripts/multihog/progression-guidance.js). Embed that same Markdown in **Multihog Core** for character creation and Level Up, and expose it on its own as **Spell Preparation** for Long Rest eligibility and the Preparation Agent. Send only the compact document to those two workflows by default. Neither needs Core's unrelated progression tables. Do not maintain a second copy or extract rules by parsing headings at runtime.

Make the section self-contained. State the ruleset, identify who prepares spells and include a table of preparation limits by class, level and relevant archetype. Cover casting modifiers, always-prepared spells and multiclass exceptions. Distinguish preparation capacity from spell slots and spells learned at level-up.

In Core, replace the blanket “There is no daily preparation” instruction. Clarify that keeping learned spells during progression does not require every learned spell to remain prepared. Character creation should use the shared guidance to choose an initial active selection.

### Optional player guidance

Reuse the Progression document library. Give each actor independent **Level Up** and **Spell Preparation** assignments so the same document can serve either or both workflows. Accept ordinary text or Markdown without a required structure. Players may supply a personal grimoire, class list, homebrew spell descriptions, a different edition's rules or campaign restrictions. No user document is required.

Follow explicit player and campaign instructions, then assigned guidance, then bundled defaults. Use model knowledge for the spell repertoire and remaining details. Ask when a consequential conflict or an unfamiliar spell cannot be resolved from context.

**All preparation rules live in the prompt and guidance.** Supply the allowance document as text during preparation. Never parse it into executable rules. The model handles counts, tiers, class eligibility, exceptions and spell selection. No frontend or backend gameplay validation, capacity field, verification call, bundled spell catalogue or separate spellbook store.

## Plain-text proposal contract

The agent replies in natural language. When proposing a change, include exactly one complete replacement in the actor's native memo format. Instruct the agent to retain slot counters, cantrips, empty rows, formatting, annotations and unaffected spells. Never infer preparation capacity from slot counts.

For the player, return the whole spell section.

```text
[SPELLS]
Cantrips: Fire Bolt, Mage Hand, Light
Level 1 (4/4): Shield, Magic Missile, Detect Magic
Level 2 (3/3): Misty Step, Velkar's Grasp (60 ft, STR save, spectral chains restrain one target, concentration up to 1 min)
Level 3 (2/2): Counterspell, Fireball
[/SPELLS]
```

For a companion, return only that member's complete group of spell lines in the existing party format. The selected actor determines the destination. Never ask the model to reproduce the entire party.

```text
Spells: Cantrips: Fire Bolt, Light
Spells: Level 1 (3/3): Magic Missile, Shield, Burning Hands
```

- A conversational answer leaves the preview unchanged. A single clear proposal updates the editable preview. If the response contains competing or incomplete proposals, keep the previous draft and let the player clarify or edit manually.
- Send manual preview edits back on the next turn. Keep a draft intact when generation fails. Ignore late replies from another session or an older draft.
- Use the text itself throughout. No JSON, spell objects, swap lists, per-spell toggles or reconstruction from diffs.

### Custom spells must explain themselves

Apply this instruction to **both the Progression Agent and the Preparation Agent**, including spontaneous casters learning spells at level-up.

Use names alone for familiar standard spells. For homebrew or unfamiliar spells, include a concise parenthetical with enough mechanics to adjudicate the spell later. Include relevant targets, range, action cost, save, effect, duration and concentration as needed. For a modified standard spell, describe the deviation. Preserve existing descriptions on retained spells. Ask for missing mechanics instead of inventing a definitive rule from a name.

The memo must remain usable when the preparation document is absent from the next adventure turn. Preserve commas and other punctuation inside descriptions. Do not split the draft into individual spells to save it. Check existing rendering and slot spending against these examples.

## Applying the proposal

**Apply preparation** takes the visible, player-edited text and uses the ordinary State Tracker memo editing path. Only the selected player's spell section or the selected companion's spell lines are replaced. Preserve every unrelated character, note and field verbatim. Keep ordinary manual memo editing available regardless of formatting.

The writer protects the destination and revision. If it cannot uniquely locate the intended text, report the skipped edit and keep the draft available for manual use. If the sheet changed during discussion, refuse the stale write and offer fresh review. Never overwrite newer slot expenditure or silently reapply a draft to another chat. Report success only after the normal SQLite-backed write is acknowledged.

No preparation PATCH, narrated command, replayable tracker event or separate persistence path. Existing slot-spending PATCH behavior continues unchanged.

## Acceptance checks

1. Delay eligibility and verify the loading banner is visible before the request starts. Rest a mixed party and verify only eligible participants are marked. Check that the same banner becomes actionable after recovery and the count and picker match the marks. Test an empty result, failed check and retry separately. Verify no duplicate recovery or banner and no Preparation Agent call on dismissal.
2. Open one caster, request a recommendation, ask several rules questions and manually edit the preview. Verify the next revision incorporates the edit and discussion alone never changes the memo.
3. Apply a player proposal and a companion proposal separately. Verify the exact reviewed text lands in the intended location and all unrelated memo text survives. Cancel another session and verify recovery remains committed.
4. Assign a custom spell document to one actor only. Verify the agent includes its mechanics inline. Test the same behavior on level-up. In a subsequent adventure turn without that document, verify the description is available and spending a slot changes only the counter.
5. Verify the standalone guidance matches the preparation section in Core. Check that creation and Level Up receive it once through Core and that Long Rest eligibility and preparation receive only the compact built-in document plus applicable user guidance. Exercise a house-rule selection outside ordinary allowances. Verify no code rejects, corrects or trims the reviewed content on gameplay grounds.
6. Test ambiguous party boundaries, stale revisions, chat switches, failed writes and delayed replies. No wrong-target write, lost newer edit or false success.
7. Verify coexistence with Level Up, narrow-screen controls and ordinary spontaneous progression. Run extension tests and ESLint on changed JavaScript during implementation.
