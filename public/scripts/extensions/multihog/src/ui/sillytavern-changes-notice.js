import { eventSource, event_types } from '../../../../events.js';
import { Popup, POPUP_TYPE } from '../../../../popup.js';
import { commitGlobalValues, readStateComponent } from '../state/sqlite-state-store.js';
import { applySettingsThemeToPopup } from './settings-popup.js';

const NOTICE_FIELD = 'sillyTavernChangesNoticeSeen';

async function showSillyTavernChangesNotice() {
    if (readStateComponent('global-config', { fields: [NOTICE_FIELD] }).value[NOTICE_FIELD] === true) return;

    const content = document.createElement('section');
    content.className = 'rt-help-section';
    content.innerHTML = `
        <h3>Coming from SillyTavern?</h3>
        <article class="rt-help-article">
            <h4>Personas have been replaced by PC Cards</h4>
            <p>Multihog uses Lorebook Agent’s Player Character (PC) Cards for your character’s identity. If you have no PC Card in Lorebook Agent, Multihog uses the name from State Tracker’s <code>[CHARACTER]</code> block. To create a card from that sheet, select <strong>Create PC Card</strong>.</p>
        </article>
        <article class="rt-help-article">
            <h4>Import SillyTavern characters and personas</h4>
            <p>In <strong>Campaign Records</strong>, open <strong>NPC/PC Manager</strong> from the NPCs header and select <strong>SillyTavern Import</strong>. Choose a character card PNG or JSON, or choose a persona from a Persona Management backup or your SillyTavern <code>settings.json</code>. A character card PNG contains both its card data and its portrait. You can also attach a separate portrait.</p>
            <p>Choose <strong>Adapt to Multihog card sections</strong> to use AI with your configured NPC or PC sections, or <strong>Import verbatim as one lore block</strong> to keep the original character text and enabled embedded lore. Preview the result, then select <strong>Save to Library</strong>. From the Library, you can add the card as an NPC or play as that character.</p>
            <p>To bring a lorebook with a character, select <strong>Link to World Info</strong> on the character in SillyTavern, choose the lorebook, then export the character card. In Multihog, preview it using <strong>Import verbatim as one lore block</strong>. Check <strong>Embedded Lorebook</strong> for the enabled entries, including their titles, keywords, and original text.</p>
        </article>
        <article class="rt-help-article">
            <h4>Chat Completion formatting has moved</h4>
            <p>Multihog removed the Text Completion interface and its “A” button. The settings from that menu that apply to Chat Completion are now under <strong>Chat Formatting</strong> at the top of <strong>User Settings</strong>.</p>
        </article>
        <article class="rt-help-article">
            <h4>Scenario Library</h4>
            <p>Open a new chat and select <strong>Choose Scenario</strong> to pick or create a scenario. Initial Scenario / Lore goes into the Game Master’s prompt. Set up your character, then press <strong>Start</strong> to have the Game Master write the opening, or send your own first action.</p>
            <p>To edit a narrator’s original Description or First Message, open <strong>Legacy SillyTavern Prompt Fields</strong> in Narrator Configuration. Use <strong>Save as Scenario</strong> to copy those fields to the library.</p>
        </article>
        <article class="rt-help-article">
            <h4>SillyTavern’s menus have been heavily debloated</h4>
            <p>SillyTavern’s menus have been heavily debloated to remove outdated legacy fossil toggles and fields, keeping only the controls relevant to modern workflows.</p>
        </article>
    `;
    let acknowledgement;
    const popup = new Popup(content, POPUP_TYPE.TEXT, '', {
        okButton: 'Got it',
        leftAlign: true,
        allowVerticalScrolling: true,
        async onClosing() {
            const view = readStateComponent('global-config', { fields: [NOTICE_FIELD] });
            if (view.value[NOTICE_FIELD] !== true) {
                acknowledgement ??= commitGlobalValues({ [NOTICE_FIELD]: true }, { expectedRevision: view.revision });
                try {
                    await acknowledgement;
                } catch (error) {
                    console.warn('[Multihog] Could not save help notice dismissal:', error);
                    toastr.warning('The help notice may appear again on reload.', 'Multihog');
                }
            }
            return true;
        },
    });
    popup.dlg.classList.add('rt-help-popup');
    applySettingsThemeToPopup(popup, 'dark');
    popup.dlg.setAttribute('aria-label', content.querySelector('h3').textContent);

    await popup.show();
}

export function installSillyTavernChangesNotice() {
    eventSource.once(event_types.APP_READY, () => {
        void showSillyTavernChangesNotice().catch(error => {
            console.error('[Multihog] Help notice failed:', error);
        });
    });
}
