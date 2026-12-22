import { compileCustomRng, customGuidance, customQueue, inputType, operations, renderCustomRoll, samples } from './custom-rng.js';
import { newDiceQueue, newDiceTool, percentileExample, skillExample } from './dice-presets.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { runUtilityGeneration } from './utility-generation-client.js';
import { commitCampaignValues, readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { showSettingsConfirmPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import { findActiveUnlockedBaseOverride } from '../extensions/multihog/src/state/section-enabled.js';

export async function diceWarning() {
    const { ToolManager } = await import('../tool-calling.js');
    return (ToolManager.isToolCallingSupported() ? '' : 'The current provider settings report no tool support. ') + diceNotice;
}

const diceNotice = 'Custom rolls run on demand even in combat unless explicitly queued. Tool calls require a compatible provider and can add combat round trips. Check any choice prompts that rely on stock queues.';

async function generate(description, signal) {
    const { resolveNativeUtilityProfile } = await import('../native-generation-profile.js');
    const view = readStateComponent('global-config', { fields: ['connectionSource', 'connectionProfileId', 'completionPresetId', 'maxTokens'] });
    const profile = await resolveNativeUtilityProfile({ settings: view.value, profileKey: 'dice-builder' });
    signal.throwIfAborted();
    const run = await runUtilityGeneration({ callerId: 'dice-builder', purpose: 'Dice Builder', scope: 'global',
        profileId: profile.id, expectedProfileRevision: profile.revision, expectedGlobalRevision: view.revision,
        intent: { kind: 'dice-builder', description }, signal });
    compileCustomRng(run.output?.customRng);
    return run.output.customRng;
}

function element(parent, tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    parent.append(node);
    return node;
}
const row = parent => element(parent, 'div', '', 'mh-dice-row');
function button(parent, text, action) {
    const node = element(parent, 'button', text, 'menu_button interactable');
    node.type = 'button';
    node.onclick = action;
    return node;
}
function field(parent, label, value, change, options) {
    const wrapper = element(parent, 'label', label);
    const input = element(wrapper, options ? 'select' : 'input', '', 'text_pole');
    if (options) for (const option of options) element(input, 'option', option);
    input.value = value ?? '';
    input.oninput = () => change(input.value);
    return input;
}
function toggle(parent, label, checked, change) {
    const wrapper = element(parent, 'label');
    const input = element(wrapper, 'input');
    input.type = 'checkbox';
    input.checked = checked;
    wrapper.append(label);
    input.onchange = () => change(input.checked);
}
function valueField(parent, key, label, value, change) {
    const type = inputType(key);
    if (key === 'compare') {
        field(parent, label + ' (lte ≤, gte ≥)', value, change, ['lte', 'gte']);
        return;
    }
    field(parent, label + (type === 'array' ? ' (comma separated)' : ''), Array.isArray(value) ? value.join(', ') : value, raw => {
        if (!raw.trim()) return change(undefined);
        if (type === 'array') return change(raw.split(',').map(s => key === 'weights' ? Number(s.trim() || NaN) : s.trim()));
        change(type === 'number' ? Number(raw) : raw);
    });
}

function advanced(parent, tool, refresh) {
    const details = element(parent, 'details');
    element(details, 'summary', 'Advanced settings');
    const main = row(details);
    field(main, 'Name', tool.name, value => { tool.name = value; refresh(); });
    field(main, 'Operation', tool.operation, value => {
        const next = newDiceTool(value, tool.name);
        for (const key of ['percentage', 'queue', 'success', 'failure']) delete tool[key];
        Object.assign(tool, next);
        refresh(true);
    }, Object.keys(operations));
    field(row(details), 'Narrator description', tool.description, value => { tool.description = value; refresh(); });
    const { needs, extra = [], fields } = operations[tool.operation];
    for (const key of ['who', 'for', ...needs, ...extra]) {
        const binding = tool.inputs[key] || { mode: 'disabled' };
        const line = row(details);
        field(line, key, binding.mode, mode => {
            tool.inputs[key] = { mode };
            if (mode === 'fixed') tool.inputs[key].value = structuredClone(samples[key]);
            if (mode === 'optional' && needs.includes(key) && key !== 'target') tool.inputs[key].default = structuredClone(samples[key]);
            refresh(true);
        }, [...(needs.includes(key) ? [] : ['disabled']), 'fixed', 'required', 'optional']);
        if (binding.mode === 'disabled') continue;
        if (binding.mode === 'fixed') {
            valueField(line, key, 'Value', binding.value, value => { binding.value = value; refresh(); });
            continue;
        }
        field(line, 'Argument', binding.name ?? key, value => { binding.name = value; refresh(); });
        field(line, 'Description', binding.description, value => { binding.description = value || undefined; refresh(); });
        if (binding.mode === 'optional') valueField(line, key, 'Default', binding.default, value => { binding.default = value; refresh(); });
    }
    const output = row(details);
    element(output, 'strong', 'Return');
    for (const key of fields) toggle(output, key, tool.output.includes(key), on => {
        tool.output = on ? [...tool.output, key] : tool.output.filter(item => item !== key);
        refresh();
    });
    if (tool.operation === 'check') {
        const labels = row(details);
        toggle(labels, 'Percentage', tool.percentage, on => { tool.percentage = on; refresh(); });
        for (const key of ['success', 'failure']) field(labels, key + ' label', tool[key] ?? key.toUpperCase(), value => {
            tool[key] = value || undefined;
            refresh();
        });
    }
    if (tool.operation === 'roll') toggle(row(details), 'Pre-seed 12 results per turn or combat batch (fixed formula, no arguments)', tool.queue, on => {
        tool.queue = on;
        refresh();
    });
}

function testPanel(parent, policy, definition) {
    const { name, inputs } = policy;
    const details = element(parent, 'details');
    element(details, 'summary', name + ' · schema and test roll');
    element(details, 'pre', definition ? JSON.stringify(definition, null, 2) : 'Private queue only');
    const args = {};
    const line = row(details);
    for (const [key, spec] of Object.entries(inputs)) {
        if (!['required', 'optional'].includes(spec.mode)) continue;
        const alias = spec.name ?? key;
        if (spec.mode === 'required') args[alias] = structuredClone(samples[key]);
        valueField(line, key, alias, args[alias], value => {
            if (value === undefined) delete args[alias];
            else args[alias] = value;
            result.textContent = '';
        });
    }
    let dice = '';
    field(line, 'Sample dice (optional)', '', value => { dice = value; result.textContent = ''; });
    const result = element(details, 'pre');
    const test = () => {
        const values = dice.trim() ? dice.trim().split(/[,\s]+/).map(Number) : [];
        try {
            const answer = renderCustomRoll(policy, args, values.length ? () => values.shift() : undefined);
            if (values.length) throw new Error('Too many sample dice.');
            result.textContent = name + '(' + JSON.stringify(args) + ')\n' + answer;
        } catch (error) { result.textContent = error.message; }
    };
    button(line, 'Test roll', test);
    test();
}

function queueEditor(parent, draft, render, preview) {
    const queues = draft.queues ??= [];
    function add(queue) {
        const names = [...draft.tools, ...queues].map(item => item.name.toLowerCase());
        const base = queue.name.slice(0, 45);
        for (let i = 2; names.includes(queue.name.toLowerCase()); i++) queue.name = base + i;
        queues.push(queue);
        render();
    }
    queues.forEach((queue, i) => {
        const card = element(parent, 'section');
        const controls = row(card);
        element(controls, 'strong', 'Queue ' + (i + 1));
        button(controls, 'Duplicate', () => add(structuredClone(queue)));
        button(controls, 'Remove queue', () => { queues.splice(i, 1); render(); });
        const settings = row(card);
        field(settings, 'Queue name', queue.name, value => { queue.name = value; preview(); });
        const count = field(settings, 'Rows (1–32)', queue.rows, value => { queue.rows = Number(value); preview(); });
        Object.assign(count, { type: 'number', min: 1, max: 32 });
        field(settings, 'On exhaustion', queue.exhaustion, value => {
            queue.exhaustion = value;
            delete queue.fallback;
            render();
        }, ['stop', 'wrap', 'tool']);
        if (queue.exhaustion === 'tool') {
            const names = draft.tools.filter(t => t.enabled !== false && !t.queue).map(t => t.name);
            const select = field(settings, 'Fallback tool', queue.fallback, value => { queue.fallback = value; preview(); }, ['', ...names]);
            select.onfocus = () => {
                select.replaceChildren();
                for (const t of draft.tools) if (t.enabled !== false && !t.queue) element(select, 'option', t.name);
                select.prepend(new Option('Choose a tool', ''));
                select.value = queue.fallback ?? '';
            };
        }
        queue.columns.forEach((column, j) => {
            const line = row(card);
            field(line, 'Column', column.name, value => { column.name = value; preview(); });
            field(line, 'Formula', column.formula, value => { column.formula = value; preview(); });
            button(line, 'Remove column', () => { queue.columns.splice(j, 1); render(); });
        });
        if (queue.columns.length < 8) button(row(card), 'Add column', () => {
            queue.columns.push({ name: 'Roll' + (queue.columns.length + 1), formula: '1d6' });
            render();
        });
        field(row(card), 'How should the GM use these rows?', queue.instructions, value => { queue.instructions = value; preview(); });
    });
    const actions = row(parent);
    button(actions, 'Add tool', () => { draft.tools.push(newDiceTool('roll', 'Roll' + (draft.tools.length + 1))); render(); });
    if (queues.length < 4) {
        button(actions, 'Add queue', () => add(newDiceQueue()));
        for (const kind of ['D20', 'D100']) button(actions, 'Add ' + kind + ' queue', () => add(newDiceQueue(kind)));
    }
}

export async function openDiceBuilder() {
    const chat = getChatIdentity();
    const signal = getChatViewSignal();
    const campaign = chat.state === 'loaded' && chat.chatId
        ? readStateComponent('campaign-config', { chatId: chat.chatId, fields: ['customRng', 'rngEnabled', 'syspromptModules', 'cyoaConfig'] })
        : null;
    const payload = { ...campaign?.value, ...readStateComponent('global-config', { fields: ['customSyspromptLibrary'] }).value };
    const controller = new AbortController();
    const root = document.createElement('div');
    root.className = 'mh-dice-builder';
    if (!campaign) element(root, 'p', 'Preview only. Open a chat to change its RNG.');
    element(root, 'p', await diceWarning());
    if (payload.rngEnabled === false) element(root, 'strong', 'RNG is switched off in this chat. Enable it to use these tools.');
    const modes = row(root);
    const wizard = element(root, 'section');
    element(wizard, 'strong', '✨ AI Dice Wizard');
    element(wizard, 'p', 'Describe your rules in plain language. Generating a draft sends your description to your configured AI model.');
    const request = element(wizard, 'textarea', '', 'text_pole');
    request.setAttribute('aria-label', 'Dice rules for the AI wizard');
    request.placeholder = 'Example: Roll 3d6 at or below my skill to succeed. Show how much I passed or failed by and roll damage separately.';
    const generateRow = row(wizard);
    const actions = row(root);
    element(actions, 'strong', 'Without AI');
    const editor = element(root, 'div');
    const preview = element(root, 'div');
    const original = payload.customRng;
    let draft = structuredClone(original ?? skillExample()), custom = !!original, busy = false;
    const override = findActiveUnlockedBaseOverride(payload.customSyspromptLibrary, 'rng_system');
    let before = 'Built-in RNG';
    if (original) {
        try { before = customGuidance(original); } catch (error) {
            before = error.message + ' Export the original before replacing it.';
            draft = skillExample();
            custom = false;
        }
    }
    function renderPreview() {
        preview.replaceChildren();
        element(preview, 'h4', 'Preview');
        try {
            const after = custom ? customGuidance(draft) : 'Built-in RNG';
            element(preview, 'pre', before === after ? after : '− ' + before + '\n+ ' + after);
            if (override || payload.syspromptModules?.rng_system === false) {
                element(preview, 'strong', 'The managed section above is inactive. Your override or disabled section is preserved.');
                if (override) element(preview, 'pre', override.content);
            }
            if (!custom) return true;
            const { policies, definitions, queues } = compileCustomRng(draft);
            const sample = customQueue(draft);
            if (sample) {
                element(preview, 'strong', 'Sample private rolls · fresh rolls are generated in play');
                element(preview, 'pre', sample);
            }
            const authored = [payload.cyoaConfig?.customPromptText, ...((payload.customSyspromptLibrary || []).map(item => item.content))].join('\n');
            const stale = ['RollTheDice', 'RNG_QUEUE', ...(Array.isArray(original?.tools) ? original.tools : []).map(tool => tool?.name).filter(Boolean)]
                .filter(key => ![...policies, ...queues].some(tool => tool.name === key) && authored.includes(key));
            if (draft.tools.some(tool => tool.enabled !== false && tool.inputs.formula?.mode === 'fixed'
                && (tool.description.match(/\b\d*d\d+\b/gi) || []).some(die => !tool.inputs.formula.value.includes(die)))) {
                element(preview, 'strong', 'Check the dice in your descriptions against the configured formulas.');
            }
            if (stale.length) element(preview, 'strong', 'Review old references in your prompts — ' + stale.join(', '));
            for (const policy of policies) testPanel(preview, policy, definitions.find(item => item.function.name === policy.name));
            return true;
        } catch (error) {
            element(preview, 'strong', error.message);
            return false;
        }
    }
    function render() {
        editor.replaceChildren();
        for (const item of modes.children) item.setAttribute('aria-pressed', String((item === modes.lastChild) === custom));
        if (custom) draft.tools.forEach((tool, i) => {
            const card = element(editor, 'section');
            const summary = element(card, 'strong');
            const controls = row(card);
            toggle(controls, 'Enabled', tool.enabled !== false, on => { tool.enabled = on; renderPreview(); });
            const move = offset => { draft.tools.splice(i + offset, 0, ...draft.tools.splice(i, 1)); render(); };
            if (i) button(controls, 'Up', () => move(-1));
            if (i < draft.tools.length - 1) button(controls, 'Down', () => move(1));
            button(controls, 'Duplicate', () => { draft.tools.splice(i + 1, 0, { ...structuredClone(tool), name: tool.name + 'Copy' }); render(); });
            button(controls, 'Remove', () => { draft.tools.splice(i, 1); render(); });
            const update = rebuild => {
                if (rebuild) {
                    render();
                    editor.children[i].querySelector('details').open = true;
                    return;
                }
                const { formula, compare, target } = tool.inputs;
                summary.textContent = tool.name + ' · ' + (formula?.value || tool.operation)
                    + (target ? ' against ' + (target.value ?? target.name ?? 'target') : '')
                    + (compare?.value ? (compare.value === 'lte' ? ', lower wins' : ', higher wins') : '');
            };
            update();
            advanced(card, tool, rebuild => { update(rebuild); if (!rebuild) renderPreview(); });
        });
        if (custom) queueEditor(editor, draft, render, renderPreview);
        renderPreview();
    }
    button(modes, 'Use built-in RNG', () => { custom = false; render(); });
    button(modes, 'Build custom RNG', () => { custom = true; render(); });
    button(generateRow, 'Generate with AI', async () => {
        if (busy) return;
        if (!request.value.trim()) {
            status.textContent = 'Describe the dice rules first.';
            return;
        }
        busy = true;
        root.inert = true;
        status.textContent = 'AI is drafting your dice rules…';
        try {
            draft = await generate(request.value, controller.signal);
            custom = true;
            status.textContent = '';
            render();
        } catch (error) { status.textContent = error.message + ' You can use a raw roll and let the Narrator adjudicate.'; } finally { busy = false; root.inert = false; }
    });
    const status = element(generateRow, 'span');
    status.setAttribute('role', 'status');
    button(actions, '3d6 + damage', () => { custom = true; draft = skillExample(); render(); });
    button(actions, 'd100 percentile', () => { custom = true; draft = percentileExample(); render(); });
    for (const kind of ['D20', 'D100']) button(actions, kind + ' queue', () => {
        custom = true;
        draft = { version: 1, tools: [], queues: [newDiceQueue(kind)] };
        render();
    });
    button(actions, 'Raw roll', () => { custom = true; draft = { version: 1, tools: [newDiceTool('roll')] }; render(); });
    button(actions, 'Start empty', () => { custom = true; draft = { version: 1, tools: [] }; render(); });
    element(root, 'small', 'Generating with AI or choosing a preset replaces the current draft.');
    render();
    await showSettingsConfirmPopup('Custom RNG Builder', root, { wide: true, large: true, allowVerticalScrolling: true,
        okButton: campaign ? 'Apply' : 'Close', cancelButton: campaign ? 'Cancel' : false, onClose: () => controller.abort(),
        async onClosing(popup) {
            if (!campaign || popup.result !== 1) return true;
            if (busy) return false;
            if (!renderPreview()) {
                preview.scrollIntoView();
                return false;
            }
            busy = true;
            root.inert = true;
            try {
                const customRng = custom ? draft : null;
                const current = getChatIdentity();
                if (signal?.aborted || current.state !== 'loaded' || current.chatId !== campaign.scopeId) {
                    throw new Error('The active chat changed. Reopen the builder to edit its RNG.');
                }
                await commitCampaignValues({ customRng }, { chatId: campaign.scopeId, expectedRevision: campaign.revision });
                return true;
            } catch (error) {
                element(preview, 'strong', error.message);
                preview.scrollIntoView();
                return false;
            } finally { busy = false; root.inert = false; }
        },
    });
}
