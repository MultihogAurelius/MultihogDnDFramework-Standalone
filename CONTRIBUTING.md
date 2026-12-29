# PR / Boon Gatekeeping (The 10-Second Rule)

Every pull request, including a boon, must open with **2–3 short sentences in plain English, with zero jargon**. Write for a tech-savvy reader who has no specialist knowledge of your work.

1. What problem do actual users face, and what gets better for them?
2. Why does this need to live in `main`? If a standalone plugin could solve it, why does the framework need to change?

**Assume the maintainer knows nothing about your proposal.** Your summary must introduce the problem and solution before discussing implementation details, dependencies, limitations or prerequisites. If understanding your summary requires already understanding your PR, you have failed to summarize it.

Make the benefit clear enough to justify the work of reviewing and maintaining the change. If I can't understand the purpose and value in **10 seconds**, I'll close the PR immediately without reading further. If the summary looks like unedited AI output, I'll reject it immediately.

## What belongs here

I welcome focused fixes and improvements that make Multihog better for players and campaign creators. That could mean fixing a lost turn after a reload, making character creation easier, speeding up long campaigns, or adding a feature many groups could use.

**Give each PR one clear purpose.** Keep unrelated cleanup and extra features separate. After the opening summary, show me what changes for users and how you checked it. For a bug, give me steps to reproduce it and the result after the fix. For a feature, walk me through a typical use case. Flag any trade-offs, especially for existing saves.

Independent plugins, optional adapters and external bridges belong in their own repositories, even if packaged under `extras/`. If the framework blocks a plugin, explain the limitation and submit the smallest useful framework change separately.

## Proportionality

**The more lines you add and the more deeply you change core behavior, the greater and more widespread the benefit must be.** Even a small edit can carry significant risk if it changes how every campaign works.

Tell me who benefits, how much it improves their experience, and why a smaller change won't do. I need to be convinced that the benefit justifies the review time, the risk of breaking existing features, and the ongoing maintenance. If I'm not convinced, I'll reject the PR.

If you're adding 20,000 lines for a feature that appears to benefit only you, don't submit it here. Build a plugin or maintain your own fork.

## AI is welcome

**It's perfectly fine for AI to write 100% of the code.** You’re responsible for what you submit.

**Your involvement must be evident in the PR and the review discussion.** You don’t need to be able to read source code. You do need to understand the architectural logic behind your change. In your own words, explain which parts of Multihog it affects, how they work together, and why the solution needs to reach that far.

Tell me what you personally checked to confirm the change solves the user’s problem. If I’m not convinced you understand the change, I’ll reject the PR.

If the PR looks like half-baked, “vibe-coded” bloat that you don't understand yourself, I'll reject it.

## Answer questions personally

If I ask a clarifying question, speak to me directly in the PR thread, in your own words. Passing my question to an AI assistant and relaying its answer in place of a personal response means **immediate rejection**.
