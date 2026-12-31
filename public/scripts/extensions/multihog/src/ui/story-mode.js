import { installSmoothStreamingMenu } from './story-smooth-streaming.js';
import { getChatIdentity } from '../../../../chat-state-client.js';
import { getSmoothStreamingDelay } from '../../../../multihog/generation-draft-display.js';
import { advancePilotRevealCursor, buildPilotRevealTarget } from '../../../../multihog/spectator-pilot.js';

const STORY_MODE_KEY = 'rpg_tracker_story_mode';
const PILOT_THOUGHT_PAUSE_MS = 2000;
const PILOT_ACTION_END_PAUSE_MS = 2000;

// A queued Pilot turn clears native rows before loading the committed chat.
// The temporary page carries only the existing reveal controls, never a .mes.
export function holdPilotPage(reload, identity, chat, aside, action) {
    if (identity.chatId !== reload.chatId || !['loading', 'loaded'].includes(identity.state)) return false;
    if (!reload.page) {
        const page = chat.ownerDocument.createElement('div');
        page.className = 'rt-story-page rt-story-page-steady rt-story-pilot-pending';
        aside.classList.add('rt-story-thought-steady');
        page.append(aside, action);
        reload.page = page;
    }
    if (!reload.page.isConnected) chat.append(reload.page);
    return true;
}

