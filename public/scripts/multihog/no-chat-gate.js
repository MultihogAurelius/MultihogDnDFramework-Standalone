import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';

/** Settings Overlay tab IDs that read or write campaign-scoped chat state. */
export const CAMPAIGN_REQUIRED_SETTINGS_TABS = new Set([
    'gamesystems',
    'statetracker',
    'customization',
    'agent',
    'maparchitect',
    'worldprog',
    'companion',
]);

/** Return true when a campaign chat is loaded and has a non-empty UUID. */
export function isChatLoaded(identity = getChatIdentity()) {
    return identity?.state === 'loaded' && Boolean(identity?.chatId);
}

/**
 * Start a new chat for the currently selected narrator/character, or create/open
 * the default Game Master narrator campaign if nothing is selected yet.
 */
export async function startNewCampaignChat({ onBeforeStart } = {}) {
    onBeforeStart?.();
    const script = await import('../../script.js');
    const hasSelectedTarget = Boolean(script.selected_group) || script.this_chid !== undefined;
    if (hasSelectedTarget) {
        await script.doNewChat();
        return;
    }
    const { openGameMasterCampaign } = await import('../extensions/multihog/src/ui/game-master-card.js');
    await openGameMasterCampaign(getChatViewSignal());
}

/**
 * Build a reusable no-chat banner/card with a one-click Start New Chat button.
 */
export function createNoChatBanner({
    variant = 'banner',
    title = 'Open or start a chat to edit this',
    message = 'These settings are saved per chat/campaign. Start a new chat or open an existing chat first. Global settings (General & UI, Connections & Models, Portraits) stay available anytime.',
    buttonLabel = 'Start New Chat',
    secondaryLabel = '',
    worldActivities = false,
    onBeforeStart,
    onSecondary,
} = {}) {
    const doc = globalThis.document;
    const wrap = doc.createElement('div');
    wrap.className = variant === 'empty' ? 'rt-no-chat-empty' : 'rt-no-chat-gate';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');

    const icon = doc.createElement('i');
    icon.className = 'fa-solid fa-comments rt-no-chat-icon';
    icon.setAttribute('aria-hidden', 'true');

    const body = doc.createElement('div');
    body.className = 'rt-no-chat-copy';

    const heading = doc.createElement('div');
    heading.className = 'rt-no-chat-title';
    heading.textContent = title;

    const text = doc.createElement('div');
    text.className = 'rt-no-chat-message';
    text.textContent = message;

    body.appendChild(heading);
    body.appendChild(text);

    const actions = doc.createElement('div');
    actions.className = 'rt-no-chat-actions';

    const primary = doc.createElement('button');
    primary.type = 'button';
    primary.className = 'rt-no-chat-btn rt-no-chat-btn-primary';
    const plus = doc.createElement('i');
    plus.className = 'fa-solid fa-plus';
    plus.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('span');
    label.textContent = buttonLabel;
    primary.appendChild(plus);
    primary.appendChild(label);
    primary.addEventListener('click', () => {
        if (primary.disabled) return;
        primary.disabled = true;
        label.textContent = 'Starting…';
        void startNewCampaignChat({ onBeforeStart })
            .catch(error => {
                if (error?.name !== 'AbortError') {
                    globalThis.toastr?.error?.(error?.message || 'Could not start a new chat.', 'Multihog');
                }
            })
            .finally(() => {
                if (primary.isConnected) {
                    primary.disabled = false;
                    label.textContent = buttonLabel;
                }
            });
    });
    actions.appendChild(primary);

    if (worldActivities) {
        const entries = [
            ['Create or Manage Worlds', 'fa-globe', () => import('./world-packages.js').then(module => module.openWorldPackages())],
            ['Simulate a World', 'fa-clock', () => import('../extensions/multihog/src/ui/panel/world-simulation.js').then(module => module.openWorldSimulation())],
        ];
        for (const [title, iconClass, open] of entries) {
            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'rt-no-chat-btn';
            const icon = doc.createElement('i');
            icon.className = 'fa-solid ' + iconClass;
            icon.setAttribute('aria-hidden', 'true');
            button.append(icon, doc.createTextNode(title));
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    await open();
                } catch (error) {
                    globalThis.toastr?.error?.(error.message, 'World');
                } finally {
                    button.disabled = false;
                }
            });
            actions.insertBefore(button, primary);
        }
    }

    if (secondaryLabel && typeof onSecondary === 'function') {
        const secondary = doc.createElement('button');
        secondary.type = 'button';
        secondary.className = 'rt-no-chat-btn';
        secondary.textContent = secondaryLabel;
        secondary.addEventListener('click', () => { onSecondary(); });
        actions.appendChild(secondary);
    }

    wrap.appendChild(icon);
    wrap.appendChild(body);
    wrap.appendChild(actions);
    return wrap;
}
