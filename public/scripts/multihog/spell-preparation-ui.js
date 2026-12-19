import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { readStateComponent, commitCampaignValues, flushStateSaves } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { computeDelta } from '../extensions/multihog/memo-processor.js';
import { resolveLevelUpProfile } from './level-up-agent.js';
import { runUtilityGeneration } from './utility-generation-client.js';
import { generateUuid } from './uuid.js';
import { applyDraft, eligibleCasters, preparationRoster, proposal, spellTarget } from './spell-preparation.js';

import { renderSpellGroups } from '../extensions/multihog/renderer.js';

function spellCard(text) {
    const card = node('div', '', 'rt-prep-card');
    const body = text.trim().replace(/^\[SPELLS\]|\[\/SPELLS\]$/gi, '');
    for (const line of body.split(/\r?\n/)) {
        const value = line.trim().replace(/^Spells?:\s*/i, '');
        if (!value) continue;
        const row = node('div');
        // Keep custom lines intact and avoid allocating unbounded model-supplied pip counts.
        if (/^(Cantrips?|Level\s*\d+)\b/i.test(value) && !/\/\d{3,}/.test(value)) {
            row.innerHTML = globalThis.DOMPurify.sanitize(renderSpellGroups(value), { ADD_ATTR: ['target'] });
        } else {
            row.textContent = line;
        }
        card.append(row);
    }
    return card;
}

function message(log, player, text) {
    const bubble = node('article', '', player ? 'rt-prep-user' : 'rt-prep-advisor');
    const body = node('div', text);
    bubble.append(node('strong', player ? 'You' : '✦ Spell advisor'), body);
    log.append(bubble);
    while (log.childElementCount > 40) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
    return body;
}

function renderAdvice(body, markdown, converter) {
    body.innerHTML = globalThis.DOMPurify.sanitize(converter.makeHtml(markdown), {
        ALLOWED_TAGS: ['p', 'br', 'em', 'strong', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'del'],
        ALLOWED_ATTR: [],
    });
}

let active;

function node(tag, text = '', className = '') {
    const item = document.createElement(tag);
    item.textContent = text;
    item.className = className;
    return item;
}

function button(text, action) {
    const item = node('button', text, 'menu_button');
    item.type = 'button';
    item.addEventListener('click', action);
    return item;
}

