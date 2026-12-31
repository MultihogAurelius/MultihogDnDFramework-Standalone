import { readVisualState } from './visual-state.js';
import { readNpcLibrary, saveNpcToLibrary } from '../extensions/multihog/npc-library.js';
import { findLibraryNpcByName, extractLibraryIdentityContent } from '../extensions/multihog/npc-library-lib.js';
import { lookupCustomPortraitSrc, resolvePortraitSrcForPlayerCharacter } from '../extensions/multihog/portraits.js';

export const saveCampaignNpcToLibrary = async (item, { isPlayer = false } = {}) => {
    const name = String(item?.label || item?.name || '').trim();
    if (!name) {
        toastr['warning']('This card has no name to save.', 'Library');
        return;
    }
    const s = readVisualState();
    const existing = findLibraryNpcByName({ npcLibrary: readNpcLibrary() }, name);
    if (existing && !confirm(`"${name}" is already in the Library. Overwrite it?`)) return;
    const baseRecord = {
        name,
        content: extractLibraryIdentityContent(item.renderedCore ? `[CORE]\n${item.renderedCore}\n[/CORE]` : item.content || ''),
        keys: item.keys || [name],
    };
    const saveOptions = { overwriteId: existing?.id };
    let campaignPortrait = '';
    try {
        campaignPortrait = isPlayer
            ? resolvePortraitSrcForPlayerCharacter(s, name)
            : lookupCustomPortraitSrc(s, name, undefined, item.id);
        await saveNpcToLibrary({
            ...baseRecord,
            // Only pass portraitSrc when the campaign card has one — omitting
            // it preserves an existing library portrait on overwrite.
            ...(campaignPortrait ? { portraitSrc: campaignPortrait } : {}),
        }, saveOptions);
        toastr['success'](`Saved "${name}" to the Library.`, 'Library');
    } catch (err) {
        if (campaignPortrait && /^https?:\/\//i.test(String(campaignPortrait))) {
            try {
                await saveNpcToLibrary(baseRecord, saveOptions);
                toastr['warning'](
                    `Saved "${name}" to the Library without its remote portrait (${String(err.message || err).substring(0, 100)}). Upload or paste the image directly to store it.`,
                    'Library',
                );
                return;
            } catch (fallbackErr) {
                err = fallbackErr;
            }
        }
        toastr['error'](`Failed to save card: ${String(err.message || err).substring(0, 120)}`, 'Library');
    }
};
