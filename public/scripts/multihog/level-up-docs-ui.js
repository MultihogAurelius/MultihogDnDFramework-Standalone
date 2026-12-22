import { coreRules, sharedProgressionDocIds } from './progression-guidance.js';
import { generateUuid } from './uuid.js';
import { getChatIdentity } from '../chat-state-client.js';
import {
    readStateComponent,
    commitGlobalValues,
    commitCampaignValues,
} from '../extensions/multihog/src/state/sqlite-state-store.js';
import { invalidLevelUpReferenceDocs } from './level-up-contract.js';
import { isStatFieldLabel } from './memo-actor-identity.js';

export function appendXpControls(document, parent, settings, disabled, save) {
    const group = document.createElement('div');
    const enabled = settings.modules?.xp !== false;
    const stock = settings.progressionSettings?.stockProgression !== false;
    group.className = enabled ? 'rt-xp-controls' : 'rt-xp-controls is-disabled';
    parent.appendChild(group);

    function toggle(label, checked, onChange, nested = false) {
        const row = document.createElement('label');
        row.className = nested ? 'rt-xp-toggle-row rt-xp-toggle-row-nested' : 'rt-xp-toggle-row';
        if (nested) {
            const connector = document.createElement('span');
            connector.className = 'rt-xp-toggle-connector';
            connector.textContent = '\u2514\u2500';
            row.appendChild(connector);
        }
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = nested ? 'rt-stock-progression-toggle' : 'rt-xp-toggle';
        input.checked = checked;
        input.disabled = disabled;
        input.addEventListener('change', () => onChange(input.checked));
        const title = document.createElement('span');
        title.textContent = label;
        row.append(input, title);
        group.appendChild(row);
    }
    toggle('XP', enabled, xp => save({ modules: { ...settings.modules, xp } }));
    if (!enabled) return;
    toggle('Stock Progression (5e)', stock, stockProgression =>
        save({ progressionSettings: { ...settings.progressionSettings, stockProgression } }), true);
    const help = document.createElement('small');
    help.className = 'rt-xp-help';
    if (stock) {
        help.textContent = 'Use built-in XP thresholds. Turn off to follow progression documents and character sheets.';
    } else {
        help.textContent = 'Supply a Progression Document with a table showing every level and its XP threshold. Select it in Progression Settings so the AI can follow your system. Put current XP and the next threshold on one line below each character’s HP. For cumulative XP, add the total at which the level began.';
        const example = document.createElement('code');
        example.className = 'rt-xp-memo-example';
        example.textContent = 'Level: 2 | XP: 300/900 | XP Floor: 300';
        const explanation = document.createElement('span');
        explanation.textContent = 'Here the bar starts empty at 300 XP and fills at 900. If XP resets each level, omit “| XP Floor: 300”. The bar then starts at zero and shows 33% at 300 XP.';
        help.append(example, explanation);
    }
    group.appendChild(help);
}

const bindings = new WeakMap();

function stripExtension(name) {
    return String(name || '').replace(/\.(?:md|txt)$/i, '').trim() || 'Reference Document';
}