export function startPreparation({ chatId, restRunId, headers, recent, refresh, updated, resume }) {
    if (getChatIdentity().chatId !== chatId || getChatIdentity().state !== 'loaded') return;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const signal = controller.signal;
    const view = getChatViewSignal();
    const stop = () => controller.abort();
    view.addEventListener('abort', stop, { once: true });
    const banner = node('div', '', 'rt-pending-levelup-banner rt-prep-banner');
    banner.setAttribute('role', 'status');
    const form = document.querySelector('#send_form');
    if (form?.parentElement) form.parentElement.insertBefore(banner, form);
    else document.body.append(banner);
    let dialog;
    let eligible = [];
    signal.addEventListener('abort', () => {
        view.removeEventListener('abort', stop);
        banner.remove();
        dialog?.remove();
        if (active === controller) active = null;
    }, { once: true });

    function inspect() {
        signal.throwIfAborted();
        const identity = getChatIdentity();
        if (identity.chatId !== chatId || identity.state !== 'loaded') throw new Error('Chat changed.');
        return readStateComponent('tracker', { chatId, fields: ['currentMemo', 'memoActorBindings'] });
    }

    async function ask(tracker, intent, requestSignal, onRun) {
        const profile = await resolveLevelUpProfile({ headers });
        requestSignal.throwIfAborted();
        if (inspect().revision !== tracker.revision) throw new Error('Sheet changed. Retry with the latest sheet.');
        const run = await runUtilityGeneration({
            callerId: 'spell-preparation', purpose: 'Spell Preparation', scope: 'campaign', chatId,
            expectedChatRevision: getChatIdentity().revision,
            expectedGlobalRevision: readStateComponent('global-config', { fields: [] }).revision,
            expectedCampaignRevision: readStateComponent('campaign-config', { chatId, fields: [] }).revision,
            expectedTrackerRevision: tracker.revision, profileId: profile.id, expectedProfileRevision: profile.revision,
            intent: { actor: '', history: '', draft: '', request: '', recent: recent(), ...intent },
            headers, signal: requestSignal, onRun,
        });
        requestSignal.throwIfAborted();
        if (inspect().revision !== tracker.revision) throw new Error('Sheet changed. Retry with the latest sheet.');
        if (!run.output?.content?.trim()) throw new Error('Empty response. Please retry.');
        return run.output.content.trim();
    }

    let resuming = false;
    async function finish() {
        if (resuming || signal.aborted) return;
        if (!resume) return stop();
        resuming = true;
        banner.replaceChildren(node('i', '', 'fa-solid fa-spinner fa-spin'), node('span', 'Resuming the adventure…'));
        try {
            await resume(signal);
            stop();
        } catch (error) {
            resuming = false;
            if (!signal.aborted) banner.replaceChildren(node('span', error.message), button('Retry continuation', finish), button('Dismiss', stop));
        }
    }

    async function check() {
        banner.replaceChildren(node('i', '', 'fa-solid fa-spinner fa-spin'),
            node('span', 'Long Rest · Checking who can prepare spells…'));
        try {
            await refresh(chatId);
            const tracker = inspect();
            const roster = preparationRoster(tracker.value);
            eligible = roster.length ? eligibleCasters(await ask(tracker, { kind: 'rest-eligibility' }, signal), roster) : [];
            ready();
        } catch (error) {
            if (!signal.aborted) banner.replaceChildren(node('span', error.message), button('Retry', check), button('Keep current', finish));
        }
    }

    function ready() {
        if (!eligible.length) return finish();
        banner.replaceChildren(node('span', '✦ Spell preparation available · ' + eligible.map(a => a.label).join(', ')),
            button('Prepare spells', open), button('Keep current', finish));
    }

    function open() {
        dialog = node('dialog', '', 'rt-prep-dialog');
        dialog.setAttribute('aria-label', 'Spell preparation');
        document.body.append(dialog);
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            dialog.querySelector('.rt-prep-close')?.click();
        });
        function close() {
            dialog.remove();
            dialog = null;
        }
        function picker() {
            const done = button('Cancel', close);
            done.classList.add('rt-prep-close');
            dialog.replaceChildren(node('h3', 'Who will prepare spells?'),
                ...eligible.map(actor => button(actor.label, () => edit(actor))), done,
                button('Finish', () => { close(); void finish(); }));
        }
        function edit(actor) {
            let tracker, target;
            try {
                tracker = inspect();
                target = spellTarget(tracker.value, actor);
            } catch (error) {
                picker();
                dialog.prepend(node('p', error.message));
                return;
            }
            const session = new AbortController();
            const requestSignal = AbortSignal.any([signal, session.signal]);
            const log = node('div', '', 'rt-prep-log');
            log.setAttribute('role', 'log');
            const converter = new globalThis.showdown.Converter({ headerLevelStart: 4, noHeaderId: true, tables: true, simpleLineBreaks: true });
            message(log, false, 'What are we facing tomorrow? Tell me your plan, ask about a spell, or choose Recommend for a full loadout.');
            const draft = node('textarea', '', 'text_pole');
            draft.value = target.text;
            const initial = draft.value;
            let editVersion = 0;
            draft.addEventListener('input', () => editVersion++);
            const input = node('textarea', '', 'text_pole');
            input.placeholder = 'Ask about spells or describe tomorrow’s adventure…';
            input.setAttribute('aria-label', 'Ask the preparation advisor');
            const status = node('div');
            status.setAttribute('role', 'status');
            let history = '';
            const send = button('Send', () => discuss(input.value.trim()));
            const recommend = button('Recommend', () => discuss('Recommend a loadout. ' + input.value.trim()));
            input.maxLength = 3950;
            input.rows = 2;
            input.autofocus = true;
            input.addEventListener('keydown', event => {
                if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
                event.preventDefault();
                send.click();
            });
            const cancel = button('Cancel', () => {
                if (draft.value !== initial && !globalThis.confirm('Discard this preparation draft?')) return;
                session.abort();
                if (eligible.length > 1) picker();
                else close();
            });
            cancel.classList.add('rt-prep-close');
            const apply = button('Apply preparation', async () => {
                busy(true);
                cancel.disabled = true;
                draft.readOnly = true;
                try {
                    await flushStateSaves();
                    const current = inspect();
                    if (current.revision !== tracker.revision || current.value.currentMemo !== tracker.value.currentMemo) {
                        throw new Error('Sheet changed. Copy any edits and reopen preparation for a fresh review.');
                    }
                    const prior = tracker.value.currentMemo;
                    const currentMemo = applyDraft(prior, target, draft.value, actor.player);
                    await commitCampaignValues({ currentMemo, lastDelta: computeDelta(prior, currentMemo) },
                        { component: 'tracker', chatId, restRunId, expectedRevision: tracker.revision, mutationId: generateUuid() });
                    if (signal.aborted) return;
                    eligible = eligible.filter(a => a !== actor);
                    close();
                    ready();
                    updated();
                } catch (error) {
                    status.textContent = error.message;
                } finally {
                    busy(false);
                    cancel.disabled = false;
                    draft.readOnly = false;
                }
            });
            function busy(value) {
                send.disabled = recommend.disabled = apply.disabled = input.disabled = value;
            }
            async function discuss(request) {
                if (!request || send.disabled) return;
                const original = draft.value;
                const version = editVersion;
                const typed = input.value;
                input.value = '';
                busy(true);
                status.textContent = '';
                message(log, true, request);
                const answer = message(log, false, 'Thinking…');
                let shown = '';
                function display(text) {
                    if (text === shown) return;
                    shown = text;
                    const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 48;
                    renderAdvice(answer, text, converter);
                    if (follow) log.scrollTop = log.scrollHeight;
                }
                try {
                    const reply = await ask(tracker, { kind: 'spell-advice', actor: actor.label, request, history, draft: original }, requestSignal, run => {
                        const text = run.stream?.text;
                        if (text && run.status === 'running') {
                            display(text.split(/\[SPELLS\]/i)[0].replace(/(?:```\w*\s*)?\[[^\]]*$/i, '').trim() || 'Preparing spells…');
                        }
                    });
                    requestSignal.throwIfAborted();
                    const next = proposal(reply, actor.player);
                    const changed = editVersion !== version;
                    if (next && !changed) {
                        draft.value = next;
                        showPreview();
                    }
                    status.textContent = next && changed ? 'Kept your newer edits. The suggestion is in the conversation.'
                        : !next && /\[\/?SPELLS\]/i.test(reply) ? 'Unclear proposal. Kept the draft.' : '';
                    const prose = next ? reply.replace(/(?:```\w*\s*)?\[SPELLS\][\s\S]*?\[\/SPELLS\](?:\s*```)?/i, '').trim() : reply;
                    display(prose || (changed ? 'Suggested spells' : 'I’ve updated the proposal.'));
                    if (next && changed) answer.append(spellCard(next));
                    history = (history + '\nPlayer: ' + request + '\nAdvisor: ' + reply).slice(-16000);
                } catch (error) {
                    answer.textContent = error.message;
                    input.value = typed;
                } finally {
                    busy(false);
                    if (!requestSignal.aborted && draft.hidden) input.focus({ preventScroll: true });
                }
            }
            const conversation = node('section', '', 'rt-prep-chat');
            const composer = node('div', '', 'rt-prep-composer');
            const actions = node('div', '', 'rt-prep-actions');
            actions.append(recommend, send);
            composer.append(input, actions);
            conversation.append(log, composer);
            const preview = node('section', '', 'rt-prep-preview');
            const heading = node('div', '', 'rt-prep-actions');
            const content = node('div', '', 'rt-prep-content');
            const toggle = button('Edit text', () => {
                if (!draft.hidden) return showPreview();
                draft.hidden = false;
                content.hidden = true;
                toggle.textContent = 'Preview';
                draft.focus();
            });
            function showPreview() {
                draft.hidden = true;
                content.hidden = false;
                toggle.textContent = 'Edit text';
                content.replaceChildren(spellCard(draft.value));
            }
            draft.setAttribute('aria-label', 'Edit proposed preparation');
            showPreview();
            heading.append(node('strong', 'Proposed preparation'), toggle);
            preview.append(heading, content, draft, node('small', 'Your sheet changes only when you apply.'));
            const grid = node('div', '', 'rt-prep-grid');
            grid.append(conversation, preview);
            const footer = node('footer', '', 'rt-prep-actions');
            footer.append(status, cancel, apply);
            dialog.replaceChildren(node('h3', 'Spell preparation · ' + actor.label), grid, footer);
        }
        if (eligible.length === 1) edit(eligible[0]);
        else picker();
        dialog.showModal();
    }
    void check();
}
