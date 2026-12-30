import { POPUP_RESULT, POPUP_TYPE, Popup } from '../popup.js';
import { refreshAgentManifestNow } from './agent-view-refresh.js';
import { fileToDataUrl } from './image-file.js';
import { readCampaignLoreCatalog } from './lore-catalog.js';
import { buildSillyTavernWorldSource, readSillyTavernPng, readSillyTavernWorldInfo } from './sillytavern-card-data.js';
import { createVisualReferenceEditor } from './visual-reference-editor.js';
import {
    WORLD_IMPORT_BOOK_LIMIT,
    WORLD_IMPORT_DEFAULT_CHUNK_TOKENS,
    WORLD_IMPORT_MAX_CHUNK_TOKENS,
    WORLD_IMPORT_MIN_CHUNK_TOKENS,
    WORLD_IMPORT_SOURCE_LIMIT,
} from './world-import-limits.js';

const TITLE = 'Expand World';
const FILE_LIMIT = 8 * 1024 * 1024;
const MAX_CHUNK_CHARACTERS = 64 * 1024;
export const WORLD_IMPORT_LARGE_CHUNK_WARNING = 12;
const encoder = new TextEncoder();

function measureBookBytes(book) {
    let bytes = encoder.encode(book.name).length;
    for (const entry of book.entries) bytes += encoder.encode(entry).length;
    return bytes;
}

export async function readWorldFiles(files, existingBooks = null) {
    const existing = Array.isArray(existingBooks) && existingBooks.length ? existingBooks : null;
    if ((existing?.length || 0) + files.length > WORLD_IMPORT_BOOK_LIMIT) {
        throw new Error(`Choose up to ${WORLD_IMPORT_BOOK_LIMIT} World Info books.`);
    }
    const worldBooks = existing ? [...existing] : [];
    let bytes = existing ? existing.reduce((sum, book) => sum + measureBookBytes(book), 0) : 0;
    for (const upload of files) {
        try {
            if (upload.size > FILE_LIMIT) throw new Error('Choose a file up to 8 MB.');
            const png = /\.png$/i.test(upload.name);
            const payload = png
                ? readSillyTavernPng(new Uint8Array(await upload.arrayBuffer()))
                : JSON.parse(await upload.text());
            const entries = png ? null : readSillyTavernWorldInfo(payload);
            if (!entries) {
                if (existing || files.length > 1) {
                    throw new Error('Select one character card or a set of World Info JSON files.');
                }
                return {
                    source: buildSillyTavernWorldSource(payload),
                    artwork: png ? new Blob([upload], { type: 'image/png' }) : null,
                };
            }
            bytes += measureBookBytes({ name: upload.name, entries });
            if (bytes > WORLD_IMPORT_SOURCE_LIMIT) {
                throw new Error('World Info text exceeds 2 MB. Select fewer books per import.');
            }
            worldBooks.push({ name: upload.name, entries });
        } catch (error) {
            const reason = error instanceof SyntaxError ? 'This file does not contain valid JSON.' : error.message;
            throw new Error(`${upload.name} · ${reason}`, { cause: error });
        }
    }
    return { worldBooks };
}

export function validateWorldImportDraft({ source = '', worldBooks = null, chunkTokens = WORLD_IMPORT_DEFAULT_CHUNK_TOKENS } = {}, { allowEmpty = false } = {}) {
    const trimmed = String(source || '').trim();
    const hasBooks = Array.isArray(worldBooks) && worldBooks.length > 0;
    if (!hasBooks && !trimmed) {
        if (allowEmpty) return { ok: true, empty: true };
        return { ok: false, error: 'Choose a card or World Info book, or enter world text.' };
    }
    if (!hasBooks && encoder.encode(trimmed).length > WORLD_IMPORT_SOURCE_LIMIT) {
        return { ok: false, error: 'World text exceeds 2 MB. Shorten it or import it in sections.' };
    }
    const tokens = Number(chunkTokens);
    if (!Number.isSafeInteger(tokens) || tokens < WORLD_IMPORT_MIN_CHUNK_TOKENS || tokens > WORLD_IMPORT_MAX_CHUNK_TOKENS) {
        return { ok: false, error: `Choose a whole number from ${WORLD_IMPORT_MIN_CHUNK_TOKENS} to ${WORLD_IMPORT_MAX_CHUNK_TOKENS} tokens.` };
    }
    return { ok: true, empty: false };
}

