import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    chatId: 'chat-lvl-1',
    chatState: 'loaded',
    chatRevision: 4,
    globalRevision: 2,
    campaignRevision: 3,
    trackerRevision: 5,
    globalValue: {
        characterCreationConnectionSource: 'default',
        characterCreationConnectionProfileId: '',
        characterCreationCompletionPresetId: '',
        levelUpMaxTokens: 0,
        levelUpReferenceDocs: [],
    },
    campaignValue: {
        campaignLevelUpReferenceDocs: [],
    },
    trackerValue: {
        currentMemo: '[TIME]\nDay 1, 08:00 AM\n[/TIME]\n\n[XP]\nLevel: 2 | XP: 600/900\n[/XP]\n\n[CHARACTER]\nAlden (Fighter): 20/20 HP\n[/CHARACTER]',
        lastProcessedLevel: null,
        pendingLevelUp: null,
    },
    commits: [],
    messages: [],
    resolveProfile: vi.fn(async ({ settings }) => ({ id: `resolved:${settings.connectionSource}:${settings.connectionProfileId || 'default'}`, revision: 1 })),
    runUtility: vi.fn(),
}));

vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => ({ state: mocks.chatState, chatId: mocks.chatId, revision: mocks.chatRevision, loadToken: 'tok-lvl' }),
    getChatViewSignal: () => new AbortController().signal,
    createSqliteChatMessageAppend: ({ message, levelUpUpdate, replaceLevelUp }) => ({
        commit: async () => {
            if (levelUpUpdate) {
                expect(levelUpUpdate.expectedRevision).toBe(mocks.trackerRevision);
                Object.assign(mocks.trackerValue, structuredClone(levelUpUpdate.values));
                mocks.trackerRevision++;
            }
            if (replaceLevelUp) {
                const index = mocks.messages.findIndex(entry => entry.message_id === message.message_id);
                expect(index).toBeGreaterThanOrEqual(0);
                mocks.messages[index] = message;
            } else {
                mocks.messages.push(message);
            }
            mocks.chatRevision += 1;
            return { chatId: mocks.chatId, revision: mocks.chatRevision, detached: false };
        },
    }),
}));

vi.mock('../../../native-generation-profile.js', () => ({
    resolveNativeUtilityProfile: mocks.resolveProfile,
}));

vi.mock('../../../multihog/utility-generation-client.js', () => ({
    runUtilityGeneration: mocks.runUtility,
}));

vi.mock('../src/state/sqlite-state-store.js', () => ({
    getActiveDatabaseCampaignId: () => mocks.chatId,
    readStateComponent: (component) => {
        if (component === 'global-config') return { scopeId: 'current', revision: mocks.globalRevision, value: structuredClone(mocks.globalValue) };
        if (component === 'campaign-config') return { scopeId: mocks.chatId, revision: mocks.campaignRevision, value: structuredClone(mocks.campaignValue) };
        if (component === 'tracker') return { scopeId: mocks.chatId, revision: mocks.trackerRevision, value: structuredClone(mocks.trackerValue) };
        return { scopeId: mocks.chatId, revision: 1, value: {} };
    },
    commitGlobalValues: vi.fn(async (values) => {
        Object.assign(mocks.globalValue, structuredClone(values));
        mocks.globalRevision += 1;
        mocks.commits.push({ scope: 'global', values });
        return { scopeId: 'current', component: 'global-config', revision: mocks.globalRevision, value: structuredClone(mocks.globalValue) };
    }),
    commitCampaignValues: vi.fn(async (values, options) => {
        if (options?.component === 'campaign-config') {
            Object.assign(mocks.campaignValue, structuredClone(values));
            mocks.campaignRevision += 1;
        } else {
            Object.assign(mocks.trackerValue, structuredClone(values));
            mocks.trackerRevision += 1;
        }
        mocks.commits.push({ scope: 'campaign', component: options?.component || 'tracker', values, restRunId: options?.restRunId });
        return { scopeId: mocks.chatId, component: options?.component || 'tracker', revision: mocks.trackerRevision, value: structuredClone(mocks.trackerValue) };
    }),
    refreshDatabaseCampaign: vi.fn(async () => {}),
    flushStateSaves: vi.fn(async () => {}),
    getCommittedPromptValues: () => ({ ...mocks.globalValue, ...mocks.campaignValue }),
}));

vi.mock('../../../chat-submission-service.js', () => ({
    isLorebookTaskRunning: () => false,
    isUpdaterTaskRunning: () => false,
}));

vi.mock('../map-evolution.js', () => ({
    isMapEvolutionRunning: () => false,
}));

import { formatXpTablePromptBlock } from '../../../multihog/xp-progression.js';
import { buildManagedMainPrompt } from '../../../multihog/managed-main.js';
import {
    applyLevelUpMemoSections,
    detectLevelUpTrigger,
    parseXpBlock,
    rolloverXp,
} from '../../../multihog/level-up-contract.js';
import {
    resolveLevelUpProfile,
    registerLevelUpChatBridge,
    runLevelUpAgent,
    resolvePendingLevelUp,
    dismissPendingLevelUp,
    isLevelUpAgentActive,
} from '../../../multihog/level-up-agent.js';
import { bindLevelUpDocsControls } from '../../../multihog/level-up-docs-ui.js';
import {
    syncPendingLevelUpBanner,
    setLevelUpWorkingState,
    clearLevelUpWorkingState,
} from '../../../multihog/level-up-banner.js';
import { readDeferredLevelUps } from '../../../multihog/level-up-deferral.js';
import {
    registerLevelUpDetectedHandler,
    registerLevelUpTriggerHandler,
    syncServerGenerationProgress,
    resetServerGenerationProgress,
} from '../../../multihog/generation-progress-view.js';
import {
    bindLevelUpChoiceButtons,
    syncLevelUpChoiceButtonStates,
} from '../../../multihog/level-up-choices.js';
import { buildLevelUpPayload } from '../../../../../src/multihog/level-up-generation.js';
import { startPreparation } from '../../../multihog/spell-preparation-ui.js';
import { registerLongRestHandler } from '../../../multihog/generation-progress-view.js';

