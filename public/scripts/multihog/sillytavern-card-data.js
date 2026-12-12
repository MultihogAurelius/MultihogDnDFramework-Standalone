const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = value => typeof value === 'string' ? value.trim() : '';
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Match SillyTavern's PNG card format, preferring the ccv3 metadata. */
export function readSillyTavernPng(data) {
    if (!pngSignature.every((byte, index) => data[index] === byte)) throw new Error('Invalid PNG card.');
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const chunks = new Map();
    for (let offset = pngSignature.length; offset + 12 <= data.length;) {
        const length = view.getUint32(offset);
        const end = offset + length + 12;
        if (end > data.length) break;
        const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
        if (type === 'tEXt') {
            const body = data.subarray(offset + 8, end - 4);
            const separator = body.subarray(0, 80).indexOf(0);
            const key = separator < 0 ? '' : String.fromCharCode(...body.subarray(0, separator)).toLowerCase();
            if (['ccv3', 'chara'].includes(key) && !chunks.has(key)) chunks.set(key, body.subarray(separator + 1));
        }
        if (type === 'IEND') {
            const encoded = chunks.get('ccv3') ?? chunks.get('chara');
            if (encoded) {
                try {
                    return JSON.parse(decoder.decode(Uint8Array.from(atob(decoder.decode(encoded)), char => char.charCodeAt(0))));
                } catch {
                    throw new Error('The PNG contains invalid SillyTavern card data.');
                }
            }
            break;
        }
        offset = end;
    }
    throw new Error('This PNG has no readable SillyTavern card data. For personas, select a Persona Management backup JSON.');
}

export function readSillyTavernCards(payload, source) {
    if (!isRecord(payload)) throw new Error('Expected a SillyTavern card or persona backup.');
    if (source === 'persona') {
        const backup = isRecord(payload.power_user) ? payload.power_user : payload;
        if (isRecord(backup.personas) && isRecord(backup.persona_descriptions)) {
            const cards = Object.entries(backup.personas).flatMap(([avatar, persona]) => {
                const name = text(isRecord(persona) ? persona.name : persona);
                if (!name) return [];
                const descriptor = Object.hasOwn(backup.persona_descriptions, avatar) ? backup.persona_descriptions[avatar] : undefined;
                return [{ name, avatar, payload: {
                    avatar, persona, ...(descriptor === undefined ? {} : { persona_description: descriptor }),
                    ...(backup.default_persona === avatar ? { default_persona: avatar } : {}),
                } }];
            });
            if (!cards.length) throw new Error('No named personas were found in this backup.');
            return cards.sort((a, b) => a.name.localeCompare(b.name) || a.avatar.localeCompare(b.avatar));
        }
    }

    const card = isRecord(payload.data) ? payload.data : payload;
    const name = text(card.name) || text(payload.name) || text(payload.char_name);
    const isCharacter = ['chara_card_v2', 'chara_card_v3'].includes(payload.spec)
        || ['description', 'personality', 'scenario', 'first_mes', 'mes_example'].some(key => typeof card[key] === 'string')
        || typeof payload.char_name === 'string';
    if (!name || !isCharacter) throw new Error(source === 'persona'
        ? 'Expected a SillyTavern persona backup or a named persona card.'
        : 'Expected a named SillyTavern character card.');
    return [{ name, payload }];
}

export const SILLYTAVERN_LORE_PREFIX = '[CORE]\nSillyTavern Lore:\n';

export function buildSillyTavernLoreBlock(payload) {
    // Keep literal CORE markers inside JSON strings from closing the enclosing block.
    const json = JSON.stringify(payload, null, 2).replace(/\[(\/?CORE)\]/gi, '\\u005b$1]');
    return `${SILLYTAVERN_LORE_PREFIX}${json}\n[/CORE]`;
}