/** Client-side chunk count estimate mirroring server splitting ceilings; marked uncertain because exact tokenizers run server-side. */
export function estimateWorldImportChunks({ source = '', worldBooks = null, chunkTokens = WORLD_IMPORT_DEFAULT_CHUNK_TOKENS } = {}) {
    const ceiling = Math.max(WORLD_IMPORT_MIN_CHUNK_TOKENS, Math.min(WORLD_IMPORT_MAX_CHUNK_TOKENS, Number(chunkTokens) || WORLD_IMPORT_DEFAULT_CHUNK_TOKENS));
    const trimmed = String(source || '').trim();
    const hasBooks = Array.isArray(worldBooks) && worldBooks.length > 0;
    if (!hasBooks && !trimmed) return { chunks: 0, uncertain: false };

    const estTokens = text => Math.ceil(JSON.stringify(text).length / 4);
    const fits = text => text.length <= MAX_CHUNK_CHARACTERS && estTokens(text) <= ceiling;
    let chunks = 0;

    const splitText = text => {
        if (fits(text) || text.length <= 2) {
            chunks += 1;
            return;
        }
        const mid = Math.floor(text.length / 2);
        splitText(text.slice(0, mid));
        splitText(text.slice(mid));
    };
    const splitEntries = entries => {
        if (entries.length === 1) {
            splitText(entries[0]);
            return;
        }
        const joined = entries.join('\n\n');
        if (fits(joined)) {
            chunks += 1;
            return;
        }
        const mid = Math.floor(entries.length / 2);
        splitEntries(entries.slice(0, mid));
        splitEntries(entries.slice(mid));
    };

    if (hasBooks) {
        for (const book of worldBooks) {
            if (Array.isArray(book?.entries) && book.entries.length) splitEntries(book.entries);
        }
    } else {
        splitText(trimmed);
    }

    return { chunks: Math.max(1, chunks), uncertain: true };
}