function createDomHarness() {
    let rootRef = null;
    const createNode = (tagName = 'div') => {
        const listeners = new Map();
        const children = [];
        const attributes = new Map();
        const node = {
            nodeType: 1,
            tagName: tagName.toUpperCase(),
            focus() {},
            showModal() { node.open = true; },
            get ownerDocument() { return rootRef; },
            id: '',
            className: '',
            type: '',
            accept: '',
            value: '',
            placeholder: '',
            maxLength: 0,
            rows: 0,
            checked: false,
            disabled: false,
            hidden: false,
            textContent: '',
            style: {},
            dataset: {},
            files: [],
            options: [],
            parentElement: null,
            get parentNode() { return node.parentElement; },
            get childNodes() { return children; },
            get childElementCount() { return children.filter(c => c.nodeType === 1).length; },
            get firstChild() { return children[0] || null; },
            children,
            classList: {
                _list: () => new Set(String(node.className || '').split(/\s+/).filter(Boolean)),
                add(...tokens) {
                    const set = this._list();
                    tokens.forEach(t => set.add(t));
                    node.className = [...set].join(' ');
                },
                remove(...tokens) {
                    const set = this._list();
                    tokens.forEach(t => set.delete(t));
                    node.className = [...set].join(' ');
                },
                toggle(token, force) {
                    const set = this._list();
                    const active = force === undefined ? !set.has(token) : Boolean(force);
                    if (active) set.add(token);
                    else set.delete(token);
                    node.className = [...set].join(' ');
                    return active;
                },
                contains(token) {
                    return this._list().has(token);
                },
            },
            setAttribute(name, value) { attributes.set(name, String(value)); },
            getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
            hasAttribute(name) { return attributes.has(name); },
            removeAttribute(name) { attributes.delete(name); },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
            },
            dispatchEvent(event) {
                for (const fn of listeners.get(event.type) || []) fn(event);
                return true;
            },
            click() {
                this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
            },
            matches(selector) {
                return selector.split(',').map(s => s.trim()).some(part => {
                    if (part.startsWith('#')) return node.id === part.slice(1);
                    if (part.startsWith('.')) return node.classList.contains(part.slice(1));
                    return node.tagName === part.toUpperCase();
                });
            },
            closest(selector) {
                let cur = node;
                while (cur) {
                    if (cur.matches?.(selector)) return cur;
                    cur = cur.parentElement;
                }
                return null;
            },
            before(...items) {
                if (!node.parentElement) return;
                const siblings = node.parentElement.children;
                const idx = siblings.indexOf(node);
                items.forEach((item, offset) => {
                    item.parentElement = node.parentElement;
                    siblings.splice(idx + offset, 0, item);
                });
            },
            append(...items) {
                for (const item of items) {
                    if (item.parentElement) item.remove?.();
                    item.parentElement = node;
                    children.push(item);
                    if (node.tagName === 'SELECT' && item.tagName === 'OPTION') node.options.push(item);
                }
            },
            appendChild(item) {
                node.append(item);
                return item;
            },
            insertBefore(item, ref) {
                const idx = children.indexOf(ref);
                item.parentElement = node;
                if (idx >= 0) children.splice(idx, 0, item);
                else children.push(item);
            },
            replaceChildren(...items) {
                children.length = 0;
                node.options.length = 0;
                node.append(...items);
            },
            remove() {
                if (!node.parentElement) return;
                const siblings = node.parentElement.children;
                const idx = siblings.indexOf(node);
                if (idx >= 0) siblings.splice(idx, 1);
                node.parentElement = null;
            },
            removeChild(item) {
                item.remove?.();
                return item;
            },
            querySelector(selector) {
                return node.querySelectorAll(selector)[0] || null;
            },
            querySelectorAll(selector) {
                const matches = [];
                const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
                const matchesPart = (curr, part, isDirectChild) => {
                    const clean = part.replace(/^:scope\s*>\s*/, '');
                    if (clean.includes('[')) {
                        const [base, attrExpr] = clean.split('[');
                        const [attrKey, attrValRaw] = attrExpr.replace(/\]$/, '').split('=');
                        const expectedVal = attrValRaw?.replace(/^['"]|['"]$/g, '');
                        if (base && !curr.matches(base)) return false;
                        return expectedVal !== undefined ? curr.getAttribute(attrKey) === expectedVal : curr.hasAttribute(attrKey);
                    }
                    if (clean.includes('.')) {
                        const classes = clean.split('.').filter(Boolean);
                        const tagPart = clean.startsWith('.') ? null : classes.shift();
                        if (tagPart && curr.tagName !== tagPart.toUpperCase()) return false;
                        return classes.every(c => curr.classList.contains(c));
                    }
                    if (part.startsWith(':scope >') && !isDirectChild) return false;
                    return curr.matches(clean);
                };
                const walk = (curr, depth = 0) => {
                    for (const child of curr.children || []) {
                        if (child.nodeType === 1 && parts.some(p => matchesPart(child, p, depth === 0))) {
                            matches.push(child);
                        }
                        walk(child, depth + 1);
                    }
                };
                walk(node, 0);
                return matches;
            },
        };
        return node;
    };

    const body = createNode('body');
    const container = createNode('div');
    container.id = 'rpg_level_up_docs_container';
    const sendForm = createNode('form');
    sendForm.id = 'send_form';
    body.append(container, sendForm);

    const root = {
        body,
        ownerDocument: null,
        createElement: (tag) => createNode(tag),
        querySelector: (selector) => body.querySelector(selector),
        querySelectorAll: (selector) => body.querySelectorAll(selector),
    };
    root.ownerDocument = root;
    rootRef = root;
    return { root, body, container, sendForm };
}

beforeEach(() => {
    mocks.chatId = 'chat-lvl-1';
    mocks.chatState = 'loaded';
    mocks.chatRevision = 4;
    mocks.globalRevision = 2;
    mocks.campaignRevision = 3;
    mocks.trackerRevision = 5;
    mocks.globalValue = {
        characterCreationConnectionSource: 'default',
        characterCreationConnectionProfileId: '',
        characterCreationCompletionPresetId: '',
        levelUpMaxTokens: 0,
        levelUpReferenceDocs: [],
    };
    mocks.campaignValue = {
        campaignLevelUpReferenceDocs: [],
    };
    mocks.trackerValue = {
        currentMemo: '[TIME]\nDay 1, 08:00 AM\n[/TIME]\n\n[XP]\nLevel: 2 | XP: 600/900\n[/XP]\n\n[CHARACTER]\nAlden (Fighter): 20/20 HP\n[/CHARACTER]',
        lastProcessedLevel: null,
        pendingLevelUp: null,
    };
    mocks.commits.length = 0;
    mocks.messages.length = 0;
    mocks.resolveProfile.mockClear();
    mocks.runUtility.mockReset();
});

