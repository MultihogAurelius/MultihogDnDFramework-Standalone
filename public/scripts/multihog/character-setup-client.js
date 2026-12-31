import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { runManualTracker } from './tracker-actions.js';
import { flushStateSaves } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { readCharacterCreationMemo } from './character-creator-state.js';
import { extractCharNameFromMemo } from '../extensions/multihog/src/state/player-identity.js';
import { getSelectedSavedWorld } from './selected-world-state.js';

export const CHARACTER_CREATION_GENRES = Object.freeze({ fantasy: 'Fantasy', realistic: 'Modern', scifi: 'Sci-Fi', horror: 'Horror' });
let openingCampaign = false;
let campaignAwaitingName;

const detached = () => Object.assign(new Error('The chat changed during character setup.'), { code: 'CHARACTER_SETUP_DETACHED' });

/** Do not continue character onboarding after a failed, cancelled or detached committed task. */
export function captureCharacterSetupSession(expectedChatId = null) {
    const identity = getChatIdentity();
    const signal = getChatViewSignal();
    if (identity.state !== 'loaded' || !identity.chatId) throw new Error('Load a campaign before creating a character.');
    if (expectedChatId && identity.chatId !== expectedChatId) throw detached();
    const assertCurrent = () => {
        const current = getChatIdentity();
        if (signal.aborted || current.state !== 'loaded' || current.chatId !== identity.chatId
            || (expectedChatId && current.chatId !== expectedChatId)) throw detached();
    };
    return { chatId: identity.chatId, assertCurrent };
}

/** Only an explicitly empty chat view can open a fresh campaign. */
export async function ensureCharacterSetupSession({ genre, prepare, expectedChatId = null } = {}) {
    if (openingCampaign) throw new Error('A campaign is already opening for character setup.');
    const target = getChatIdentity(), signal = getChatViewSignal();
    if (expectedChatId && (target.state !== 'loaded' || target.chatId !== expectedChatId)) throw detached();
    const savedWorld = !expectedChatId ? getSelectedSavedWorld() : null;
    const hasSelectedWorld = Boolean(savedWorld?.worldId && Number.isInteger(savedWorld.revision) && savedWorld.revision >= 1);
    if ((target.state !== 'unloaded' || target.chatId) && !hasSelectedWorld) {
        const session = captureCharacterSetupSession(expectedChatId);
        if (prepare) {
            await flushStateSaves();
            session.assertCurrent();
            await prepare();
        }
        session.assertCurrent();
        return session;
    }

    const assertAvailable = () => {
        const current = getChatIdentity();
        if (signal.aborted || current.state !== target.state || current.chatId !== target.chatId) throw detached();
    };
    openingCampaign = true;
    try {
        await flushStateSaves();
        assertAvailable();
        if (prepare) await prepare();
        assertAvailable();
        if (hasSelectedWorld) {
            const { characters, this_chid } = await import('../../script.js');
            let avatar = characters[this_chid]?.avatar || '';
            if (!avatar) {
                const { ensureDefaultNarratorCard } = await import('../extensions/multihog/src/ui/game-master-card.js');
                avatar = await ensureDefaultNarratorCard(signal);
            }
            if (!avatar) throw new Error('Choose a Narrator before launching this world.');
            assertAvailable();
            const { createAdventureWorldLauncher } = await import('./adventure-world-launch.js');
            // Do not pass the outgoing chat view signal into launch(): openCharacterChat() clears
            // and aborts the previous view while switching to the newly installed world chat.
            const created = await createAdventureWorldLauncher().launch({
                characterSetup: true,
                worldId: savedWorld.worldId,
                revision: savedWorld.revision,
                name: `${savedWorld.title || 'Saved World'} Adventure`,
                ownerKey: avatar.replace(/\.png$/i, ''),
                avatar,
            });
            const current = getChatIdentity();
            if (current.state !== 'loaded' || current.chatId !== created.chatId) throw detached();
            campaignAwaitingName = undefined;
            return captureCharacterSetupSession();
        }
        const { openGameMasterCampaign } = await import('../extensions/multihog/src/ui/game-master-card.js');
        assertAvailable();
        const label = Object.hasOwn(CHARACTER_CREATION_GENRES, genre) ? CHARACTER_CREATION_GENRES[genre] : '';
        const created = await openGameMasterCampaign(signal, label ? `${label} Campaign` : 'New Campaign');
        const current = getChatIdentity();
        if (current.state !== 'loaded' || current.chatId !== created.chatId) throw detached();
        campaignAwaitingName = created;
        return captureCharacterSetupSession();
    } finally { openingCampaign = false; }
}

export async function runCharacterSetupInstruction(instruction, { connectionSettings, systemPromptMode = 'modules_only', session, genre, characterName } = {}) {
    session ??= await ensureCharacterSetupSession({ genre });
    const { assertCurrent } = session;
    assertCurrent();
    const result = await runManualTracker({ mode: 'character-setup', instruction: String(instruction || ''), systemPromptMode }, connectionSettings);
    assertCurrent();
    if (!result.success) throw Object.assign(new Error(result.message || 'Character setup was not committed.'), { code: result.code || 'CHARACTER_SETUP_FAILED' });
    const original = campaignAwaitingName;
    if (original?.chatId === session.chatId) {
        try {
            const memo = readCharacterCreationMemo(session.chatId);
            const name = extractCharNameFromMemo(memo) || (/\[CHARACTER\]/i.test(memo) ? characterName?.trim() : '');
            if (name) {
                const title = Object.hasOwn(CHARACTER_CREATION_GENRES, genre) ? `${name} — ${CHARACTER_CREATION_GENRES[genre]}` : name;
                const { nameNarratorCampaign } = await import('../../script.js');
                assertCurrent();
                await nameNarratorCampaign(title, original, getChatViewSignal());
                if (campaignAwaitingName === original) campaignAwaitingName = undefined;
            }
        } catch (error) {
            assertCurrent();
            globalThis.toastr?.warning(error.message, 'Campaign name was not saved');
        }
        assertCurrent();
    }
    return { ...result, chatId: session.chatId, assertCurrent };
}