/** A view over native message nodes. Never replace the transcript or its composer. */
export function installStoryMode({ getChat, getPortrait = () => '', showMoreMessages, autoScroll = () => true, isGenerating = () => false, undoPending = null }) {
    const chat = document.querySelector('#chat');
    const toolbar = document.querySelector('#top-settings-holder');
    if (!chat || !toolbar || document.querySelector('#rt-story-toggle')) return;

    const slot = document.createElement('div');
    slot.className = 'drawer';
    slot.innerHTML = '<button type="button" id="rt-story-toggle" class="drawer-icon fa-solid fa-book-reader closedIcon" aria-keyshortcuts="Alt+Shift+S"></button>'
        + '<button type="button" id="rt-story-options" class="fa-solid fa-caret-down" title="Story Mode streaming options" aria-label="Story Mode streaming options" aria-haspopup="dialog" aria-expanded="false"></button>';
    toolbar.querySelector('#multihog-lore-editor-button')?.parentElement?.after(slot);
    if (!slot.isConnected) toolbar.append(slot);
    const toggle = slot.firstElementChild;
    const streamingMenu = installSmoothStreamingMenu({ anchor: slot.lastElementChild });
    toggle.addEventListener('contextmenu', event => {
        event.preventDefault();
        slot.lastElementChild.click();
    });
    const bar = document.createElement('div');
    bar.id = 'rt-story-bar';
    bar.innerHTML = `
        <nav aria-label="Story turns">
            <button type="button" aria-label="Previous turn"><i class="fa-solid fa-chevron-left"></i></button>
            <span aria-live="polite"></span>
            <button type="button" aria-label="Next turn"><i class="fa-solid fa-chevron-right"></i></button>
            <button type="button">Present</button>
            <button type="button">History</button>
            <button type="button" class="rt-story-undo" hidden>Undo choice</button>
        </nav>
        <button type="button" class="rt-story-action" aria-expanded="false"></button>`;
    const [prev, next, present, history, undo, action] = bar.querySelectorAll('button');
    const label = bar.querySelector('span');
    const hud = document.createElement('div');
    hud.id = 'rt-story-hud';
    hud.className = 'rt-footer-designer';
    const levelUpBadge = document.createElement('div');
    levelUpBadge.className = 'rt-story-levelup-header';
    levelUpBadge.innerHTML = '<span class="rt-story-levelup-badge"><i class="fa-solid fa-angles-up" aria-hidden="true"></i> Level Up</span>';
    const levelUpActions = document.createElement('div');
    levelUpActions.className = 'rt-story-levelup-actions';
    const levelUpOk = document.createElement('button');
    levelUpOk.type = 'button';
    levelUpOk.className = 'rt-story-levelup-ok';
    levelUpOk.textContent = 'OK';
    levelUpOk.setAttribute('aria-label', 'Acknowledge level up and return to turn');
    levelUpActions.append(levelUpOk);
    chat.before(bar);
    chat.after(hud);

    let enabled = false;
    let selected = null;
    let current = null;
    let footer = null;
    let currentLevelUpKey = null;
    const dismissedNotices = new Set();
    let transcriptTop = 0;
    let storyTop = 0;
    let savedPage = null;
    let tail = null;
    let loading = false;
    let deleting = false;
    let locked = false;
    let turnNumber = 0;
    let lastIndex = -1;
    let follow = true;
    let writing = false;
    let scrollFrame = null;
    let lastTop = 0;
    const aside = document.createElement('div');
    aside.className = 'rt-story-thought';
    aside.innerHTML = '<img alt="" hidden><span></span>';
    const portrait = aside.firstElementChild;
    portrait.onerror = () => { portrait.hidden = true; };
    const bubble = aside.lastElementChild;
    const revisit = document.createElement('button');
    revisit.type = 'button';
    revisit.className = 'rt-story-revisit fa-regular fa-comment';
    revisit.title = 'Pilot thought';
    revisit.setAttribute('aria-label', revisit.title);
    let collapsedThought = null;
    let portraitName;
    let pilotStream = { active: false, pending: false, text: '', thinking: false };
    let pilotRevealTarget = '';
    let pilotRevealShown = 0;
    let pilotThoughtBreak = 0;
    let lastLiveThought = '';
    let pilotRevealTimer = null;
    let pilotEndBeatTimer = null;
    let pilotHolding = false;
    const seenPilotKeys = new Set();

    function syncPilotHold(nextHeld) {
        const held = Boolean(nextHeld);
        if (held === pilotHolding) return;
        pilotHolding = held;
        document.documentElement.classList.toggle('rt-pilot-smooth-streaming', held);
        if (!held && typeof CustomEvent === 'function') {
            document.dispatchEvent(new CustomEvent('rt_pilot_smooth_done'));
        }
    }

    function readSmoothSpeed() {
        const input = document.querySelector('#smooth_streaming_speed');
        const raw = Number(input?.value);
        return Number.isFinite(raw) ? raw : 40;
    }

    function stopPilotReveal() {
        if (pilotRevealTimer !== null) {
            cancelAnimationFrame(pilotRevealTimer);
            pilotRevealTimer = null;
        }
        if (pilotEndBeatTimer !== null) {
            clearTimeout(pilotEndBeatTimer);
            pilotEndBeatTimer = null;
        }
    }

    function schedulePilotReveal() {
        if (pilotRevealTimer !== null) return;
        let due = performance.now();
        const reveal = now => {
            pilotRevealTimer = null;
            if (!enabled || selected) return;
            const speed = readSmoothSpeed();
            // Count elapsed time across frames so fast speeds can reveal
            // multiple characters, without skipping ahead on tab resume.
            if (now - due > PILOT_THOUGHT_PAUSE_MS + 1000) due = now - 50;
            while (pilotRevealShown < pilotRevealTarget.length) {
                const char = String.fromCodePoint(pilotRevealTarget.codePointAt(pilotRevealShown));
                const delayMs = pilotThoughtBreak > 0 && pilotRevealShown === pilotThoughtBreak
                    ? PILOT_THOUGHT_PAUSE_MS
                    : getSmoothStreamingDelay(char, speed);
                const next = due + delayMs;
                if (next > now) break;
                due = next;
                pilotRevealShown += char.length;
            }
            if (pilotRevealShown >= pilotRevealTarget.length && !pilotStream.active && !pilotStream.pending && pilotEndBeatTimer === null) {
                pilotEndBeatTimer = setTimeout(() => {
                    pilotEndBeatTimer = null;
                    if (enabled) render();
                }, PILOT_ACTION_END_PAUSE_MS);
            }
            if (pilotRevealShown < pilotRevealTarget.length) pilotRevealTimer = requestAnimationFrame(reveal);
            render();
        };
        pilotRevealTimer = requestAnimationFrame(reveal);
    }

    // The turn itself scrolls in Story Mode. Ignore our own scroll events even
    // when another chunk has already increased the height before delivery.
    chat.addEventListener('scroll', event => {
        if (!enabled || event.target !== current || current.scrollTop === lastTop) return;
        lastTop = current.scrollTop;
        follow = current.scrollHeight - current.clientHeight - lastTop <= 10;
    }, true);
    const streaming = () => document.documentElement.classList.contains('rt-cyoa-streaming');
    const indexOf = node => Number(node.getAttribute('mesid'));
    const allTurnsSelector = ':scope > .mes[is_user="false"]:not([is_system="true"], .multihog-hidden-tool), :scope > .mes[is_user="false"][type="level_up"]:not(.rt-levelup-intermediate, .multihog-hidden-tool)';
    const isResolvedLevelUp = (node, messages) => {
        if (node.getAttribute('type') !== 'level_up') return false;
        const msg = messages[indexOf(node)];
        if (msg?.extra?.levelUpPhase === 'resolved') return true;
        return !msg?.extra?.levelUpPhase
            && !node.querySelector('.rt-levelup-choices button:not(:disabled), button[data-levelup-choice]:not(:disabled)');
    };
    const levelUpKeyOf = (node, messages) => {
        const idx = indexOf(node);
        return messages[idx]?.message_id || String(idx);
    };
    const rows = () => {
        const messages = getChat();
        return Array.from(chat.querySelectorAll(allTurnsSelector))
            .filter(node => !(isResolvedLevelUp(node, messages) && dismissedNotices.has(levelUpKeyOf(node, messages))));
    };
    const choiceSelector = 'button[data-cyoa-bound], .rt-cyoa-choices button, .rt-levelup-choices button, button[data-levelup-choice]';

    function dismissCurrentLevelUp() {
        if (!currentLevelUpKey) return false;
        dismissedNotices.add(currentLevelUpKey);
        currentLevelUpKey = null;
        render();
        return true;
    }
    levelUpOk.addEventListener('click', dismissCurrentLevelUp);

    let pilotReload = null;
    function beginPilotReload(chatId) {
        if (!enabled || !chatId || !current?.classList.contains('rt-story-pilot-pending')) return;
        const reload = { chatId, page: null };
        pilotReload = reload;
        return () => {
            if (pilotReload !== reload) return;
            pilotReload = null;
            reload.page?.remove();
            render();
        };
    }

    function render() {
        const hidden = document.hidden;
        if (hidden) {
            stopPilotReveal();
            pilotRevealShown = pilotRevealTarget.length;
            syncPilotHold(false);
        }
        const turns = enabled ? rows() : [];
        if (pilotReload && (!enabled || !turns.length || !current?.isConnected)) {
            if (enabled && !turns.length && holdPilotPage(pilotReload, getChatIdentity(), chat, aside, action)) return;
            pilotReload.page?.remove();
            pilotReload = null;
        }
        const latest = turns.at(-1);
        const turnInFlight = Boolean(streaming() || isGenerating() || pilotStream.pending || pilotStream.active);
        // Keep the last scene visible until the new draft actually contains prose.
        if (turnInFlight && turns.length > 1 && latest !== current && !latest.querySelector('.mes_text')?.textContent.trim().replace(/^\.{3}$|^…$/, '')) turns.pop();
        if (!turns.includes(selected) || selected === turns.at(-1)) selected = null;
        const page = selected || turns.at(-1);
        const active = Boolean(page);
        chat.classList.toggle('rt-story', active);
        chat.classList.toggle('rt-story-history', active && Boolean(selected));
        bar.hidden = !active;
        hud.hidden = !active;
        if (current !== page) {
            const isInitial = current === null;
            const wasPilotPending = Boolean(current?.classList.contains('rt-story-pilot-pending'));
            const hadVisibleThought = Boolean(!aside.hidden && bubble.textContent);
            cancelAnimationFrame(scrollFrame);
            scrollFrame = null;
            writing = false;
            lastIndex = -1;
            current?.classList.remove('rt-story-page', 'rt-story-page-steady', 'rt-story-locked', 'rt-story-levelup-page', 'rt-story-pilot-pending');
            current?.querySelectorAll('.rt-story-picked').forEach(el => el.classList.remove('rt-story-picked'));
            current = page;
            aside.remove();
            revisit.remove();
            collapsedThought = null;
            action.remove();
            action.setAttribute('aria-expanded', 'false');
            levelUpBadge.remove();
            levelUpActions.remove();
            currentLevelUpKey = null;
            if (page) {
                const steadyHandoff = wasPilotPending && !selected && !isInitial;
                aside.classList.toggle('rt-story-thought-steady', steadyHandoff && hadVisibleThought);
                page.classList.toggle('rt-story-page-steady', steadyHandoff);
                if (!steadyHandoff) portraitName = null;
                page.prepend(aside, revisit, action);
                page.classList.add('rt-story-page');
                page.scrollTop = page === savedPage ? storyTop : (isInitial && !selected && autoScroll() ? page.scrollHeight : 0);
                lastTop = page.scrollTop;
                follow = page !== savedPage || page.scrollHeight - page.clientHeight - lastTop <= 10;
                savedPage = null;
            } else {
                aside.classList.remove('rt-story-thought-steady');
                portraitName = null;
            }
        }
        if (!page) {
            if (!enabled || !pilotStream.pending) {
                stopPilotReveal();
                syncPilotHold(false);
            }
            hud.replaceChildren();
            footer = null;
            return;
        }

        const messages = getChat();
        const isLevelUpSummary = isResolvedLevelUp(page, messages);
        page.classList.toggle('rt-story-levelup-page', isLevelUpSummary);
        if (isLevelUpSummary) {
            currentLevelUpKey = levelUpKeyOf(page, messages);
            if (!levelUpBadge.isConnected || levelUpBadge.parentElement !== page) page.prepend(levelUpBadge);
            if (!levelUpActions.isConnected || levelUpActions.parentElement !== page) page.append(levelUpActions);
        } else {
            currentLevelUpKey = null;
            levelUpBadge.remove();
            levelUpActions.remove();
        }
        const index = indexOf(page);
        const at = turns.indexOf(page);
        const before = messages[index - 1];
        const after = messages[index + 1];
        const pending = !selected && after?.is_user;
        const input = pending ? after : before?.is_user ? before : null;
        const livePilot = !selected && pilotStream.active && (pilotStream.text || pilotStream.thought || pilotStream.thinking);
        const pilotWaiting = !selected && pilotStream.pending && !pending;
        const caption = (livePilot || pilotWaiting) ? '' : (input?.mes?.trim() || '');
        const isPilot = livePilot || pilotWaiting || Boolean(input?.extra?.spectator?.authoredBy === 'spectator');
        if (livePilot && pilotStream.thought) lastLiveThought = pilotStream.thought;
        const thought = isPilot && pilotStream.showThoughts !== false
            ? (livePilot ? pilotStream.thought
                : pilotWaiting ? (pilotStream.thought || lastLiveThought)
                    : input?.extra?.spectator?.thought) || ''
            : '';
        // A single reveal cursor keeps the action behind the entire aside even
        // when the provider completes both lines in one frame.
        const { prefix, target: pilotTarget, initialDisplay } = buildPilotRevealTarget({
            thought,
            caption,
            streamedText: pilotStream.text,
            live: livePilot,
        });
        let pilotDisplayText = initialDisplay;
        let pilotAnimating = false;
        pilotThoughtBreak = thought && prefix.endsWith('\n') ? thought.length : 0;
        if ((livePilot && !pilotStream.text && !thought) || (pilotWaiting && !livePilot)) {
            if (!pilotRevealTarget) {
                stopPilotReveal();
                pilotRevealShown = 0;
            } else {
                // Keep showing the streamed pilot text seamlessly while commit is in flight.
                pilotDisplayText = pilotRevealTarget.slice(0, pilotRevealShown);
                if (pilotRevealShown < pilotRevealTarget.length) {
                    pilotAnimating = true;
                    schedulePilotReveal();
                }
            }
        } else if (isPilot && !selected) {
            const target = pilotTarget;
            const key = livePilot ? '__live__' : (input?.message_id || `idx:${index + (pending ? 1 : -1)}:${caption}`);
            if (target !== pilotRevealTarget) {
                if (pilotEndBeatTimer !== null && pilotRevealShown < target.length) {
                    clearTimeout(pilotEndBeatTimer);
                    pilotEndBeatTimer = null;
                }
                const cursor = advancePilotRevealCursor({
                    target,
                    previousTarget: pilotRevealTarget,
                    shown: pilotRevealShown,
                    live: livePilot,
                    smooth: document.querySelector('#smooth_streaming')?.checked !== false,
                    alreadyCommitted: !livePilot && !pending && !streaming(),
                    seen: seenPilotKeys.has(key),
                });
                pilotRevealTarget = cursor.target;
                pilotRevealShown = hidden ? target.length : cursor.shown;
                if (!livePilot) seenPilotKeys.add(key);
            }
            if (pilotRevealShown < target.length) {
                pilotDisplayText = target.slice(0, pilotRevealShown);
                pilotAnimating = true;
                schedulePilotReveal();
            } else {
                pilotDisplayText = target;
                if (!livePilot && pilotEndBeatTimer === null) stopPilotReveal();
            }
        } else {
            stopPilotReveal();
            pilotRevealTarget = '';
            pilotRevealShown = 0;
            pilotThoughtBreak = 0;
            lastLiveThought = '';
        }
        const shouldHoldNarrator = Boolean(
            enabled
            && !hidden
            && !selected
            && document.querySelector('#smooth_streaming')?.checked !== false
            && (livePilot || pilotWaiting || pilotAnimating || pilotEndBeatTimer !== null),
        );
        syncPilotHold(shouldHoldNarrator);
        const revealThought = Boolean(livePilot || pilotWaiting || (pending && isPilot) || shouldHoldNarrator || pilotAnimating);
        const shownThought = pilotDisplayText.slice(0, thought.length);
        pilotDisplayText = pilotDisplayText.slice(prefix.length);
        revisit.hidden = !thought || revealThought;
        const expanded = Boolean(thought && (revealThought || collapsedThought !== input));
        revisit.setAttribute('aria-expanded', String(expanded));
        revisit.onclick = () => {
            collapsedThought = expanded ? input : null;
            render();
        };
        aside.hidden = !expanded || !shownThought;
        if (bubble.textContent !== shownThought) bubble.textContent = shownThought;
        const name = livePilot || pilotWaiting ? pilotStream.charName : input?.name;
        if (expanded && name && portraitName !== name) {
            portraitName = name;
            const src = getPortrait(name);
            portrait.hidden = !src;
            if (src) {
                if (portrait.getAttribute('src') !== src) portrait.src = src;
            } else portrait.removeAttribute('src');
        }
        const showingThinking = !thought && ((livePilot && !pilotStream.text && !pilotDisplayText) || (pilotWaiting && !pilotDisplayText));
        const labelText = showingThinking
            ? '↳ [Pilot] Thinking…'
            : (pilotDisplayText ? (isPilot ? '↳ [Pilot] ' + pilotDisplayText : '↳ ' + pilotDisplayText) : (isPilot && pilotAnimating && !thought ? '↳ [Pilot] ' : ''));
        action.hidden = !labelText;
        action.classList.toggle('rt-story-action-pilot', isPilot);
        action.classList.toggle('rt-story-action-streaming', Boolean(livePilot || pilotWaiting || pilotAnimating));
        page.classList.toggle('rt-story-pilot-pending', Boolean(livePilot || pilotWaiting || (pending && isPilot)));
        if (action.textContent !== labelText) action.textContent = labelText;
        prev.disabled = loading || (!at && !chat.querySelector('#show_more_messages'));
        next.disabled = !selected;
        present.hidden = !selected;
        undo.hidden = !(undoPending && pending && !streaming() && !isGenerating());
        undo.disabled = deleting;
        if (lastIndex !== index) {
            lastIndex = index;
            turnNumber = messages.slice(0, index + 1).filter(m => !m.is_user && !m.is_system && !m.extra?.tool_invocations?.length).length;
        }
        label.textContent = page.getAttribute('type') === 'level_up'
            ? 'Level Up'
            : 'Turn ' + turnNumber + (!selected && streaming() ? ' · Writing…' : '');
        locked = Boolean(selected || pending || streaming());
        page.classList.toggle('rt-story-locked', locked);
        for (const button of page.querySelectorAll(choiceSelector)) {
            const raw = (button.dataset.cyoaRaw || button.textContent).trim();
            button.classList.toggle('rt-story-picked', Boolean(after?.is_user && raw && raw === after.mes?.trim()));
        }

        const keepLiveHud = !selected && (turnInFlight || pending);
        const strip = page.querySelector('.rt-status-strip')
            || (isLevelUpSummary && turns[at - 1]?.querySelector('.rt-status-strip'))
            || (keepLiveHud && turns.at(-2)?.querySelector('.rt-status-strip'))
            || (keepLiveHud && footer)
            || null;
        if (strip && footer !== strip) {
            const unchanged = Boolean(footer && hud.firstElementChild && footer.isEqualNode(strip));
            footer = strip;
            if (!unchanged) hud.replaceChildren(strip.cloneNode(true));
        } else if (!strip && footer !== null) {
            footer = null;
            hud.replaceChildren();
        }

        // Include the final render, when choices and the HUD can change height.
        const live = !selected && !pending && page === latest && streaming();
        if ((live || writing) && scrollFrame === null) {
            scrollFrame = requestAnimationFrame(() => {
                scrollFrame = null;
                if (!follow || !autoScroll() || page.scrollTop < lastTop) return;
                page.scrollTop = page.scrollHeight;
                lastTop = page.scrollTop;
            });
        }
        writing = live;
    }

    const observer = new MutationObserver(() => {
        if (chat.querySelector('.edit_textarea, .reasoning_edit_textarea')) switchMode(false);
        else render();
    });
    document.addEventListener('visibilitychange', () => {
        if (enabled && document.hidden) render();
    });
    document.addEventListener('rt_spectator_pilot_stream', event => {
        const detail = event?.detail || {};
        const wasPending = pilotStream.pending;
        pilotStream = {
            active: Boolean(detail.active),
            pending: Boolean(detail.pending),
            text: String(detail.text || ''),
            thought: String(detail.thought || ''),
            charName: detail.charName,
            showThoughts: detail.showThoughts,
            thinking: Boolean(detail.thinking),
        };
        if (pilotStream.pending && !wasPending) {
            stopPilotReveal();
            pilotRevealTarget = '';
            pilotRevealShown = 0;
            pilotThoughtBreak = 0;
            lastLiveThought = '';
        }
        if (enabled) render();
    });
    document.addEventListener('rt_pilot_smooth_skip', () => {
        stopPilotReveal();
        pilotRevealShown = pilotRevealTarget.length;
        syncPilotHold(false);
        if (enabled) render();
    });
    function switchMode(remember = true) {
        if (!enabled && chat.querySelector('.edit_textarea, .reasoning_edit_textarea')) {
            toastr.info('Finish editing the message before entering Story Mode.');
            return;
        }
        enabled = !enabled;
        if (remember) {
            try { localStorage.setItem(STORY_MODE_KEY, String(enabled)); } catch { /* Keep switching available without browser storage. */ }
        }
        toggle.title = (enabled ? 'Power User Mode' : 'Story Mode') + ' (Alt+Shift+S)';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.classList.toggle('fa-comments', enabled);
        toggle.classList.toggle('fa-book-reader', !enabled);
        if (enabled) {
            transcriptTop = chat.scrollTop;
            tail = chat.lastElementChild;
            observer.observe(chat, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['mesid'] });
            observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            render();
            if (remember) streamingMenu.hintOnce();
        } else {
            observer.disconnect();
            stopPilotReveal();
            syncPilotHold(false);
            const anchor = selected;
            const old = current;
            const offset = old?.scrollTop || 0;
            render();
            selected = anchor;
            storyTop = offset;
            if (anchor?.isConnected) anchor.scrollIntoView({ block: 'start' });
            else chat.scrollTop = tail === chat.lastElementChild ? transcriptTop : chat.scrollHeight;
            savedPage = old;
        }
    }
    toggle.title = 'Story Mode (Alt+Shift+S)';
    toggle.setAttribute('aria-label', toggle.title);
    bar.hidden = hud.hidden = true;
    toggle.onclick = history.onclick = () => switchMode();
    let restoreStory = true;
    try { restoreStory = localStorage.getItem(STORY_MODE_KEY) !== 'false'; } catch { /* Default to Story Mode. */ }
    if (restoreStory) switchMode(false);
    action.onclick = () => action.setAttribute('aria-expanded', String(action.getAttribute('aria-expanded') !== 'true'));
    function go(page) {
        selected = page;
        storyTop = 0;
        render();
    }
    present.onclick = () => go(null);
    undo.onclick = async () => {
        if (deleting || !undoPending || !current || selected) return;
        const index = indexOf(current);
        const after = getChat()[index + 1];
        if (!after?.is_user || streaming() || isGenerating()) return;
        deleting = true;
        undo.disabled = true;
        try {
            await undoPending(index + 1);
        } finally {
            deleting = false;
            if (enabled) render();
        }
    };
    next.onclick = () => go(rows()[rows().indexOf(current) + 1]);
    prev.onclick = async () => {
        const origin = current;
        loading = true;
        prev.disabled = true;
        try {
            if (rows()[0] === origin) await showMoreMessages();
            if (!enabled || current !== origin) return;
            const turns = rows();
            const previous = turns[turns.indexOf(origin) - 1];
            if (previous) go(previous);
        } finally {
            loading = false;
            if (enabled) render();
        }
    };
    chat.addEventListener('click', event => {
        if (enabled && locked && event.target.closest(choiceSelector)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    document.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
        if (event.altKey && event.shiftKey && event.code === 'KeyS') {
            event.preventDefault();
            switchMode();
        } else if (enabled && current && currentLevelUpKey && !event.altKey && !event.shiftKey
            && (event.code === 'Space' || event.key === ' ' || event.key === 'Enter')
            && !event.target.closest('input, textarea, select, [contenteditable], button, a, .drawer-content, .rpg-tracker-panel')) {
            event.preventDefault();
            dismissCurrentLevelUp();
        } else if (enabled && current && !locked && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)
            && !event.target.closest('input, textarea, select, [contenteditable], .drawer-content, .rpg-tracker-panel')) {
            const button = Array.from(current.querySelectorAll(choiceSelector))
                .filter(b => b instanceof HTMLButtonElement && !b.disabled && b.getClientRects().length)[Number(event.key) - 1];
            if (button) {
                event.preventDefault();
                button.click();
            }
        }
    });
    return { render, beginPilotReload };
}