describe('managed main prompt & reference doc isolation', () => {
    it('strips <level_up_protocol> from managed main prompt even if a legacy override exists', () => {
        const raw = `<core_rules>\nStay grounded.\n</core_rules>\n\n<level_up_protocol>\nLegacy rules\n</level_up_protocol>\n\n<xp_system>\nAward XP.\n</xp_system>`;
        const built = buildManagedMainPrompt(raw, {
            customSyspromptLibrary: [{
                id: 'override-lvl',
                origin: 'unlocked_base',
                baseTag: 'level_up_protocol',
                enabled: true,
                content: '<level_up_protocol>Should never inject</level_up_protocol>',
            }],
            levelUpReferenceDocs: [{ id: 'g1', title: 'Secret Doc', content: 'UNIQUE_REF_DOC_SECRET', enabled: true }],
            campaignLevelUpReferenceDocs: [{ id: 'c1', title: 'Campaign Doc', content: 'CAMPAIGN_REF_SECRET', enabled: true }],
        });
        expect(built).toContain('<xp_system>');
        expect(built).not.toContain(formatXpTablePromptBlock());
        expect(built).not.toContain('<level_up_protocol>');
        expect(built).not.toContain('Should never inject');
        expect(built).not.toContain('UNIQUE_REF_DOC_SECRET');
        expect(built).not.toContain('CAMPAIGN_REF_SECRET');
    });

    it('injects enabled reference documents exclusively into the Level-Up Agent payload', () => {
        const fakeDb = {
            prepare: () => ({
                all: () => [
                    { payload_json: JSON.stringify({ is_user: true, mes: 'I cleave the orc with my greatsword.' }) },
                    { payload_json: JSON.stringify({ is_user: false, mes: 'Your heavy blade drops the raider.' }) },
                ],
            }),
        };
        const payload = buildLevelUpPayload({
            kind: 'level-up',
            previousLevel: 2,
            newLevel: 3,
            currentXp: 950,
            xpThreshold: 900,
            rolledXp: 50,
            nextThreshold: 2700,
        }, {}, '', {
            database: fakeDb,
            chatId: 'chat-1',
            inputRevisions: {},
            components: {
                'global-config': {
                    value: {
                        progressionLibrary: [
                            { id: 'c1', title: 'Campaign House Rules', content: 'Use fixed average HP + CON.' },
                            { id: 'd1', title: 'Homebrew Fighter', content: 'Grant Weapon Mastery at Level 3.', enabled: true },
                            { id: 'd2', title: 'Disabled Doc', content: 'DO_NOT_INJECT_DISABLED', enabled: false },
                        ],
                    },
                },
                'campaign-config': {
                    value: {
                        progressionSettings: { shared: ['d1', 'c1'] },
                    },
                },
                tracker: {
                    revision: 2,
                    value: {
                        currentMemo: '[XP]\nLevel: 2 | XP: 950/900\n[/XP]\n\n[CHARACTER]\nAlden (Fighter): 20/20 HP\n[/CHARACTER]\n\n[INVENTORY]\nGear:\n- [E] Greatsword (2d6 Slashing)\nOther Items:\n- Torch\n[/INVENTORY]',
                    },
                },
            },
        });
        expect(payload.messages[0].content).toContain(formatXpTablePromptBlock());
        expect(payload.messages[0].content).toContain('Level: 3 | XP: 950/2,700');
        const resolution = buildLevelUpPayload({ kind: 'level-up-resolve', playerMessage: 'Choose Tough' }, {}, '', {
            database: fakeDb,
            chatId: 'chat-1',
            inputRevisions: {},
            components: { tracker: { value: { pendingLevelUp: {
                previousLevel: 3, targetLevel: 4, currentXp: 2750, rolledXp: 50,
            } } } },
        });
        expect(resolution.messages[0].content).toContain(formatXpTablePromptBlock());
        expect(resolution.messages[0].content).toContain('Level: 4 | XP: 2,750/6,500');
        const system = payload.messages[0].content;
        const user = payload.messages[1].content;
        expect(system).toContain('Optional guidance in priority order');
        expect(system).toContain('Homebrew Fighter');
        expect(system).toContain('Grant Weapon Mastery at Level 3.');
        expect(system).toContain('Use fixed average HP + CON.');
        expect(system).not.toContain('DO_NOT_INJECT_DISABLED');
        expect(user).toContain('Greatsword');
        expect(user).toContain('Torch');
        expect(user).toContain('I cleave the orc');
    });
});

describe('deterministic [XP] trigger & rollover', () => {
    it('parses [XP] formats and handles multi-level XP rollover', () => {
        expect(parseXpBlock('[XP]\nLevel: 3 | XP: 1,200/2,700\n[/XP]')).toMatchObject({ level: 3, currentXp: 1200, xpThreshold: 2700 });
        expect(parseXpBlock('[XP]\nTotal: 950 / 900 XP (Level 2)\n[/XP]')).toMatchObject({ level: 2, currentXp: 950, xpThreshold: 900 });
        expect(rolloverXp(2, 3600)).toEqual({ targetLevel: 4, rolledXp: 3600, nextThreshold: 6500, levelsGained: 2 });
    });

    it('fires on level increase or threshold crossing, ignores onboarding baseline, and prevents duplicate triggers', () => {
        // Initial onboarding creation should not fire when XP < threshold
        expect(detectLevelUpTrigger({
            previousMemo: '',
            nextMemo: '[XP]\nLevel: 3 | XP: 0/2,700\n[/XP]',
        })).toBeNull();

        // Fires on level integer increase even when tracker already reset XP
        const byLevel = detectLevelUpTrigger({
            previousMemo: '[XP]\nLevel: 2 | XP: 850/900\n[/XP]',
            nextMemo: '[XP]\nLevel: 3 | XP: 1,050/2,700\n[/XP]',
        });
        expect(byLevel).toMatchObject({ previousLevel: 2, newLevel: 3, rolledXp: 1050, nextThreshold: 2700, triggerReason: 'level-increased' });

        // Fires when currentXp >= xpThreshold even if tracker forgot to bump level
        const byXp = detectLevelUpTrigger({
            previousMemo: '[XP]\nLevel: 2 | XP: 600/900\n[/XP]',
            nextMemo: '[XP]\nLevel: 2 | XP: 1,050/900\n[/XP]',
        });
        expect(byXp).toMatchObject({ previousLevel: 2, newLevel: 3, rolledXp: 1050, nextThreshold: 2700, triggerReason: 'xp-threshold-crossed' });

        // Duplicate trigger for already processed level is blocked
        expect(detectLevelUpTrigger({
            previousMemo: '[XP]\nLevel: 2 | XP: 600/900\n[/XP]',
            nextMemo: '[XP]\nLevel: 3 | XP: 1,050/2,700\n[/XP]',
            lastProcessedLevel: 3,
        })).toBeNull();

        // Duplicate trigger while pendingLevelUp targets same level is blocked
        expect(detectLevelUpTrigger({
            previousMemo: '[XP]\nLevel: 3 | XP: 2,500/2,700\n[/XP]',
            nextMemo: '[XP]\nLevel: 3 | XP: 2,800/2,700\n[/XP]',
            pendingLevelUp: { previousLevel: 3, targetLevel: 4 },
        })).toBeNull();
    });
});