export function createWorldImportControls(root, {
    compact = false,
    onChange = null,
    showHeading = true,
    showNote = true,
} = {}) {
    root.innerHTML = `
        ${showHeading ? '<h3>Expand World</h3><p>Add lore to this campaign without creating a character or starting a new scene. Describe a place, faction or character, paste setting text, or import a SillyTavern character card or World Info books.</p>' : ''}
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <button type="button" class="menu_button" data-browse style="width:max-content;white-space:nowrap">Choose files</button>
            <button type="button" class="menu_button" data-clear style="width:max-content;white-space:nowrap;display:none">Clear import</button>
        </div>
        <input type="file" accept=".png,.json" multiple hidden>
        <label class="rt-npc-form-label" data-source-label>World source${compact ? ' (optional)' : ''}
            <textarea class="text_pole" rows="${compact ? 4 : 10}" data-source placeholder="Type or paste world text, setting details, or ideas here"></textarea>
        </label>
        <label class="rt-npc-form-label">Extra import instructions (optional)
            <textarea class="text_pole" rows="${compact ? 2 : 3}" maxlength="8000" data-instructions placeholder="For example, focus on locations and factions."></textarea>
        </label>
        <label class="rt-npc-form-label">Source tokens per chunk
            <input type="number" class="text_pole" data-chunk-tokens min="${WORLD_IMPORT_MIN_CHUNK_TOKENS}" max="${WORLD_IMPORT_MAX_CHUNK_TOKENS}"
                step="1" value="${WORLD_IMPORT_DEFAULT_CHUNK_TOKENS}" style="width:10ch">
        </label>
        ${showNote ? '<p>Each chunk runs as a sequential Lorebook Agent LLM pass and saves as it finishes. For large static SillyTavern lorebooks, leaving them attached as native World Info avoids import time and token cost.</p>' : ''}
        <p class="rt-world-import-estimate" data-estimate hidden></p>
        <p data-status role="status"></p>`;

    const browse = /** @type {HTMLButtonElement} */ (root.querySelector('[data-browse]'));
    const clearBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-clear]'));
    const file = /** @type {HTMLInputElement} */ (root.querySelector('input[type="file"]'));
    const source = /** @type {HTMLTextAreaElement} */ (root.querySelector('[data-source]'));
    const sourceLabel = /** @type {HTMLElement} */ (root.querySelector('[data-source-label]'));
    const chunkTokens = /** @type {HTMLInputElement} */ (root.querySelector('[data-chunk-tokens]'));
    const instructions = /** @type {HTMLTextAreaElement} */ (root.querySelector('[data-instructions]'));
    const estimate = /** @type {HTMLElement|null} */ (root.querySelector('[data-estimate]'));
    const status = /** @type {HTMLElement} */ (root.querySelector('[data-status]'));

    let artwork = null;
    let worldBooks = null;
    let readingFiles = false;
    let fileLabel = '';

    const getValue = () => ({
        source: worldBooks ? '' : source.value.trim(),
        extraInstructions: instructions.value.trim(),
        artwork,
        worldBooks,
        chunkTokens: Number.isFinite(chunkTokens.valueAsNumber) ? chunkTokens.valueAsNumber : parseInt(chunkTokens.value, 10),
        fileLabel,
    });

    const hasSource = () => Boolean(worldBooks?.length || source.value.trim());

    const syncEstimate = () => {
        if (!estimate) return;
        const value = getValue();
        const { chunks } = estimateWorldImportChunks(value);
        if (!chunks) {
            estimate.hidden = true;
            estimate.textContent = '';
            estimate.classList?.remove('rt-world-import-estimate-warn');
            return;
        }
        const ceiling = Math.max(
            WORLD_IMPORT_MIN_CHUNK_TOKENS,
            Math.min(WORLD_IMPORT_MAX_CHUNK_TOKENS, Number(value.chunkTokens) || WORLD_IMPORT_DEFAULT_CHUNK_TOKENS),
        );
        const passWord = chunks === 1 ? 'pass' : 'passes';
        const base = `Estimated work: ~${chunks} sequential Lorebook Agent LLM ${passWord} (up to ${ceiling.toLocaleString()} source tokens/chunk).`;
        estimate.hidden = false;
        if (chunks >= WORLD_IMPORT_LARGE_CHUNK_WARNING) {
            estimate.classList?.add('rt-world-import-estimate-warn');
            estimate.textContent = `${base} Large imports take significant time and tokens because the Lorebook Agent reads the growing campaign index on every chunk. Consider raising "Source tokens per chunk", importing smaller batches, or keeping static reference books as native SillyTavern World Info.`;
        } else {
            estimate.classList?.remove('rt-world-import-estimate-warn');
            estimate.textContent = base;
        }
    };

    const syncVisibility = () => {
        sourceLabel.style.display = worldBooks ? 'none' : '';
        clearBtn.style.display = (worldBooks || artwork || source.value.trim()) ? '' : 'none';
        browse.textContent = worldBooks?.length ? 'Add files' : 'Choose files';
        syncEstimate();
    };

    syncVisibility();

    const emitChange = () => {
        syncVisibility();
        onChange?.(getValue());
    };

    const clear = () => {
        worldBooks = null;
        artwork = null;
        fileLabel = '';
        source.value = '';
        instructions.value = '';
        file.value = '';
        status.textContent = '';
        emitChange();
    };

    clearBtn.addEventListener('click', clear);
    browse.addEventListener('click', () => {
        file.value = '';
        file.click();
    });
    source.addEventListener('input', emitChange);
    instructions.addEventListener('input', emitChange);
    chunkTokens.addEventListener('input', emitChange);
    chunkTokens.addEventListener('change', emitChange);

    file.addEventListener('change', async () => {
        const files = Array.from(file.files || []);
        if (!files.length) return;
        readingFiles = true;
        browse.disabled = true;
        clearBtn.disabled = true;
        source.disabled = true;
        status.textContent = 'Reading files…';
        try {
            const loaded = await readWorldFiles(files, worldBooks);
            worldBooks = loaded.worldBooks || null;
            artwork = loaded.artwork || null;
            source.value = loaded.source || '';
            fileLabel = worldBooks ? worldBooks.map(book => book.name).join(', ') : files[0].name;
            status.textContent = worldBooks
                ? `Selected books (${worldBooks.length}) · ${fileLabel}`
                : `${files[0].name}${artwork ? ' · Artwork available after import' : ''}`;
            emitChange();
        } catch (error) {
            status.textContent = worldBooks || source.value.trim()
                ? `${error.message} Previous source kept.`
                : error.message;
        } finally {
            readingFiles = false;
            browse.disabled = false;
            clearBtn.disabled = false;
            source.disabled = false;
        }
    });

    return {
        getValue,
        hasSource,
        clear,
        isReading: () => readingFiles,
        setStatus(message) { status.textContent = message || ''; },
        setDisabled(disabled) {
            const flag = Boolean(disabled) || readingFiles;
            browse.disabled = flag;
            clearBtn.disabled = flag;
            file.disabled = flag;
            source.disabled = flag;
            instructions.disabled = flag;
            chunkTokens.disabled = flag;
        },
        validate({ allowEmpty = false } = {}) {
            if (readingFiles) return { ok: false, error: 'Still reading files…' };
            const check = validateWorldImportDraft(getValue(), { allowEmpty });
            if (!check.ok) status.textContent = check.error;
            return check;
        },
    };
}

