# PR / Boon Gatekeeping (The 10-Second Rule)

Every pull request, including a boon, must open with **2–3 short sentences in plain English, with zero jargon**. Write for a tech-savvy reader who has no specialist knowledge of your work.

1. What problem do actual users face, and what gets better for them?
2. Why does this need to live in `main`? What prevents a standalone third-party plugin from solving it?

Make the benefit clear enough to justify the work of reviewing and maintaining the change. If I can't understand the purpose and value in **10 seconds**, I'll close the PR immediately without reading further. If the summary looks like unedited AI output, I'll reject it immediately.

## Proportionality

**The more lines you add and the more deeply you change core behavior, the greater and more widespread the benefit must be.** Even a small edit can carry significant risk if it changes how every campaign works.

Tell me who benefits, how much it improves their experience, and why a smaller change won't do. I need to be convinced that the benefit justifies the review time, the risk of breaking existing features, and the ongoing maintenance. If I'm not convinced, I'll reject the PR.

If you're adding 20,000 lines for a feature that appears to benefit only you, don't submit it here. Build a plugin or maintain your own fork.

## AI is welcome

**It's perfectly fine for AI to write 100% of the code.** You’re responsible for what you submit. Be ready to explain how it works, why the change needs to be this large, and how you checked that it solves the user's problem.

If the PR looks like half-baked, “vibe-coded” bloat that you don't understand yourself, I'll reject it.

## What belongs here

Fully independent plugins, including those packaged under `extras/`, optional adapters and external bridges, belong in their own repositories. If a plugin needs a change to the framework, submit the smallest useful change separately and explain what the framework currently prevents.

## Answer questions personally

If I ask a clarifying question, speak to me directly in the PR thread, in your own words. Passing my question to an AI assistant and relaying its answer in place of a personal response means **immediate rejection**.