describe('Level-Up connection profile routing & fallback', () => {
    it('uses dedicated Level-Up profile when configured and falls back cleanly when unset or missing', async () => {
        const defaultResolved = await resolveLevelUpProfile();
        expect(defaultResolved.id).toBe('resolved:default:default');

        mocks.globalValue.characterCreationConnectionSource = 'profile';
        mocks.globalValue.characterCreationConnectionProfileId = 'heavy-reasoning-1';
        const dedicated = await resolveLevelUpProfile();
        expect(dedicated.id).toBe('resolved:profile:heavy-reasoning-1');

        mocks.resolveProfile.mockRejectedValueOnce(new Error('Profile missing'));
        const fallback = await resolveLevelUpProfile();
        expect(fallback.id).toBe('resolved:default:default');
    });
});

describe('two-phase Level-Up Agent resolution', () => {
    it('dismisses the selected actor proposal and can resume it ahead of another actor', async () => {
        const first = { actorId: 'other-actor', player: false, previousLevel: 2, newLevel: 3 };
        const player = { ...first, actorId: 'player-id', player: true, currentXp: 950 };
        mocks.trackerValue.progressionQueue = [first, player];
        const propose = () => mocks.runUtility.mockResolvedValueOnce({ output: { levelUp: {
            requiresChoice: true, summaryMarkdown: 'Choose', choicePrompt: 'Moon or sun?', choiceSteps: ['feature'],
        } } });
        propose();
        await runLevelUpAgent({ chatId: mocks.chatId, trigger: player });
        const { root } = createDomHarness();
        const dismissButton = syncPendingLevelUpBanner(root).querySelector('.rt-pending-levelup-defer');
        expect(dismissButton.hidden).toBe(false);
        dismissButton.click();
        await vi.waitFor(() => expect(mocks.trackerValue.pendingLevelUp).toBeNull());
        expect(mocks.trackerValue.progressionQueue).toEqual([first, player]);
        propose();
        await runLevelUpAgent({ chatId: mocks.chatId, trigger: player });
        expect(mocks.runUtility).toHaveBeenLastCalledWith(expect.objectContaining({
            intent: expect.objectContaining({ actorId: 'player-id' }),
        }));
        expect(mocks.trackerValue.pendingLevelUp.actor).toEqual(player);
    });

    it('keeps the original actor, dice and custom wording through a choice and regeneration', async () => {
        const trigger = { actorId: 'player-id', variantId: 'variant', player: true, previousLevel: 2, newLevel: 3,
            currentXp: 950, rolledXp: 950, xpThreshold: 900, nextThreshold: 2700, advice: { rolls: [3] } };
        mocks.trackerValue.progressionQueue = [trigger, { ...trigger, actorId: 'ally', player: false }];
        mocks.trackerValue.currentMemo += '\n[SONGS]Starlight ◇ — BAB frozen at +2[/SONGS]';
        const propose = choicePrompt => mocks.runUtility.mockResolvedValueOnce({ output: { levelUp: {
            requiresChoice: true, summaryMarkdown: 'Choose', choicePrompt, choiceSteps: ['feature'], precomputedGains: {},
        } } });
        propose('Moon or sun?');
        await runLevelUpAgent({ chatId: mocks.chatId, trigger });
        expect(mocks.trackerValue.pendingLevelUp.actor).toEqual(trigger);
        const [prompt] = mocks.messages;
        mocks.runUtility.mockRejectedValueOnce(new Error('Provider failed'));
        const regenerate = () => runLevelUpAgent({ chatId: mocks.chatId, trigger, regenerate: true, getPrompt: () => prompt });
        await expect(regenerate()).rejects.toThrow('Provider failed');
        expect(mocks.messages).toEqual([prompt]);
        expect(mocks.trackerValue.pendingLevelUp.choicePrompt).toBe('Moon or sun?');
        expect(mocks.trackerValue.progressionQueue[0]).toEqual(trigger);
        propose('Moon or stars?');
        const { root } = createDomHarness();
        const unregister = registerLevelUpChatBridge({ getPendingPrompt: () => prompt });
        try {
            const button = syncPendingLevelUpBanner(root).querySelector('.rt-pending-levelup-dismiss');
            expect(button.textContent).toBe('Regenerate');
            button.click();
            await vi.waitFor(() => expect(mocks.trackerValue.pendingLevelUp.choicePrompt).toBe('Moon or stars?'));
        } finally {
            unregister();
        }
        expect(mocks.messages).toHaveLength(1);
        expect(mocks.messages[0]).toMatchObject({ message_id: prompt.message_id, mes: 'Choose\n\nMoon or stars?' });
        mocks.runUtility.mockResolvedValueOnce({ output: { levelUpResolve: { resolved: true, choiceAccepted: true, replyMarkdown: 'Moon',
            updatedMemoSections: { XP: 'Level: 3 | XP: 950/2700', ABILITIES: 'Moon' } } } });
        await resolvePendingLevelUp({ chatId: mocks.chatId, playerMessage: 'Moon' });
        expect(mocks.trackerValue.currentMemo).toContain('Starlight ◇ — BAB frozen at +2');
        expect(mocks.trackerValue.progressionQueue.map(item => item.actorId)).toEqual(['ally']);
        expect(mocks.trackerValue.pendingLevelUp).toBeNull();
    });

    it('resolves non-choice level-ups in one pass and updates tracker + party sync', async () => {
        mocks.runUtility.mockResolvedValueOnce({
            status: 'succeeded',
            output: {
                levelUp: {
                    targetLevel: 3,
                    requiresChoice: false,
                    requiresChoiceReason: '',
                    precomputedGains: { hpGainSummary: '+7 Max HP', newFeatures: ['Archetype'], babAndAprSummary: 'BAB +3', skillPointsSummary: '+2', partySyncDeltas: ['Lyra: +5 HP'] },
                    choicePrompt: '',
                    summaryMarkdown: '⬆ LEVEL UP — Now Level 3.\n- +7 Max HP\n- Lyra: +5 HP',
                    updatedMemoSections: {
                        XP: 'Level: 3 | XP: 150/2,700',
                        CHARACTER: 'Alden (Fighter): 27/27 HP\nCombat: BAB: +3',
                        PARTY: 'Lyra (Cleric): 21/21 HP',
                        ABILITIES: '',
                        SPELLS: '',
                    },
                },
            },
        });

        const res = await runLevelUpAgent({
            chatId: 'chat-lvl-1',
            trigger: { previousLevel: 2, newLevel: 3, currentXp: 1050, xpThreshold: 900, rolledXp: 150, nextThreshold: 2700 },
        });
        expect(res.status).toBe('resolved');
        expect(mocks.trackerValue.lastProcessedLevel).toBe(3);
        expect(mocks.trackerValue.pendingLevelUp).toBeNull();
        expect(mocks.trackerValue.currentMemo).toContain('Level: 3 | XP: 1,050/2,700');
        expect(mocks.trackerValue.currentMemo).toContain('Alden (Fighter): 27/27 HP');
        expect(mocks.trackerValue.currentMemo).toContain('[TIME]');
        expect(mocks.messages).toHaveLength(1);
        expect(mocks.messages[0].extra.multihogLevelUp).toBe(true);
    });

    it('persists pendingLevelUp on choice levels, keeps pending on clarifying questions, and resolves final choice', async () => {
        mocks.runUtility.mockResolvedValueOnce({
            status: 'succeeded',
            output: {
                levelUp: {
                    targetLevel: 4,
                    requiresChoice: true,
                    choiceSteps: ['attribute', 'feature'],
                    requiresChoiceReason: 'Level 4 ASI/Feat',
                    precomputedGains: { hpGainSummary: '+7 Max HP', newFeatures: [], babAndAprSummary: 'BAB +4', skillPointsSummary: '+2', partySyncDeltas: ['Lyra: +5 HP'] },
                    choicePrompt: 'Option A / B / C',
                    summaryMarkdown: '⬆ LEVEL UP — Now Level 4.\n> Option A: +2 to one ability score\n→ Awaiting your choice before the story continues.',
                    updatedMemoSections: { XP: '', CHARACTER: '', PARTY: '', ABILITIES: '', SPELLS: '' },
                },
            },
        });

        const phase1 = await runLevelUpAgent({
            chatId: 'chat-lvl-1',
            trigger: { previousLevel: 3, newLevel: 4, currentXp: 2750, xpThreshold: 2700, rolledXp: 50, nextThreshold: 6500 },
        });
        expect(phase1.status).toBe('pending');
        expect(mocks.trackerValue.pendingLevelUp).toMatchObject({ previousLevel: 3, targetLevel: 4 });
        expect(mocks.trackerValue.lastProcessedLevel).toBeNull();

        // Clarifying question keeps pendingLevelUp active
        mocks.runUtility.mockResolvedValueOnce({
            status: 'succeeded',
            output: {
                levelUpResolve: {
                    targetLevel: 4,
                    resolved: false,
                    appliedChoiceSummary: '',
                    replyMarkdown: 'Strength will improve your melee attacks. Which attribute do you want to improve?',
                    updatedMemoSections: { XP: '', CHARACTER: '', PARTY: '', ABILITIES: '', SPELLS: '' },
                },
            },
        });

        const clarify = await resolvePendingLevelUp({
            chatId: 'chat-lvl-1',
            playerMessage: 'What does Strength do?',
        });
        expect(clarify).toMatchObject({ intercepted: true, resolved: false });
        expect(mocks.trackerValue.pendingLevelUp.remainingSteps).toEqual(['attribute', 'feature']);

        const originalMemo = mocks.trackerValue.currentMemo;
        mocks.runUtility.mockResolvedValueOnce({ output: { levelUpResolve: {
            resolved: false, choiceAccepted: true, appliedChoiceSummary: '+2 STR', replyMarkdown: 'Which feat?',
        } } });
        await resolvePendingLevelUp({ chatId: mocks.chatId, playerMessage: '+2 STR' });
        expect(mocks.trackerValue.currentMemo).toBe(originalMemo);
        expect(mocks.trackerValue.pendingLevelUp).toMatchObject({
            remainingSteps: ['feature'], acceptedChoices: { attribute: '+2 STR' }, choicePrompt: 'Which feat?',
        });

        // Final choice commits stats, sets lastProcessedLevel, and clears pendingLevelUp
        mocks.runUtility.mockResolvedValueOnce({
            status: 'succeeded',
            output: {
                levelUpResolve: {
                    targetLevel: 4,
                    resolved: true,
                    choiceAccepted: true,
                    appliedChoiceSummary: 'Feat: Great Weapon Master',
                    replyMarkdown: '⬆ LEVEL UP APPLIED — Level 4 (Great Weapon Master)',
                    updatedMemoSections: {
                        XP: 'Level: 4 | XP: 50/6,500',
                        CHARACTER: 'Alden (Fighter): 34/34 HP\nFeats: Great Weapon Master (-5 attack/+10 damage on heavy melee)',
                        PARTY: 'Lyra (Cleric): 26/26 HP',
                        ABILITIES: '',
                        SPELLS: '',
                    },
                },
            },
        });

        const resolved = await resolvePendingLevelUp({
            chatId: 'chat-lvl-1',
            playerMessage: 'Option C: Great Weapon Master',
        });
        expect(resolved).toMatchObject({ intercepted: true, resolved: true, targetLevel: 4 });
        expect(mocks.trackerValue.pendingLevelUp).toBeNull();
        expect(mocks.trackerValue.lastProcessedLevel).toBe(4);
        expect(mocks.trackerValue.currentMemo).toContain('Great Weapon Master');
        expect(mocks.trackerValue.currentMemo).toContain('Level: 4 | XP: 2,750/6,500');
    });

    it('enforces rollover XP line in applyLevelUpMemoSections even if model forgot to roll over', () => {
        const merged = applyLevelUpMemoSections('[XP]\nLevel: 2 | XP: 1,000/900\n[/XP]', {
            XP: 'Level: 2 | XP: 1,000/900',
            CHARACTER: 'Alden (Fighter): 27/27 HP',
        }, { newLevel: 3, rolledXp: 1000 });
        expect(merged).toContain('Level: 3 | XP: 1,000/2,700');
    });
});