export async function executeWorldImport(input, { task, connectionSettings, targetChatId, stopSignal } = {}) {
    const result = await task.run(
        {
            mode: 'world-import',
            instruction: input.source || '',
            extraInstructions: input.extraInstructions || '',
            worldBooks: input.worldBooks || null,
            chunkTokens: input.chunkTokens || WORLD_IMPORT_DEFAULT_CHUNK_TOKENS,
        },
        (connectionSettings || targetChatId || stopSignal)
            ? { connectionSettings, targetChatId, stopSignal }
            : undefined,
    );
    const affectedIds = new Set(
        (result.jobResults || [])
            .filter(job => job.kind === 'lorebook-agent')
            .flatMap(job => job.output?.affectedIds || []),
    );
    return {
        ok: Boolean(result.success),
        detached: Boolean(result.detached),
        affectedIds,
        result,
        message: result.message || result.jobs?.find(job => job.kind === 'lorebook-agent' && job.error)?.error?.message || '',
        code: result.code || result.jobs?.find(job => job.kind === 'lorebook-agent' && job.error)?.error?.code || '',
    };
}

export async function attachCardArtwork(artwork, affectedIds, isCurrent) {
    const { entries } = await readCampaignLoreCatalog();
    if (!isCurrent()) return;
    const targets = entries.filter(row => affectedIds.has(row.id) && ['NPC', 'LOC'].includes(row.category));
    if (!targets.length) {
        toastr.info('PNG artwork needs an imported NPC or location to attach to.', TITLE);
        return;
    }

    const src = await fileToDataUrl(artwork);
    if (!isCurrent()) return;
    const root = document.createElement('div');
    root.innerHTML = `
        <h3>Attach Card Artwork</h3>
        <img alt="Card artwork" style="max-width:100%;max-height:180px;object-fit:contain">
        <label class="rt-npc-form-label">Apply this image to
            <select class="text_pole"><option value="">Choose an imported NPC or location</option></select>
        </label>
        <p data-status role="status"></p>`;
    root.querySelector('img').src = src;
    const select = root.querySelector('select');
    const status = root.querySelector('[data-status]');
    for (const row of targets) {
        select.add(new Option(row.category === 'LOC' ? `Location · ${row.path}` : `NPC · ${row.label}`, row.id));
    }
    let applying = false;
    const editors = new Map();
    await new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Attach Image', cancelButton: 'Skip',
        onClosing: async popup => {
            if (applying) return false;
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE || !isCurrent()) return true;
            const row = targets.find(target => target.id === select.value);
            if (!row) {
                status.textContent = 'Choose an NPC or location.';
                return false;
            }
            applying = true;
            select.disabled = true;
            status.textContent = 'Saving artwork…';
            try {
                const location = row.category === 'LOC';
                if (!editors.has(row.id)) editors.set(row.id, createVisualReferenceEditor({
                    field: location ? 'customLocationImages' : 'customPortraits',
                    key: location ? row.path : row.label,
                    selector: { kind: location ? 'location' : 'npc', entryId: row.id },
                }));
                await editors.get(row.id).apply(src);
                if (isCurrent()) {
                    toastr.success('Card artwork attached.', TITLE);
                    void refreshAgentManifestNow().catch(console.error);
                }
                return true;
            } catch (error) {
                status.textContent = error.message || 'The artwork could not be saved.';
                return !isCurrent();
            } finally {
                applying = false;
                select.disabled = false;
            }
        },
    }).show();
}
