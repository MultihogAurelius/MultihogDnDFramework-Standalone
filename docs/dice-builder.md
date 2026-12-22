# Custom RNG Builder

Under **Narrator Configuration → Advanced RNG Settings**, open **Custom RNG Builder**. The editor opens with the current chat’s settings. The **d100 percentile** preset includes roll-under checks and a pre-seeded d100 queue. In **AI Dice Wizard**, describe your rules and choose **Generate with AI** to send the description to your configured model. Presets work without AI. Presets replace the open draft. Cancel discards the draft.

For the skill example, choose **3d6 + damage**. Expand **SkillCheck · schema and test roll**, leave Mira, Stealth and 14 in place, enter `3,5,3` under **Sample dice**, and choose **Test roll**. The resulting 11 succeeds by 3. Clear the sample to try fresh dice. Test rolls run locally and never affect a turn.

**Apply** saves the RNG settings for this chat. **Use built-in RNG** restores the standard dice rules. The main RNG switch still controls whether dice run.

## Designing a tool

Start with one tool. Add another if you need different inputs, such as a damage roll without a target. Choose an operation in **Advanced settings**. Describe when the Narrator should use the tool, including any homebrew interpretation. Existing authored prompt overrides remain in control. Review warnings for old tool names or queue references.

| Operation | Example |
| --- | --- |
| roll | Supply `2d6+3` or fix the formula to `1d8`. |
| check | Fix `3d6` and `lte` for roll-under. Use `gte` for roll-over. Equality succeeds. A positive margin favors success. |
| integer | Set inclusive bounds 0 and 1 and labels Heads, Tails for a coin. |
| choice | Use Rain, Sun with weights 1, 2 to make Sun twice as likely. Omit weights for equal probabilities. |
| faces | Blank, Blank, Star gives Star one chance in three. |
| pool | Use four six-sided dice with `gte` and target 5 to count fives and sixes. Matches and total are separate fields. |
| explode | Set sides and trigger to 6 for another die on each six. The cap bounds extra draws. A final triggering die at the cap is reported. |

A **fixed** input stays on the server. **Required** and **optional** inputs are visible to the Narrator under their argument names. An optional target without a default returns a raw total when omitted. **Disabled** inputs are unavailable. Percentage display is explicit. For mechanics outside these operations, use raw dice and describe the adjudication in the tool description.

## Queues

Choose **D20 queue** or **D100 queue** for an editable starting point. Use **Add queue** or the **Add D20 queue** and **Add D100 queue** buttons to keep your current tools. Duplicate a queue to make a variation. A profile can run entirely on queues.

Each queue has 1–32 rows and up to eight named columns. Each cell shows the total of its formula, such as `2d6+3`. Use up to 20 dice per cell. Tell the GM when to advance rows and which columns to read. For example, use Attack for a strike and Damage from the same row on a hit. The preview uses sample rolls.

On exhaustion, **stop** pauses until the next turn, **wrap** starts over at row one, and **tool** directs the GM to call the selected enabled tool. Tool fallback requires function calling. The four-queue limit includes pre-seeded lists.

## Timing and recovery

The version 1 profile supports up to eight named tools. By default they run on demand, including during combat. Use a provider with function calling. The separate combat initializer still handles initiative.

For a fixed raw formula without arguments, **Pre-seed** creates a private list of 12 results instead of a callable tool. Up to four lists can coexist with on-demand tools. Each list starts at 1 for the turn or combat batch. The Narrator is instructed to consume results in action order, reveal only used results, and pause on exhaustion. Offering choices consumes no dice. Keep any target already shown when resolving the selected choice.

The server freezes the profile with the prompt and checkpoints combat batches. Retries reuse frozen queues and committed calls return the recorded answer. Queue consumption within the prose is interpreted by the Narrator.