describe('Reference Docs UI & Pending Level-Up Banner DOM', () => {
    beforeEach(() => {
        vi.stubGlobal('showdown', { Converter: class { makeHtml(text) { return text; } } });
        vi.stubGlobal('DOMPurify', { sanitize: html => html });
    });
    afterEach(() => vi.unstubAllGlobals());
    it('shows loading before eligibility, retries once and applies only the reviewed draft', async () => {
        const { root, body } = createDomHarness();
        vi.stubGlobal('document', root);
        const click = label => body.querySelectorAll('button').find(b => b.textContent === label).click();
        const updated = vi.fn();
        const rest = { id: 'prep-rest', chatId: mocks.chatId, status: 'finalized',
            jobs: [{ kind: 'narrator', status: 'succeeded', output: { longRest: true } }] };
        mocks.trackerValue.currentMemo += '\n[SPELLS]\nLevel 1 (3/3): Shield\n[/SPELLS]';
        mocks.runUtility.mockRejectedValueOnce(new Error('Unavailable'))
            .mockResolvedValueOnce({ output: { content: 'Alden (Fighter)' } })
            .mockResolvedValueOnce({ output: { content: '[SPELLS]\nLevel 1 (3/3): Sleep\n[/SPELLS]' } });
        const resume = vi.fn(async () => expect(mocks.trackerValue.currentMemo).toContain('Homebrew'));
        registerLongRestHandler((chatId, messageId, mode, restRunId) => startPreparation({ chatId, restRunId, headers: {}, recent: () => '', refresh: vi.fn(), updated, resume }));
        try {
            syncServerGenerationProgress(rest);
            expect(body.querySelector('.rt-prep-banner').querySelector('.fa-spinner')).toBeTruthy();
            syncServerGenerationProgress(rest);
            await vi.waitFor(() => expect(body.querySelector('.rt-prep-banner').firstChild.textContent).toBe('Unavailable'));
            click('Retry');
            await vi.waitFor(() => expect(body.querySelector('.rt-prep-banner').firstChild.textContent).toContain('Alden'));
            click('Prepare spells');
            click('Recommend');
            const draft = body.querySelector('.rt-prep-grid').querySelectorAll('textarea')[1];
            await vi.waitFor(() => expect(draft.value).toContain('Sleep'));
            expect(mocks.commits).toHaveLength(0);
            expect(draft.hidden).toBe(true);
            expect(body.querySelector('.rt-prep-card').firstChild.innerHTML).toContain('rt-slot-available');
            click('Edit text');
            expect(draft.hidden).toBe(false);
            draft.value = draft.value.replace('Sleep', 'Homebrew');
            click('Apply preparation');
            await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
            expect(mocks.trackerValue.currentMemo).toContain('Level 1 (3/3): Homebrew');
            expect(mocks.commits[0].restRunId).toBe(rest.id);
            expect(mocks.runUtility).toHaveBeenCalledTimes(3);
            expect(resume).toHaveBeenCalledOnce();
            expect(body.querySelector('.rt-prep-banner')).toBeNull();
        } finally {
            registerLongRestHandler(null);
            vi.unstubAllGlobals();
        }
    });

    it('keeps a stale preparation from restoring a spent slot and lets the player dismiss', async () => {
        const { root, body } = createDomHarness();
        vi.stubGlobal('document', root);
        const click = label => body.querySelectorAll('button').find(b => b.textContent === label).click();
        mocks.trackerValue.currentMemo += '\n[SPELLS]\nLevel 1 (3/3): Shield\n[/SPELLS]';
        mocks.runUtility.mockResolvedValueOnce({ output: { content: 'Alden (Fighter)' } });
        try {
            startPreparation({ chatId: mocks.chatId, headers: {}, recent: () => '', refresh: vi.fn(), updated: vi.fn() });
            await vi.waitFor(() => expect(body.querySelector('.rt-prep-banner').firstChild.textContent).toContain('Alden'));
            click('Prepare spells');
            mocks.trackerRevision++;
            mocks.trackerValue.currentMemo = mocks.trackerValue.currentMemo.replace('3/3', '2/3');
            click('Apply preparation');
            await vi.waitFor(() => expect(body.querySelector('dialog').querySelector('[role=status]').textContent).toContain('Sheet changed'));
            click('Cancel');
            click('Keep current');
            expect(mocks.commits).toHaveLength(0);
            expect(mocks.runUtility).toHaveBeenCalledOnce();
            expect(body.querySelector('.rt-prep-banner')).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('resumes automatically when nobody prepares and retries only narration on failure', async () => {
        const { root, body } = createDomHarness();
        vi.stubGlobal('document', root);
        const resume = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({});
        mocks.runUtility.mockResolvedValueOnce({ output: { content: 'NONE' } });
        try {
            startPreparation({ chatId: mocks.chatId, headers: {}, recent: () => '', refresh: vi.fn(), updated: vi.fn(), resume });
            await vi.waitFor(() => expect(body.querySelector('.rt-prep-banner').firstChild.textContent).toBe('Offline'));
            body.querySelectorAll('button').find(b => b.textContent === 'Retry continuation').click();
            await vi.waitFor(() => expect(body.querySelector('.rt-prep-banner')).toBeNull());
            expect(resume).toHaveBeenCalledTimes(2);
            expect(mocks.runUtility).toHaveBeenCalledOnce();
            expect(mocks.commits).toHaveLength(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the stock choice when XP is disabled and preserves other campaign settings', async () => {
        const { root, container } = createDomHarness();
        mocks.campaignValue.modules = { party: true };
        mocks.campaignValue.progressionSettings = { distribution: 'split' };
        bindLevelUpDocsControls(root);
        const change = (selector, checked) => {
            const input = container.querySelector(selector);
            input.checked = checked;
            input.dispatchEvent({ type: 'change' });
        };
        expect(container.querySelector('.rt-stock-progression-toggle').checked).toBe(true);
        expect(container.querySelector('.rt-xp-memo-example')).toBeNull();
        change('.rt-stock-progression-toggle', false);
        await vi.waitFor(() => expect(mocks.campaignValue.progressionSettings).toEqual({ stockProgression: false, distribution: 'split' }));
        await vi.waitFor(() => expect(container.querySelector('.rt-xp-toggle').disabled).toBe(false));
        expect(container.querySelector('.rt-xp-memo-example').textContent).toBe('Level: 2 | XP: 300/900 | XP Floor: 300');
        change('.rt-xp-toggle', false);
        await vi.waitFor(() => expect(container.querySelector('.rt-stock-progression-toggle')).toBeNull());
        expect(container.querySelector('.rt-xp-memo-example')).toBeNull();
        expect(mocks.campaignValue.modules).toEqual({ party: true, xp: false });
        change('.rt-xp-toggle', true);
        await vi.waitFor(() => expect(container.querySelector('.rt-stock-progression-toggle').checked).toBe(false));
    });

    it('adds, edits, toggles, uploads, and deletes reference docs in SQLite', async () => {
        const { root, container } = createDomHarness();
        bindLevelUpDocsControls(root);

        const coreToggle = container.querySelector('.rt-levelup-doc-toggle');
        expect(coreToggle.checked).toBe(true);
        coreToggle.checked = false;
        coreToggle.dispatchEvent({ type: 'change' });
        await vi.waitFor(() => expect(mocks.campaignValue.progressionSettings.shared).toEqual([]));
        await vi.waitFor(() => expect(container.querySelector('.rt-levelup-doc-toggle').checked).toBe(false));

        container.querySelector('.rt-levelup-doc-add').click();
        container.querySelector('.rt-levelup-doc-title-input').value = 'My Homebrew Table';
        container.querySelector('.rt-levelup-doc-content-input').value = 'Level 3: +1d10 HP';
        container.querySelector('.rt-levelup-doc-save').click();

        await vi.waitFor(() => expect(mocks.globalValue.progressionLibrary).toHaveLength(1));
        await vi.waitFor(() => expect(container.querySelectorAll('.rt-levelup-doc-toggle')).toHaveLength(2));
        expect(mocks.globalValue.progressionLibrary[0]).toMatchObject({
            title: 'My Homebrew Table',
            content: 'Level 3: +1d10 HP',
        });

        // Library entries are inactive until selected in the current chat.
        const toggle = container.querySelector('.rt-levelup-doc-toggle');
        toggle.checked = true;
        toggle.dispatchEvent({ type: 'change' });
        await vi.waitFor(() => expect(mocks.campaignValue.progressionSettings.shared).toEqual([mocks.globalValue.progressionLibrary[0].id]));
        await vi.waitFor(() => expect(container.querySelector('.rt-levelup-doc-toggle').disabled).toBe(false));

        // Upload .md file
        const fileInput = container.querySelector('.rt-levelup-doc-file-input');
        fileInput.files = [{ name: 'feat-list.md', text: async () => '- Cleave\n- Toughness' }];
        fileInput.dispatchEvent({ type: 'change' });
        await vi.waitFor(() => expect(mocks.globalValue.progressionLibrary).toHaveLength(2));
        await vi.waitFor(() => expect(container.querySelectorAll('.rt-levelup-doc-delete')).toHaveLength(2));
        expect(mocks.globalValue.progressionLibrary[1].title).toBe('feat-list');

        // Delete first doc
        container.querySelectorAll('.rt-levelup-doc-delete')[0].click();
        await vi.waitFor(() => expect(mocks.globalValue.progressionLibrary).toHaveLength(1));
    });

    it('renders pending banner when pendingLevelUp is active and dismisses cleanly', async () => {
        const { root } = createDomHarness();
        expect(syncPendingLevelUpBanner(root)).toBeNull();

        mocks.trackerValue.pendingLevelUp = { previousLevel: 3, targetLevel: 4 };
        const banner = syncPendingLevelUpBanner(root);
        expect(banner).not.toBeNull();
        expect(banner.querySelector('.rt-pending-levelup-text').textContent).toContain('Level 3 → Level 4');

        banner.querySelector('.rt-pending-levelup-dismiss').click();
        await vi.waitFor(() => expect(root.querySelector('#rt-pending-levelup-banner')).toBeNull());
        expect(mocks.trackerValue.pendingLevelUp).toBeNull();
        expect(mocks.trackerValue.lastProcessedLevel).toBe(4);
        expect(await dismissPendingLevelUp({ chatId: 'chat-lvl-1' })).toBe(false);
    });

    it('shows Dismiss for a queued party member level-up and defers it to the Tracker', async () => {
        const queuedParty = { actorId: 'ilthara-id', label: 'Ilthara Sunquill (Wizard)', player: false, previousLevel: 2, newLevel: 3 };
        mocks.trackerValue.progressionQueue = [queuedParty];
        const onTrackerUpdated = vi.fn();
        const unregister = registerLevelUpChatBridge({ onTrackerUpdated });
        const { root } = createDomHarness();
        try {
            const banner = syncPendingLevelUpBanner(root);
            expect(banner).not.toBeNull();
            expect(banner.querySelector('.rt-pending-levelup-text').textContent).toBe('Ilthara Sunquill (Wizard) · Level 3');
            const dismissButton = banner.querySelector('.rt-pending-levelup-defer');
            expect(dismissButton.hidden).toBe(false);
            expect(dismissButton.textContent).toBe('Dismiss');

            dismissButton.click();
            await vi.waitFor(() => expect(root.querySelector('#rt-pending-levelup-banner')).toBeNull());
            expect(mocks.trackerValue.progressionQueue).toEqual([queuedParty]);
            expect(readDeferredLevelUps(mocks.chatId)).toEqual([queuedParty]);
            expect(onTrackerUpdated).toHaveBeenCalledTimes(1);
        } finally {
            unregister();
        }
    });

    it('shows working banner immediately when State Tracker detects level-up before finalization, and tracks isLevelUpAgentActive', () => {
        clearLevelUpWorkingState();
        resetServerGenerationProgress();
        const { root } = createDomHarness();
        const detectedEvents = [];
        const triggerEvents = [];
        const offDetected = registerLevelUpDetectedHandler((payload) => {
            detectedEvents.push(payload);
            setLevelUpWorkingState({
                chatId: payload.chatId,
                previousLevel: payload.trigger.previousLevel,
                targetLevel: payload.trigger.newLevel,
                phase: 'working',
            });
            syncPendingLevelUpBanner(root);
        });
        const offTrigger = registerLevelUpTriggerHandler((payload) => {
            triggerEvents.push(payload);
        });

        try {
            const trigger = { previousLevel: 3, newLevel: 4, currentXp: 2800, xpThreshold: 2700, rolledXp: 100, nextThreshold: 6500 };
            // Streaming run (map-updater still running, not finalized yet) triggers working banner immediately.
            syncServerGenerationProgress({
                id: 'run-immediate-1',
                chatId: 'chat-lvl-1',
                status: 'streaming',
                jobs: [
                    { kind: 'state-tracker', status: 'succeeded', output: { levelUpTrigger: trigger } },
                    { kind: 'map-updater', status: 'running' },
                ],
            });

            expect(detectedEvents).toHaveLength(1);
            expect(triggerEvents).toHaveLength(0);
            expect(isLevelUpAgentActive('chat-lvl-1')).toBe(true);
            const workingBanner = root.querySelector('#rt-pending-levelup-banner');
            expect(workingBanner).not.toBeNull();
            expect(workingBanner.classList.contains('is-working')).toBe(true);
            expect(workingBanner.querySelector('.rt-pending-levelup-text').textContent).toContain('Level-Up Agent is working');
            expect(workingBanner.querySelector('.rt-pending-levelup-dismiss').hidden).toBe(true);
            expect(workingBanner.querySelector('.rt-pending-levelup-stop').hidden).toBe(true);

            // Finalization fires trigger handler without re-firing detected handler.
            syncServerGenerationProgress({
                id: 'run-immediate-1',
                chatId: 'chat-lvl-1',
                status: 'finalized',
                jobs: [
                    { kind: 'state-tracker', status: 'succeeded', output: { levelUpTrigger: trigger } },
                    { kind: 'map-updater', status: 'succeeded' },
                ],
            });
            expect(detectedEvents).toHaveLength(1);
            expect(triggerEvents).toHaveLength(1);

            // Phase 2 resolving banner state
            setLevelUpWorkingState({ chatId: 'chat-lvl-1', previousLevel: 3, targetLevel: 4, phase: 'resolving' });
            syncPendingLevelUpBanner(root);
            expect(root.querySelector('#rt-pending-levelup-banner').querySelector('.rt-pending-levelup-text').textContent).toContain('Applying your choice');

            clearLevelUpWorkingState('chat-lvl-1');
            expect(isLevelUpAgentActive('chat-lvl-1')).toBe(false);
            expect(syncPendingLevelUpBanner(root)).toBeNull();
        } finally {
            offDetected();
            offTrigger();
            clearLevelUpWorkingState();
            resetServerGenerationProgress();
        }
    });

    it('renders CYOA-styled clickable Level-Up choice buttons with emojis independently of CYOA mode and submits selections', async () => {
        const { root } = createDomHarness();
        const chatEl = root.createElement('div');
        chatEl.id = 'chat';
        root.body.append(chatEl);

        const mesEl = root.createElement('div');
        mesEl.className = 'mes';
        mesEl.setAttribute('type', 'level_up');
        const mesText = root.createElement('div');
        mesText.className = 'mes_text';
        const choicesTag = root.createElement('choices');
        const btn1 = root.createElement('button');
        btn1.textContent = '🎯 Option A: +2 DEX (17 -> 19) — [+1 Ranged]';
        const btn2 = root.createElement('button');
        btn2.textContent = '🏹 Option C — Feat: Rapid Shot — extra attack at [-2]';
        choicesTag.append(btn1, btn2);
        mesText.append(choicesTag);
        mesEl.append(mesText);

        let pending = true;
        const submitted = [];
        const inactiveClicks = [];
        const decorate = vi.fn();

        const bound = bindLevelUpChoiceButtons({
            root: mesEl,
            message: { extra: { multihogLevelUp: true } },
            isPending: element => pending && element === chatEl.children.at(-1),
            decorate,
            submit: async (choice) => { submitted.push(choice); },
            onInactive: () => { inactiveClicks.push(true); },
        });

        expect(bound).toHaveLength(2);
        expect(decorate).toHaveBeenCalledTimes(2);
        const wrap = mesText.querySelector('.rt-cyoa-choices');
        expect(wrap).not.toBeNull();
        expect(wrap.classList.contains('rt-levelup-choices')).toBe(true);
        expect(btn1.getAttribute('data-cyoa-bound')).toBe('true');
        expect(btn1.getAttribute('data-levelup-choice')).toBe('true');
        expect(btn1.disabled).toBe(true);

        chatEl.append(mesEl);
        await Promise.resolve();
        expect(wrap.classList.contains('is-resolved')).toBe(false);
        expect(btn1.disabled).toBe(false);

        btn2.click();
        await vi.waitFor(() => expect(submitted).toEqual(['🏹 Option C — Feat: Rapid Shot — extra attack at [-2]']));
        expect(btn1.disabled).toBe(true);
        expect(btn2.disabled).toBe(true);

        pending = false;
        syncLevelUpChoiceButtonStates(root, false);
        expect(wrap.classList.contains('is-resolved')).toBe(true);
        btn1.click();
        expect(submitted).toHaveLength(1);
        expect(inactiveClicks).toHaveLength(1);
    });

    it('lets the player stop an active Level-Up agent mid-output and feeds its token stream to State Tracker Terminal', async () => {
        clearLevelUpWorkingState();
        const { root } = createDomHarness();
        const dispatched = [];
        const previousDocument = globalThis.document;
        globalThis.document = Object.assign(root, {
            dispatchEvent: (event) => {
                dispatched.push({ type: event.type, detail: event.detail });
                return true;
            },
        });
        const unregister = registerLevelUpChatBridge({
            onBannerStateChanged: () => syncPendingLevelUpBanner(root),
        });

        let observedSignal = null;
        let resolveRun = null;
        mocks.runUtility.mockImplementationOnce(async ({ signal, onRun }) => {
            observedSignal = signal;
            onRun?.({
                id: 'util-lvl-stream-1',
                attempts: 1,
                status: 'running',
                stream: {
                    source: 'state_tracker',
                    attemptId: 'util-lvl-stream-1:1',
                    end: 18,
                    text: '\n[Response]\n{"a":1}',
                },
            });
            return new Promise((resolve, reject) => {
                resolveRun = resolve;
                signal.addEventListener('abort', () => reject(new DOMException('Utility generation was aborted.', 'AbortError')), { once: true });
            });
        });

        try {
            const trigger = { previousLevel: 2, newLevel: 3, currentXp: 950, xpThreshold: 900, rolledXp: 50, nextThreshold: 2700 };
            const promise = runLevelUpAgent({ chatId: 'chat-lvl-1', trigger });
            await vi.waitFor(() => expect(observedSignal).not.toBeNull());

            const banner = root.querySelector('#rt-pending-levelup-banner');
            expect(banner).not.toBeNull();
            const stopBtn = banner.querySelector('.rt-pending-levelup-stop');
            expect(stopBtn.hidden).toBe(false);
            expect(stopBtn.disabled).toBe(false);

            const streamEvents = dispatched.filter(event => event.type === 'rt_agent_terminal_stream');
            expect(streamEvents).toHaveLength(1);
            expect(streamEvents[0].detail).toEqual({
                source: 'state_tracker',
                attemptId: 'util-lvl-stream-1:1',
                end: 18,
                text: '\n[Response]\n{"a":1}',
            });

            stopBtn.click();
            const result = await promise;
            expect(observedSignal.aborted).toBe(true);
            expect(result).toEqual({ skipped: 'aborted' });
            expect(isLevelUpAgentActive('chat-lvl-1')).toBe(false);
            expect(root.querySelector('#rt-pending-levelup-banner')).toBeNull();
            expect(dispatched.some(event => event.type === 'rt_lore_agent_step' && event.detail.content === 'Level-Up Agent was stopped.')).toBe(true);
            resolveRun?.(null);
        } finally {
            unregister();
            clearLevelUpWorkingState();
            globalThis.document = previousDocument;
        }
    });
});
