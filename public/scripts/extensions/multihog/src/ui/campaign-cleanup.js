import { getRequestHeaders } from '../../../../../script.js';
import { t } from '../../../../i18n.js';
import { Popup, POPUP_RESULT } from '../../../../popup.js';
import { generateUuid } from '../../../../multihog/uuid.js';
import { multihogFetch } from '../../../../multihog/api-fetch.js';
import { refreshRemovedWorlds } from '../../../../world-info.js';
import { withSettingsPopupTheme } from './settings-popup.js';

function cleanupList() {
    const list = document.createElement('div');
    list.className = 'rt-cleanup-list';
    list.tabIndex = 0;
    return list;
}

function describeDeletedCampaign(parent, campaign, selectable) {
    const row = parent.appendChild(document.createElement('div'));
    row.className = 'rt-cleanup-row';
    const label = row.appendChild(document.createElement('label'));
    label.className = 'checkbox_label';
    let checkbox;
    if (selectable) {
        checkbox = label.appendChild(document.createElement('input'));
        checkbox.type = 'checkbox';
        checkbox.disabled = Boolean(campaign.blocked);
    }
    label.appendChild(document.createElement('strong')).textContent = campaign.name;
    const date = new Date(campaign.deletedAt).toLocaleString();
    const details = row.appendChild(document.createElement('details'));
    details.open = !selectable;
    const summary = details.appendChild(document.createElement('summary'));
    summary.textContent = t`${campaign.owner} · Deleted ${date} · Details`;
    details.appendChild(document.createElement('small')).textContent = `${campaign.kind} · ${campaign.chatId}`;
    if (campaign.blocked) {
        row.appendChild(document.createElement('p')).textContent = campaign.blocked;
        return checkbox;
    }
    if (campaign.keepForSharedBook) {
        row.appendChild(document.createElement('p')).textContent = t`Skipped by Purge all eligible to keep an owner of a shared book.`;
    }
    const list = details.appendChild(document.createElement('ul'));
    const line = text => { list.appendChild(document.createElement('li')).textContent = text; };
    line(t`${campaign.messages} messages, ${campaign.history} history records, ${campaign.redo} redo records, ${campaign.evolution} evolution records`);
    if (campaign.components.length) line(t`Campaign data — ${campaign.components.map(c => c.name).join(', ')}`);
    const labels = {
        drafts: 'drafts', rewinds: 'rewind records', variants: 'message variants', chronicles: 'Chronicle accounts',
        generations: 'generation runs', jobs: 'generation jobs', utilities: 'utility runs', images: 'image jobs',
        subjects: 'visual references', logs: 'model logs', timers: 'bench timers', sessions: 'Direct sessions',
    };
    const related = Object.entries(campaign.related).filter(([, count]) => count)
        .map(([key, count]) => `${count} ${labels[key]}`);
    if (related.length) line(related.join(', '));
    if (campaign.scopeRevision || campaign.loreHistory) line(t`Lore settings, spatial state and ${campaign.loreHistory} lore history records`);
    for (const book of campaign.books) {
        line(book.shared ? t`Keep shared book — ${book.name}`
            : t`Delete ${book.name} — ${book.entries} entries, ${book.maps} maps`);
    }
    return checkbox;
}

export async function reviewWorldCleanup() {
    async function request(path, body = {}) {
        const response = await multihogFetch(`/api/${path}`, {
            method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body),
        });
        if (response.status === 409) {
            const { code } = await response.json();
            if (code === 'SHARED_BOOK') throw new Error(t`Keep at least one campaign that owns each shared book.`);
            throw new Error(t`The cleanup list changed. Review it again.`);
        }
        if (!response.ok) throw new Error(t`Could not complete cleanup. Refresh the list and try again.`);
        return response.json();
    }

    try {
        const campaigns = await request('chats/purge/preview');
        const eligible = campaigns.filter(c => !c.blocked && !c.keepForSharedBook);
        const { worlds, token } = await request('worldinfo/orphans/preview');
        const body = cleanupList();
        body.appendChild(document.createElement('h3')).textContent = t`Deleted campaigns (${campaigns.length})`;
        body.appendChild(document.createElement('p')).textContent = campaigns.length
            ? t`Select chats or review all ${eligible.length} eligible campaigns. Nothing is removed until you confirm.`
            : t`No deleted chats.`;
        const controls = campaigns.map(c => describeDeletedCampaign(body, c, true));
        body.appendChild(document.createElement('h3')).textContent = t`Worlds with a missing chat record (${worlds.length})`;
        body.appendChild(document.createElement('p')).textContent =
            t`These generated lorebooks have no surviving chat record. They are reviewed separately.`;
        const cancel = withSettingsPopupTheme({ cancelButton: t`Cancel`, defaultResult: POPUP_RESULT.NEGATIVE });
        const customButtons = [];
        if (eligible.length) customButtons.push({ text: t`Purge all eligible`, result: POPUP_RESULT.CUSTOM1, classes: ['rt-purge-all'] });
        if (worlds.length) customButtons.push({ text: t`Review worlds`, result: POPUP_RESULT.CUSTOM2 });
        const choice = await Popup.show.confirm(t`Campaign cleanup`, body, {
            ...cancel, okButton: t`Review selected`, customButtons,
            onClosing: popup => {
                if (popup.result !== POPUP_RESULT.AFFIRMATIVE || controls.some(c => c.checked)) return true;
                toastr.info(t`Select a deleted campaign first.`);
                return false;
            },
        });
        const review = cleanupList();
        const all = choice === POPUP_RESULT.CUSTOM1;
        const selected = all ? eligible : campaigns.filter((c, i) => controls[i].checked);
        const orphaned = choice === POPUP_RESULT.CUSTOM2;
        if (orphaned) {
            review.textContent = t`Permanently delete these lorebooks, entries, maps and lore history. No chats will be purged.`;
            for (const world of worlds) {
                review.appendChild(document.createElement('p')).textContent =
                    t`${world.name} — ${world.entries} entries, ${world.history} history records`;
            }
        } else if ((all || choice === POPUP_RESULT.AFFIRMATIVE) && selected.length) {
            review.textContent = t`These chats cannot be restored after purging. Their attached records and history will also be removed. Saved library worlds, shared books and backups stay intact.`;
            if (all) {
                const books = selected.flatMap(c => c.books.filter(book => !book.shared));
                const messages = selected.reduce((sum, c) => sum + c.messages, 0);
                const entries = books.reduce((sum, book) => sum + book.entries, 0);
                const maps = books.reduce((sum, book) => sum + book.maps, 0);
                review.appendChild(document.createElement('p')).textContent =
                    t`${messages} messages · ${books.length} private books · ${entries} entries · ${maps} maps · ${campaigns.length - selected.length} protected campaigns skipped`;
            }
            for (const campaign of selected) describeDeletedCampaign(review, campaign, false);
        } else return;
        const title = orphaned ? t`Delete worlds (${worlds.length})?` : t`Purge deleted campaigns (${selected.length})?`;
        const result = await Popup.show.confirm(title, review, { ...cancel, okButton: t`Delete permanently` });
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        if (orphaned) {
            await request('worldinfo/orphans/delete', { token });
            toastr.success(t`Deleted ${worlds.length} worlds.`);
        } else {
            await request('chats/purge/selected', {
                campaigns: selected.map(({ chatId, token }) => ({ chatId, token })),
                confirm: 'PURGE_SELECTED', mutationId: generateUuid(),
            });
            toastr.success(t`Purged ${selected.length} campaigns.`);
        }
        await refreshRemovedWorlds();
    } catch (error) {
        toastr.error(error.message);
    }
}