/** One library, with independent selections for each chat and actor. */
export function bindLevelUpDocsControls(root = globalThis.document, {
    read = readStateComponent,
    commitGlobal = commitGlobalValues,
    commitCampaign = commitCampaignValues,
    onXpChange = () => {},
    identity = getChatIdentity,
    report = (error) => globalThis.toastr?.error(error.message || 'Could not save Level-Up reference document.', 'Level-Up Agent'),
} = {}) {
    if (!root) return null;
    const previous = bindings.get(root);
    if (previous) {
        previous.refresh();
        return previous;
    }

    const container = root.querySelector('#rpg_level_up_docs_container');
    if (!container) return null;

    const document = root.ownerDocument || root;
    const dialog = root.querySelector('#rt-progression-dialog');
    const drawerContent = container.parentNode;
    const state = { busy: false, editing: null, target: 'shared' };
    let drawerTarget = state.target;

    function readAllDocs() {
        const global = read('global-config', { fields: ['progressionLibrary'] });
        const { state: status, chatId } = identity();
        const loaded = status === 'loaded' && Boolean(chatId);
        const campaign = loaded && read('campaign-config', { chatId, fields: ['progressionSettings', 'modules'] });
        const tracker = loaded && read('tracker', { chatId, fields: ['memoActorBindings', 'progressionQueue'] });
        return { chatId, status, loaded, actors: tracker?.value?.memoActorBindings || {}, head: tracker?.value?.progressionQueue?.[0],
            modules: campaign?.value?.modules, revision: campaign?.revision, config: structuredClone(campaign?.value?.progressionSettings || {}),
            globalRevision: global.revision, docs: global.value.progressionLibrary || [] };
    }

    async function saveLibrary(docs, snapshot) {
        const error = invalidLevelUpReferenceDocs({ progressionLibrary: docs }, ['progressionLibrary']);
        if (error) throw new Error(error);
        await commitGlobal({ progressionLibrary: docs }, { expectedRevision: snapshot.globalRevision, mutationId: generateUuid() });
    }

    function open(target) {
        if (dialog && !dialog.open) {
            if (container.parentNode !== dialog) {
                drawerTarget = state.target;
                document.body.appendChild(dialog);
                dialog.appendChild(container);
            }
            dialog.showModal();
        }
        selectTarget(target);
    }

    function selectTarget(target) {
        const snapshot = readAllDocs();
        state.target = target === 'current' ? (snapshot.head?.player ? 'player' : snapshot.head?.actorId || 'player') : target;
        state.editing = null;
        refresh();
    }

    function restoreDrawer() {
        if (dialog.open) return;
        drawerContent.appendChild(container);
        selectTarget(drawerTarget);
    }
    dialog?.addEventListener('close', restoreDrawer);

    function handleOpen(event) {
        const button = event.target.closest?.('[data-progression]');
        if (button) open(button.dataset.progression);
    }
    root.addEventListener?.('click', handleOpen);

    async function withLock(task) {
        if (state.busy) return;
        state.busy = true;
        refresh();
        try {
            await task();
        } catch (error) {
            report(error);
        } finally {
            state.busy = false;
            refresh();
        }
    }

    function createButton(text, className, onClick, { disabled = false, title = '' } = {}) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `menu_button interactable ${className}`.trim();
        btn.textContent = text;
        btn.disabled = disabled || state.busy;
        if (title) btn.title = title;
        btn.addEventListener('click', onClick);
        return btn;
    }

    function renderEditor(snapshot) {
        const wrap = document.createElement('div');
        wrap.className = 'rt-levelup-docs-editor';

        const row = document.createElement('div');
        row.className = 'rt-levelup-docs-editor-row';

        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.className = 'text_pole rt-levelup-doc-title-input';
        titleInput.placeholder = 'Document title (e.g., Pathfinder Fighter Progression)';
        titleInput.maxLength = 160;
        titleInput.value = state.editing.title;
        titleInput.disabled = state.busy;

        row.append(titleInput);

        const textarea = document.createElement('textarea');
        textarea.className = 'text_pole rt-levelup-doc-content-input';
        textarea.rows = 5;
        textarea.placeholder = 'Paste progression tables, custom class features, feat lists, or build trajectories...';
        textarea.value = state.editing.content;
        textarea.disabled = state.busy;

        const actions = document.createElement('div');
        actions.className = 'rt-levelup-docs-actions';

        const saveBtn = createButton('Save Doc', 'rt-levelup-doc-save', () => {
            void withLock(async () => {
                const docs = [...snapshot.docs];
                const title = titleInput.value.trim();
                const content = textarea.value;
                if (!title) throw new Error('Enter a title for the reference document.');
                const entry = {
                    id: state.editing.id || generateUuid(),
                    title,
                    content,
                    updatedAt: Date.now(),
                };
                const existingIdx = docs.findIndex(item => item.id === entry.id);
                if (existingIdx >= 0) docs[existingIdx] = entry;
                else docs.push(entry);
                await saveLibrary(docs, snapshot);
                state.editing = null;
            });
        });

        const cancelBtn = createButton('Cancel', 'rt-levelup-doc-cancel', () => {
            state.editing = null;
            refresh();
        });

        actions.append(saveBtn, cancelBtn);
        wrap.append(row, textarea, actions);
        return wrap;
    }

    function refresh() {
        const snapshot = readAllDocs();
        container.replaceChildren();

        if (dialog?.open) {
            const heading = document.createElement('h3');
            heading.textContent = 'Progression Manager';
            const introduction = document.createElement('p');
            introduction.textContent = 'Multihog passes selected progression documents to the AI during character creation and level-up. These documents guide decisions about stats, abilities, and other character progression rules. Use Multihog Core, a custom adaptation of D&D, or supply your own documents. You can also leave all documents unselected and let the AI improvise, as in earlier versions of Multihog.';
            container.append(heading, introduction);
        }
        const toolbar = document.createElement('div');
        toolbar.className = 'rt-levelup-docs-toolbar';

        const addBtn = createButton('+ Add Doc', 'rt-levelup-doc-add', () => {
            state.editing = {
                id: null,
                title: '',
                content: '',
            };
            refresh();
        });

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.md,.txt,text/plain,text/markdown';
        fileInput.className = 'rt-levelup-doc-file-input';
        fileInput.style.display = 'none';
        fileInput.addEventListener('change', () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            void withLock(async () => {
                const content = await file.text();
                const docs = [...snapshot.docs];
                docs.push({
                    id: generateUuid(),
                    title: stripExtension(file.name),
                    content,
                    updatedAt: Date.now(),
                });
                await saveLibrary(docs, snapshot);
            });
        });

        const uploadBtn = createButton('Upload .md / .txt', 'rt-levelup-doc-upload', () => {
            fileInput.click();
        }, { title: 'Import a plain text or markdown reference file into SQLite' });

        toolbar.append(addBtn, uploadBtn, fileInput);
        container.appendChild(toolbar);

        if (state.editing) {
            container.appendChild(renderEditor(snapshot));
        }

        const list = document.createElement('div');
        list.className = 'rt-levelup-docs-list';
        const { config, loaded, actors } = snapshot;
        const key = state.target;
        const shared = key === 'shared';
        const preference = config.actors?.[key] || {};
        const selected = shared ? sharedProgressionDocIds(config) : preference.docs || [];
        function save(update) {
            void withLock(async () => {
                if (!loaded || identity().chatId !== snapshot.chatId) throw new Error('Reopen the campaign.');
                update();
                await commitCampaign({ progressionSettings: config }, { chatId: snapshot.chatId, component: 'campaign-config',
                    expectedRevision: snapshot.revision, mutationId: generateUuid() });
            });
        }
        function changeActor(update) {
            config.actors = { ...config.actors, [key]: { ...preference, ...update } };
        }
        function changeOrder(ids) {
            save(() => {
                if (shared) config.shared = ids;
                else changeActor({ docs: ids });
            });
        }
        function sectionHeading(title, subtitle) {
            const heading = document.createElement('div');
            heading.className = 'rt-progression-section-heading';
            const label = document.createElement('strong');
            label.textContent = title;
            heading.appendChild(label);
            if (subtitle) {
                const help = document.createElement('small');
                help.textContent = subtitle;
                heading.appendChild(help);
            }
            list.appendChild(heading);
        }
        let fieldIndex = 0;
        function field(title, value, choices, change, tooltip) {
            const row = document.createElement('div');
            row.className = 'rt-progression-field';
            const id = `rt-progression-field-${dialog?.open ? 'dialog' : 'drawer'}-${fieldIndex++}`;
            const label = document.createElement('label');
            label.htmlFor = id;
            label.textContent = title;
            const select = document.createElement('select');
            select.id = id;
            if (tooltip) select.title = tooltip;
            for (const [choiceId, name] of Object.entries(choices)) {
                const option = document.createElement('option');
                option.value = choiceId;
                option.textContent = name;
                select.appendChild(option);
            }
            select.value = value;
            select.disabled = state.busy || !loaded;
            select.addEventListener('change', () => change(select.value));
            row.append(label, select);
            list.appendChild(row);
        }
        sectionHeading('Campaign rules', 'These settings apply to everyone in this campaign.');
        appendXpControls(document, list, { modules: snapshot.modules, progressionSettings: config }, state.busy || !loaded,
            values => withLock(async () => {
                if (!loaded || identity().chatId !== snapshot.chatId) throw new Error('Reopen the campaign.');
                await commitCampaign(values, { chatId: snapshot.chatId, component: 'campaign-config',
                    expectedRevision: snapshot.revision, mutationId: generateUuid() });
                await onXpChange();
            }));
        field('Party XP', config.distribution || 'shared', { shared: 'Shared', split: 'Split', individual: 'Individual', 'player-only': 'Player-only' },
            mode => save(() => { config.distribution = mode; }), 'Split divides party XP softly by active party size (÷√N, minimum 1 XP).');
        field('HP gains', config.hpMode || 'fixed', { fixed: 'Fixed', roll: 'Roll once', minimum: 'Half minimum', higher: 'Higher of two', maximum: 'Maximum' },
            mode => save(() => { config.hpMode = mode; }));
        sectionHeading('Progression documents & character settings', 'Choose whether you are editing the shared party defaults or one character.');
        const validActors = Object.entries(actors).filter(([, actor]) => !isStatFieldLabel(actor?.label));
        const targetChoices = {
            shared: 'Party (shared default)',
            player: 'Player',
            ...Object.fromEntries(validActors.map(([id, actor]) => [id, actor.label])),
        };
        field('Editing settings for', key, targetChoices, selectTarget);
        if (shared) {
            field('Default level-up', config.defaultMode || 'automatic',
                { automatic: 'Automatic', assisted: 'Assisted', manual: 'Manual' },
                mode => save(() => { config.defaultMode = mode; }));
            field('Default applies to', config.defaultScope || 'companions',
                { companions: 'Companions only', all: 'Player & companions' },
                scope => save(() => { config.defaultScope = scope; }));
        } else {
            const fallbackMode = key === 'player' && config.defaultScope !== 'all'
                ? 'assisted'
                : (config.defaultMode || 'automatic');
            field('Level-up', preference.mode || fallbackMode,
                { assisted: 'Assisted', automatic: 'Automatic', manual: 'Manual' }, mode => save(() => changeActor({ mode })));
            field('Shared guidance', preference.optOut ? 'off' : 'on', { on: 'After personal', off: 'Ignore' },
                value => save(() => changeActor({ optOut: value === 'off' })));
        }
        const note = document.createElement('p');
        const statusNotes = {
            loading: 'Campaign settings will be available after the campaign loads.',
            failed: 'The campaign failed to load. Reopen it before changing progression settings.',
            unloaded: 'Open or start a campaign to configure Party XP, HP gains, and progression documents.',
        };
        const targetName = targetChoices[key] || 'this character';
        note.textContent = loaded
            ? (shared
                ? 'Select shared guidance documents in priority order. Pending level-up choices keep their proposal until regenerated.'
                : `Check a document title for Level Up or select Spell Preparation for ${targetName}. You can enable both. Pending level-up choices keep their proposal until regenerated.`)
            : statusNotes[snapshot.status];
        list.appendChild(note);
        if (!snapshot.chatId && snapshot.status === 'unloaded') {
            list.appendChild(createButton('Start new campaign', '', async () => {
                try {
                    const { ensureCharacterSetupSession } = await import('./character-setup-client.js');
                    await ensureCharacterSetupSession();
                    selectTarget(key);
                } catch (error) {
                    report(error);
                }
            }));
        }
        const docs = [...snapshot.docs, coreRules];
        const order = doc => selected.includes(doc.id) ? selected.indexOf(doc.id) : Infinity;
        for (const doc of docs.sort((a, b) => order(a) - order(b))) {
            const row = document.createElement('section');
            const title = document.createElement('label');
            const toggle = document.createElement('input');
            toggle.className = 'rt-levelup-doc-toggle';
            toggle.type = 'checkbox';
            toggle.checked = selected.includes(doc.id);
            toggle.disabled = state.busy || !loaded;
            toggle.addEventListener('change', () => changeOrder(toggle.checked ? [...selected, doc.id] : selected.filter(id => id !== doc.id)));
            const text = document.createElement('span');
            text.textContent = (toggle.checked ? (order(doc) + 1) + '. ' : '') + doc.title;
            title.append(toggle, text);
            row.appendChild(title);
            if (!shared && doc !== coreRules) {
                const prep = document.createElement('label');
                const box = document.createElement('input');
                const ids = preference.preparationDocs || [];
                box.type = 'checkbox';
                box.checked = ids.includes(doc.id);
                box.disabled = toggle.disabled;
                box.addEventListener('change', () => save(() => changeActor({
                    preparationDocs: box.checked ? [...ids, doc.id] : ids.filter(id => id !== doc.id),
                })));
                prep.append(box, ' Spell Preparation');
                row.appendChild(prep);
            }
            if (toggle.checked && order(doc) > 0) row.appendChild(createButton('Move up', '', () => {
                const ids = [...selected];
                const index = order(doc);
                ids.splice(index - 1, 0, ...ids.splice(index, 1));
                changeOrder(ids);
            }));
            if (doc !== coreRules) {
                row.append(createButton('Edit', 'rt-levelup-doc-edit', () => {
                    state.editing = { ...doc };
                    refresh();
                }), createButton('Delete', 'rt-levelup-doc-delete', () => {
                    void withLock(() => saveLibrary(snapshot.docs.filter(item => item.id !== doc.id), snapshot));
                }));
            } else {
                const content = document.createElement('div');
                content.className = 'rt-progression-rules';
                content.hidden = true;
                const readRules = createButton('Read rules', '', () => {
                    if (content.hidden && !content.hasChildNodes()) {
                        const { showdown, DOMPurify } = globalThis;
                        if (showdown?.Converter && DOMPurify?.sanitize) {
                            const converter = new showdown.Converter({ headerLevelStart: 4, noHeaderId: true, tables: true });
                            const markdown = doc.content.replace(/(\*\*)\r?\n(?=- )/g, '$1\n\n');
                            content.innerHTML = DOMPurify.sanitize(converter.makeHtml(markdown));
                        } else {
                            content.textContent = doc.content;
                            content.style.whiteSpace = 'pre-wrap';
                        }
                    }
                    content.hidden = !content.hidden;
                    readRules.setAttribute('aria-expanded', String(!content.hidden));
                    readRules.textContent = content.hidden ? 'Read rules' : 'Hide rules';
                });
                readRules.setAttribute('aria-expanded', 'false');
                row.append(readRules, content);
            }
            list.appendChild(row);
        }
        container.appendChild(list);
        if (dialog?.open) container.appendChild(createButton('Close', '', () => dialog.close()));
    }

    const binding = {
        refresh,
        open,
        dispose() {
            root.removeEventListener?.('click', handleOpen);
            dialog?.removeEventListener('close', restoreDrawer);
            if (dialog?.open) dialog.close();
            if (dialog && container.parentNode === dialog) drawerContent.appendChild(container);
            container.replaceChildren();
            bindings.delete(root);
        },
    };
    bindings.set(root, binding);
    refresh();
    return binding;
}

export function refreshLevelUpDocsControls(root = globalThis.document) {
    bindings.get(root)?.refresh();
}
