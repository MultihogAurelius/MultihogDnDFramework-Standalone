import { multihogFetch } from '../../../../multihog/api-fetch.js';

const notesUrl = new URL('../../whatsnew.md', import.meta.url);
const seenKey = 'multihog.lastSeenPatchId';
let notesPromise;
let latestPatchId = '';
let lastSeenPatchId = '';
let installed = false;
let opening = false;

// Entries are newest first. Only the leading entry drives the NEW badge.
export function parseNotes(markdown) {
    const parts = markdown.split(/^<!--[ \t]*patch-id:\s*(\S+)\s*-->[ \t]*\r?$/gmi);
    const entries = [];
    for (let i = 1; i < parts.length; i += 2) {
        const body = parts[i + 1].trim();
        const header = /^<!--\s*title:\s*(.*?)\s*-->/i.exec(body);
        entries.push({ id: parts[i], title: header?.[1] || parts[i], markdown: body.slice(header?.[0].length || 0).trim() });
    }
    return entries;
}

export function hasUnreadNotes() {
    return Boolean(latestPatchId && latestPatchId !== lastSeenPatchId);
}

function updateIndicator() {
    document.querySelectorAll('.rt-whatsnew-indicator').forEach(button => {
        button.hidden = !hasUnreadNotes();
    });
}

function loadNotes() {
    notesPromise ??= multihogFetch(notesUrl, { cache: 'no-cache' }).then(async response => {
        if (!response.ok) throw new Error(`Could not load patch notes (${response.status})`);
        const entries = parseNotes(await response.text());
        if (!entries.length) throw new Error('No patch notes found');
        latestPatchId = entries[0].id;
        updateIndicator();
        return entries;
    }).catch(error => {
        notesPromise = undefined;
        throw error;
    });
    return notesPromise;
}

async function showNotes() {
    if (opening) return;
    opening = true;
    try {
        const entries = await loadNotes();
        const converter = new globalThis.showdown.Converter({ tables: true, noHeaderId: true });
        const content = document.createElement('div');
        content.className = 'rt-whatsnew-content';
        content.innerHTML = `
            <header>
                <h1>What's New</h1>
                <a href="https://github.com/MultihogAurelius/MultihogDnDFramework-Standalone/discussions" target="_blank" rel="noopener noreferrer">GitHub Discussions <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>
            </header>
            <nav aria-label="Patch notes">
                <select aria-label="Choose an entry"></select>
                <button type="button" class="menu_button">Newer</button>
                <button type="button" class="menu_button">Older</button>
            </nav>
            <article></article>`;
        const select = content.querySelector('select');
        const [newer, older] = content.querySelectorAll('button');
        const article = content.querySelector('article');
        for (const entry of entries) select.add(new Option(entry.title, entry.id));
        function display(index) {
            select.selectedIndex = index;
            newer.disabled = index === 0;
            older.disabled = index === entries.length - 1;
            article.innerHTML = globalThis.DOMPurify.sanitize(converter.makeHtml(entries[index].markdown));
            article.querySelectorAll('img[src]').forEach(image => {
                image.src = new URL(image.getAttribute('src'), notesUrl).href;
            });
            if (content.isConnected) content.scrollIntoView({ block: 'start' });
        }
        select.addEventListener('change', () => display(select.selectedIndex));
        newer.addEventListener('click', () => display(select.selectedIndex - 1));
        older.addEventListener('click', () => display(select.selectedIndex + 1));
        display(0);
        const { Popup, POPUP_TYPE } = await import('../../../../popup.js');
        const popup = new Popup(content, POPUP_TYPE.TEXT, '', { leftAlign: true, allowVerticalScrolling: true, okButton: 'Close' });
        popup.dlg.classList.add('rt-whatsnew-popup');
        await popup.show();
        if (latestPatchId) {
            lastSeenPatchId = latestPatchId;
            try { localStorage.setItem(seenKey, lastSeenPatchId); } catch { /* UI preference storage may be unavailable. */ }
            updateIndicator();
        }
    } catch (error) {
        console.error('[Multihog] Could not open patch notes:', error);
        globalThis.toastr?.error?.('Could not load patch notes.', 'What’s New');
    } finally {
        opening = false;
    }
}

export function installWhatsNew() {
    if (installed) return;
    installed = true;
    try { lastSeenPatchId = localStorage.getItem(seenKey) || ''; } catch { /* UI preference storage may be unavailable. */ }
    document.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('.rt-whatsnew-open')) {
            event.preventDefault();
            void showNotes();
        }
    });
    void loadNotes().catch(error => console.warn('[Multihog] Could not preload patch notes:', error));
}
