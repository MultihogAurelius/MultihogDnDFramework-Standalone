import { readStateComponent } from '../../state/sqlite-state-store.js';
import { getChatIdentity, getChatViewSignal } from '../../../../../chat-state-client.js';
import { callGenericPopup, POPUP_TYPE } from '../../../../../popup.js';
import {
    MAP_ASSET_KINDS,
    advanceCampaignTime,
    currentCampaignTimeLabel,
    debugAddAsset,
    debugClearEvolutionHistory,
    debugRedoLastEvolutionPass,
    debugRunEvolution,
    debugSetAsset,
    debugSimulateTicks,
    debugStopEvolution,
    debugUndoLastEvolutionPass,
    describeEvolutionSandbox,
    setCampaignTimeLabel,
} from '../../../map-evolution-debug.js';
import { collectEvolutionArcSubjects, describeEvolutionAssetArc, evolutionAttentionHint, stripEvolutionDigestSitePrefix } from '../../../map-evolution-lib.js';

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function optionList(values, selected = '') {
    return values.map(value => {
        const label = typeof value === 'string' ? value : value.label;
        const id = typeof value === 'string' ? value : value.id;
        return `<option value="${escapeHtml(id)}"${id === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
}

function prettyJson(value) {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value ?? '');
    }
}

function formatTokenCount(value) {
    const n = Math.max(0, Math.floor(Number(value) || 0));
    return String(n);
}

function renderMemoryBar(memory) {
    const mem = memory || {};
    const closed = formatTokenCount(mem.closedTokens);
    const threshold = formatTokenCount(mem.threshold);
    const over = !!mem.overThreshold;
    const enabled = mem.compressEnabled !== false;
    const status = !enabled
        ? 'Compression off'
        : over
            ? 'At or over threshold — this Evolution pass will compress closed threads after it records'
            : 'Under threshold — closed history is kept verbatim';
    return `
        <div class="rt-map-evo-debug-memory-bar${over ? ' is-over' : ''}${enabled ? '' : ' is-off'}">
            <div class="rt-map-evo-debug-stat">
                <span>Closed-thread tokens</span>
                <strong data-debug="closed-tokens">${escapeHtml(closed)} / ${escapeHtml(threshold)}</strong>
            </div>
            <div class="rt-map-evo-debug-stat">
                <span>Open threads (kept)</span>
                <strong>${escapeHtml(formatTokenCount(mem.openTokens))} tok · ${escapeHtml(String(mem.openCount || 0))}</strong>
            </div>
            <div class="rt-map-evo-debug-stat">
                <span>Backlog</span>
                <strong>${escapeHtml(formatTokenCount(mem.backlogTokens))} tok · ${escapeHtml(String(mem.backlogCount || 0))}</strong>
            </div>
            <div class="rt-map-evo-debug-stat">
                <span>Stored memory total</span>
                <strong>${escapeHtml(formatTokenCount(mem.totalTokens))} tok · ${escapeHtml(String(mem.entryCount || 0))} events${mem.digestCount ? ` · ${escapeHtml(String(mem.digestCount))} digest${mem.digestCount === 1 ? '' : 's'}` : ''}</strong>
            </div>
        </div>
        <p class="rt-map-evo-debug-memory-status">${escapeHtml(status)}</p>
    `;
}

function renderMemoryLedger(memory) {
    const mem = memory || {};
    const threadJson = prettyJson(mem.storedThreads || []);
    const backlogJson = prettyJson(mem.storedBacklog || []);
    const rolls = mem.storedBacklog?.at(-1)?.rolls || [];
    const rollText = rolls.map(row => `${row.at} — ${row.category || 'No curveball'} · roll ${(row.roll * 100).toFixed(2)}% · chance ${(row.chance * 100).toFixed(2)}%${row.direction ? '\n' + row.direction : ''}`).join('\n');
    const threadText = String(mem.threadText || '').trim() || '(No causal-thread text stored.)';
    const backlogText = String(mem.backlogText || '').trim() || '(No evolution backlog stored.)';
    return `
        <section class="rt-map-evo-debug-memory">
            <div class="rt-map-evo-debug-subtitle">Stored evolution memory</div>
            ${rolls.length ? `<div class="rt-map-evo-debug-subtitle">Recent curveball rolls</div>
            <pre class="rt-map-evo-debug-memory-pre" data-debug="curveball-rolls">${escapeHtml(rollText)}</pre>` : ''}
            <p class="rt-map-evo-debug-lead">This is the site ledger as stored. Closed events are what compression measures; DIGEST rows are compressor output; currently open threads stay verbatim.</p>
            <div class="rt-map-evo-debug-memory-grid">
                <section>
                    <div class="rt-map-evo-debug-subtitle">Causal threads (stored JSON)</div>
                    <pre class="rt-map-evo-debug-memory-pre" data-debug="threads-json">${escapeHtml(threadJson)}</pre>
                </section>
                <section>
                    <div class="rt-map-evo-debug-subtitle">Evolution backlog (stored JSON)</div>
                    <pre class="rt-map-evo-debug-memory-pre" data-debug="backlog-json">${escapeHtml(backlogJson)}</pre>
                </section>
            </div>
            <div class="rt-map-evo-debug-subtitle">Causal threads as Evolution reads them</div>
            <pre class="rt-map-evo-debug-memory-pre" data-debug="threads-text">${escapeHtml(threadText)}</pre>
            <div class="rt-map-evo-debug-subtitle">Backlog as Evolution reads it</div>
            <pre class="rt-map-evo-debug-memory-pre" data-debug="backlog-text">${escapeHtml(backlogText)}</pre>
        </section>
    `;
}

const THREAD_FILTERS = [
    { id: 'all', label: 'All statuses' },
    { id: 'open', label: 'Open' },
    { id: 'closed', label: 'Closed' },
];

function threadSubjectOptions(threads, selectedSubject) {
    const subjects = new Map();
    for (const entry of threads?.entries || []) {
        if (entry.subjectId) subjects.set(entry.subjectId, entry.status);
    }
    if (selectedSubject && !subjects.has(selectedSubject)) subjects.set(selectedSubject, '');
    const options = [...subjects].sort(([a], [b]) => a.localeCompare(b)).map(([id, status]) => ({
        id,
        label: status ? `${id} · ${status.toUpperCase()}` : id,
    }));
    return optionList([{ id: '', label: 'All thread subjects' }, ...options], selectedSubject);
}

function threadBadge(entry, earlier = false) {
    if (entry.compressed) return '<span class="rt-map-evo-debug-compressed">DIGEST</span>';
    const kind = earlier ? 'earlier' : (entry.status || 'open');
    return `<span class="rt-map-evo-debug-${escapeHtml(kind)}">${escapeHtml(kind.toUpperCase())}</span>`;
}

function renderThreads(threads, siteRoot, subject, filter) {
    if (!subject && !threads?.entries?.length) {
        return '<div class="rt-map-evo-debug-empty">No causal threads retained for this site.</div>';
    }
    // The open list references the latest open entries in the same site ledger.
    const open = new Set(threads?.open || []);
    const entries = (threads?.entries || []).filter(entry => {
        if (subject && entry.subjectId !== subject) return false;
        if (filter === 'open') return open.has(entry);
        if (filter === 'closed') return entry.compressed || entry.status === 'resolved' || entry.status === 'transformed';
        return true;
    });
    if (!subject) entries.reverse();

    const rows = entries.map(entry => {
        const earlier = entry.status === 'open' && !open.has(entry);
        const follow = !subject && entry.subjectId
            ? ` <button type="button" class="menu_button rt-map-evo-debug-follow" data-debug-thread-subject="${escapeHtml(entry.subjectId)}" aria-label="Follow thread for ${escapeHtml(entry.subjectId)}">Follow</button>`
            : '';
        const text = entry.compressed
            ? escapeHtml(stripEvolutionDigestSitePrefix(entry.summary, siteRoot))
            : `${entry.subjectId ? `<code>${escapeHtml(entry.subjectId)}</code> ` : ''}${entry.actor ? `by ${escapeHtml(entry.actor)} · ` : ''}${escapeHtml(entry.cause)}`;
        return `<li>${threadBadge(entry, earlier)} ${text} <time>${escapeHtml(entry.at)}</time>${follow}</li>`;
    }).join('');
    const note = subject && (threads?.entries || []).some(entry => entry.compressed)
        ? '<p class="rt-map-evo-debug-empty">Site digests may contain older events from this thread. Browse them under All thread subjects.</p>'
        : '';
    return rows
        ? `<ul class="rt-map-evo-debug-list">${rows}</ul>${note}`
        : `<div class="rt-map-evo-debug-empty">No retained events match this view.</div>${note}`;
}

function renderAssets(document, selectedId = '') {
    const assets = Array.isArray(document?.assets) ? document.assets : [];
    if (!assets.length) return '<div class="rt-map-evo-debug-empty">No assets on this map.</div>';
    return `<ul class="rt-map-evo-debug-list">${assets.map(asset => {
        const cause = asset.cause ? ` — ${escapeHtml(asset.cause)}` : '';
        const actor = asset.actor ? ` by ${escapeHtml(asset.actor)}` : '';
        const since = asset.changed_at ? ` <time>${escapeHtml(asset.changed_at)}</time>` : '';
        const count = Number.isInteger(asset.count) ? ` ×${asset.count}` : '';
        const selected = asset.id === selectedId ? ' is-selected' : '';
        return `<li class="rt-map-evo-debug-asset${selected}" data-debug-arc="${escapeHtml(asset.id)}" title="Follow this asset's arc"><code>${escapeHtml(asset.id)}</code> ${escapeHtml(asset.name)}${count} [${escapeHtml(asset.kind)} / ${escapeHtml(asset.state)} / ${escapeHtml(asset.location || '—')}]${actor}${cause}${since}</li>`;
    }).join('')}</ul>`;
}

function arcSubjectOptions(subjects, selectedId) {
    const blank = [{ id: '', label: 'Select an asset to follow' }, ...subjects.map(subject => {
        const bits = [];
        if (subject.kind) bits.push(subject.kind);
        if (subject.state) bits.push(subject.state);
        if (!subject.onMap) bits.push('off-map');
        if (subject.open) bits.push('OPEN');
        if (subject.eventCount) bits.push(`${subject.eventCount} event${subject.eventCount === 1 ? '' : 's'}`);
        const extra = bits.length ? ` — ${bits.join(' · ')}` : '';
        return { id: subject.id, label: `${subject.name} (${subject.id})${extra}` };
    })];
    return optionList(blank, selectedId);
}

function renderAssetArc(sandbox, selectedId) {
    const storedThreads = sandbox?.memory?.storedThreads || [];
    const storedBacklog = sandbox?.memory?.storedBacklog || [];
    const subjects = collectEvolutionArcSubjects(storedThreads, sandbox?.document);
    if (!subjects.length) {
        return `<section class="rt-map-evo-debug-arc" data-debug="arc">
            <div class="rt-map-evo-debug-subtitle">Asset arc</div>
            <div class="rt-map-evo-debug-empty">No assets or attributed events to follow yet.</div>
        </section>`;
    }
    const chosen = String(selectedId || '').trim();
    const arc = chosen
        ? describeEvolutionAssetArc(storedThreads, chosen, { storedBacklog, document: sandbox?.document })
        : null;
    const occupancy = arc?.asset
        ? `<code>${escapeHtml(arc.asset.id)}</code> ${escapeHtml(arc.asset.name)}${Number.isInteger(arc.asset.count) ? ` ×${arc.asset.count}` : ''} [${escapeHtml(arc.asset.kind)} / ${escapeHtml(arc.asset.state)} / ${escapeHtml(arc.asset.location || '—')}]${arc.open ? ' · <span class="rt-map-evo-debug-open">OPEN</span>' : ''}`
        : chosen
            ? `<code>${escapeHtml(chosen)}</code> is not on the current map.${arc?.open ? ' Thread is still <span class="rt-map-evo-debug-open">OPEN</span>.' : ''}`
            : 'Pick an asset from the list or the dropdown. Only that subject’s events are shown, including when it acted on someone else and DIGEST mentions after compression.';
    const events = (arc?.events || []).map(entry => {
        const role = entry.role === 'actor' ? 'acted' : entry.role === 'digest' ? 'mentioned' : 'subject';
        return `<li>
            <time>${escapeHtml(entry.at)}</time>
            ${threadBadge(entry)}
            <span class="rt-map-evo-debug-arc-role">${escapeHtml(role)}</span>
            ${escapeHtml(stripEvolutionDigestSitePrefix(entry.summary, sandbox?.siteRoot))}
        </li>`;
    }).join('');
    const backlog = (arc?.backlogHits || []).map(entry => (
        `<li><time>${escapeHtml(entry.at)}</time> <span class="rt-map-evo-debug-transformed">BACKLOG</span> ${escapeHtml(stripEvolutionDigestSitePrefix(entry.summary, sandbox?.siteRoot))}</li>`
    )).join('');
    const empty = chosen && !events && !backlog
        ? '<div class="rt-map-evo-debug-empty">No stored events mention this asset yet.</div>'
        : '';
    return `<section class="rt-map-evo-debug-arc" data-debug="arc">
        <div class="rt-map-evo-debug-subtitle">Asset arc</div>
        <p class="rt-map-evo-debug-lead">Follow one asset through occupancy changes. Click an asset on the right, or choose it here.</p>
        <label class="rt-map-evo-debug-site">Follow
            <select data-debug="arc-subject">${arcSubjectOptions(subjects, chosen)}</select>
        </label>
        <div class="rt-map-evo-debug-arc-now">${occupancy}</div>
        ${events ? `<ol class="rt-map-evo-debug-arc-list">${events}</ol>` : ''}
        ${backlog ? `<div class="rt-map-evo-debug-subtitle">Matching Evolution backlog</div><ul class="rt-map-evo-debug-list">${backlog}</ul>` : ''}
        ${empty}
    </section>`;
}

function areaOptions(document) {
    return (document?.areas || []).map(area => ({ id: area.id, label: `${area.name} (${area.id})` }));
}

function assetOptions(document) {
    return (document?.assets || []).map(asset => ({ id: asset.id, label: `${asset.name} [${asset.state}]` }));
}

/**
 * Open the World Evolution sandbox for simulation and balancing.
 * @param {{ siteId?: string }} [options]
 */
export async function openMapEvolutionTestingGround({ siteId = '' } = {}) {
    const identity = getChatIdentity(), signal = getChatViewSignal();
    const detached = () => signal.aborted || getChatIdentity().chatId !== identity.chatId;
    const popup = document.createElement('div');
    popup.className = 'rt-map-evo-debug';
    let sandbox = await describeEvolutionSandbox(siteId);
    if (detached()) return;
    const configuration = readStateComponent('global-config', { fields: ['mapEvolutionIntervalHours'] }).value;
    let selectedArcId = '';
    let selectedThreadSubject = '';
    let threadFilter = 'all';
    let reloadSequence = 0;
    let statusText = '';
    let runningEvolution = false;
    let stoppingEvolution = false;

    const paint = () => {
        const areas = areaOptions(sandbox.document);
        const assets = assetOptions(sandbox.document);
        const sites = sandbox.sites.map(site => ({
            id: site.entryId,
            label: `${site.siteRoot}${site.current ? ' (current)' : ''}`,
        }));
        const undoPass = sandbox.history?.find(row => !row.undone);
        const hint = evolutionAttentionHint(sandbox.backlog, sandbox.threads);
        const redoPass = [...(sandbox.history || [])].reverse().find(row => row.undone);
        popup.innerHTML = `
            <div class="rt-map-evo-debug-title"><i class="fa-solid fa-flask"></i> World Evolution Sandbox</div>
            <div class="rt-map-studio rt-studio-bar"><button type="button" data-debug-action="simulation">
                <i class="fa-solid fa-hourglass-half" aria-hidden="true"></i> World Simulation
            </button></div>
            <p class="rt-map-evo-debug-lead">Advance time, spawn or kill entities with causes, and run Evolution without playing through the campaign. Changes write to this chat's maps and [TIME] block. Undo reverses only the fields and maps changed by the last pass; Redo restores its saved result without another model call. Up to five passes are kept, including across reloads. Conflicting later edits are never overwritten.</p>
            <label class="rt-map-evo-debug-site">Site
                <select data-debug="site">${optionList(sites, sandbox.siteId)}</select>
            </label>
            <div class="rt-map-evo-debug-stats">
                <div class="rt-map-evo-debug-stat">
                    <span>In-world time</span>
                    <strong data-debug="time">${escapeHtml(sandbox.timeLabel || 'Unknown')}</strong>
                </div>
                <div class="rt-map-evo-debug-stat">
                    <span>Last evolved</span>
                    <strong>${escapeHtml(sandbox.lastEvolved || 'Never')}</strong>
                </div>
                <div class="rt-map-evo-debug-stat">
                    <span>Elapsed</span>
                    <strong>${escapeHtml(sandbox.timeWindow?.elapsed || 'Unknown')}</strong>
                </div>
            </div>
            ${renderMemoryBar(sandbox.memory)}
            <div class="rt-map-evo-debug-row">
                <input type="text" data-debug="set-time" class="text_pole" placeholder="Set time, e.g. Day 3, 08:00" value="${escapeHtml(currentCampaignTimeLabel())}">
                <button type="button" class="menu_button" data-debug-action="set-time">Set time</button>
                <input type="number" data-debug="hours" class="text_pole" min="1" max="168" value="${escapeHtml(String(configuration.mapEvolutionIntervalHours ?? 5))}" title="Hours to advance">
                <button type="button" class="menu_button" data-debug-action="advance-hours">Advance hours</button>
                <button type="button" class="menu_button" data-debug-action="advance-day">+1 day</button>
            </div>
            <div class="rt-map-evo-debug-row">
                <button type="button" class="menu_button" data-debug-action="evolve"><i class="fa-solid fa-wand-magic-sparkles"></i> Evolve this map now</button>
                <input type="number" data-debug="ticks" class="text_pole" min="1" max="20" value="3" title="How many simulate ticks">
                <button type="button" class="menu_button" data-debug-action="simulate"><i class="fa-solid fa-forward"></i> Simulate ticks</button>
                <button type="button" class="menu_button" data-debug-action="stop-evolution"><i class="fa-solid fa-stop"></i> Stop Evolution</button>
                <button type="button" class="menu_button" data-debug-action="undo-pass" title="Reverse only the affected fields and map sections in the last pass." ${!undoPass ? 'disabled' : ''}><i class="fa-solid fa-rotate-left"></i> Undo last pass</button>
                <button type="button" class="menu_button" data-debug-action="redo-pass" title="Restore the saved result without a model request." ${!redoPass ? 'disabled' : ''}><i class="fa-solid fa-rotate-right"></i> Redo last pass</button>
                <button type="button" class="menu_button" data-debug-action="clear-history" title="Clears backlog and causal threads for this site. Does not change the map, [TIME], or Last Evolved."><i class="fa-solid fa-eraser"></i> Clear evolution history</button>
            </div>
            <div class="rt-map-evo-debug-status" data-debug="status" role="status">${escapeHtml(statusText)}</div>
            <details class="rt-map-evo-debug-form" open>
                <summary>Create entity</summary>
                <div class="rt-map-evo-debug-form-grid">
                    <input type="text" data-debug="add-name" class="text_pole" placeholder="Name">
                    <select data-debug="add-kind">${optionList(MAP_ASSET_KINDS, 'CREATURE')}</select>
                    <select data-debug="add-location">${optionList(areas)}</select>
                    <input type="number" data-debug="add-count" class="text_pole" min="1" max="99" placeholder="Count (packs: 2–99)">
                    <input type="text" data-debug="add-faction" class="text_pole" placeholder="Faction (optional)">
                    <input type="text" data-debug="add-cause" class="text_pole" placeholder="Cause (required)">
                    <input type="text" data-debug="add-actor" class="text_pole" placeholder="Actor (optional)">
                </div>
                <div class="rt-map-evo-debug-row">
                    <button type="button" class="menu_button" data-debug-action="add">Add to map</button>
                </div>
            </details>
            <details class="rt-map-evo-debug-form" open>
                <summary>Kill / change entity</summary>
                <div class="rt-map-evo-debug-form-grid">
                    <select data-debug="set-asset">${optionList(assets)}</select>
                    <select data-debug="set-state">${optionList(['DESTROYED', 'DEAD', 'DEACTIVATED', 'DAMAGED', 'FLEEING', 'LEFT', 'ACTIVE', 'ALERT'], 'DESTROYED')}</select>
                    <input type="number" data-debug="set-count" class="text_pole" min="1" max="99" placeholder="Count (attrition)">
                    <input type="text" data-debug="set-actor" class="text_pole" placeholder='Actor: party, asset id, or "salt-road-delvers"'>
                    <input type="text" data-debug="set-cause" class="text_pole" placeholder="Cause, e.g. Killed by the party">
                </div>
                <div class="rt-map-evo-debug-row">
                    <button type="button" class="menu_button" data-debug-action="set">Apply change</button>
                </div>
            </details>
            <div class="rt-map-evo-debug-columns">
                <section>
                    <div class="rt-map-evo-debug-subtitle">Causal threads</div>
                    <div class="rt-map-evo-debug-thread-controls">
                        <label class="rt-map-evo-debug-site">Follow thread
                            <select data-debug="thread-subject">${threadSubjectOptions(sandbox.threads, selectedThreadSubject)}</select>
                        </label>
                        <label class="rt-map-evo-debug-site">Status
                            <select data-debug="thread-filter">${optionList(THREAD_FILTERS, threadFilter)}</select>
                        </label>
                    </div>
                    <div class="rt-map-evo-debug-pane" data-debug="threads">${renderThreads(sandbox.threads, sandbox.siteRoot, selectedThreadSubject, threadFilter)}</div>
                </section>
                <section>
                    <div class="rt-map-evo-debug-subtitle">Assets</div>
                    <div class="rt-map-evo-debug-pane" data-debug="assets">${renderAssets(sandbox.document, selectedArcId)}</div>
                </section>
            </div>
            ${renderAssetArc(sandbox, selectedArcId)}
            ${hint ? `<div class="rt-map-evo-debug-subtitle">Next autonomous pass</div>
                <p class="rt-map-evo-debug-lead" data-debug="attention-hint">${escapeHtml(hint)}</p>` : ''}
            ${renderMemoryLedger(sandbox.memory)}
        `;
        bind();
        syncEvolutionButtons();
    };

    const setStatus = (text) => {
        statusText = text || '';
        const status = popup.querySelector('[data-debug="status"]');
        if (status) status.textContent = statusText;
    };

    const syncEvolutionButtons = () => {
        popup.querySelector('[data-debug-action="evolve"]').disabled = runningEvolution || stoppingEvolution;
        popup.querySelector('[data-debug-action="simulate"]').disabled = runningEvolution || stoppingEvolution;
        popup.querySelector('[data-debug-action="stop-evolution"]').disabled = stoppingEvolution;
    };

    const runEvolution = async (run) => {
        if (runningEvolution || stoppingEvolution) return;
        runningEvolution = true;
        syncEvolutionButtons();
        try {
            await run();
        } finally {
            runningEvolution = false;
            syncEvolutionButtons();
        }
        await reload();
    };

    const reload = async (root = popup.querySelector('[data-debug="site"]')?.value || sandbox.siteId) => {
        if (detached()) return;
        const request = ++reloadSequence;
        const next = await describeEvolutionSandbox(root);
        if (detached() || request !== reloadSequence) return;
        if (next.siteId !== sandbox.siteId) {
            selectedThreadSubject = '';
            threadFilter = 'all';
        }
        sandbox = next;
        const subjects = collectEvolutionArcSubjects(sandbox?.memory?.storedThreads || [], sandbox?.document);
        if (selectedArcId && !subjects.some(subject => subject.id === selectedArcId)) selectedArcId = '';
        paint();
    };

    const detachedMessage = 'This campaign is no longer open. Close and reopen the World Evolution Sandbox.';
    const on = (selector, eventName, listener) => popup.querySelector(selector)?.addEventListener(eventName, async event => {
        if (detached()) { setStatus(detachedMessage); return; }
        try {
            await listener(event);
        } catch (error) {
            setStatus(error.message || 'World Evolution Sandbox operation failed.');
        }
    });

    const bind = () => {
        on('[data-debug-action="simulation"]', 'click', async () => {
            const { openWorldSimulation } = await import('./world-simulation.js');
            await openWorldSimulation({ siteId: sandbox.siteId });
        });
        on('[data-debug="site"]', 'change', async (event) => {
            await reload(event.target.value);
        });
        on('[data-debug="thread-subject"]', 'change', (event) => {
            followThread(event.target.value);
        });
        on('[data-debug="thread-filter"]', 'change', (event) => {
            threadFilter = event.target.value;
            paintThreads();
        });
        on('[data-debug="threads"]', 'click', (event) => {
            const button = event.target.closest('[data-debug-thread-subject]');
            if (!button) return;
            followThread(button.dataset.debugThreadSubject);
            popup.querySelector('[data-debug="thread-subject"]')?.focus();
        });
        on('[data-debug-action="set-time"]', 'click', async () => {
            const result = await setCampaignTimeLabel(popup.querySelector('[data-debug="set-time"]')?.value);
            setStatus(result.ok ? `Time set to ${result.timeLabel}.` : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug-action="advance-hours"]', 'click', async () => {
            const hours = Number(popup.querySelector('[data-debug="hours"]')?.value) || 12;
            const result = await advanceCampaignTime(hours * 60);
            setStatus(result.ok ? `Advanced to ${result.timeLabel}.` : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug-action="advance-day"]', 'click', async () => {
            const result = await advanceCampaignTime(1440);
            setStatus(result.ok ? `Advanced to ${result.timeLabel}.` : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug-action="evolve"]', 'click', () => runEvolution(async () => {
            setStatus(`Running World Evolution for ${sandbox.siteRoot}…`);
            const result = await debugRunEvolution(sandbox.siteId);
            if (result?.skipped === 'stopped') setStatus('World Evolution stopped.');
            else if (result?.skipped === 'busy') setStatus('An agent is already running.');
            else if (result?.ok && result?.applied) setStatus(`Evolution applied ${result.applied} material update(s). Undo to rewind that pass.`);
            else if (result?.ok) setStatus('Evolution ran; no material change. Undo to rewind that pass.');
            else setStatus(result?.error || 'Evolution failed.');
        }));
        on('[data-debug-action="simulate"]', 'click', () => runEvolution(async () => {
            const ticks = Number(popup.querySelector('[data-debug="ticks"]')?.value) || 3;
            const hours = Number(popup.querySelector('[data-debug="hours"]')?.value) || Number(configuration.mapEvolutionIntervalHours) || 5;
            setStatus(`Simulating ${ticks} tick(s) at ${hours}h…`);
            const result = await debugSimulateTicks({
                siteId: sandbox.siteId,
                ticks,
                hoursPerTick: hours,
                onTick: ({ index, count, timeLabel, phase }) => {
                    setStatus(`Tick ${index + 1}/${count} (${phase}) at ${timeLabel}…`);
                },
            });
            if (result.skipped === 'stopped') {
                setStatus(`Simulation stopped after ${result.ticks} of ${ticks} ticks.${result.ticks ? ' Undo to rewind the completed ticks.' : ''}`);
            } else if (!result.ok) setStatus(result.error || 'Simulation stopped.');
            else setStatus(`Simulated ${result.ticks} tick(s) of ${result.hoursPerTick}h. Undo to rewind that run.`);
        }));
        on('[data-debug-action="stop-evolution"]', 'click', async () => {
            if (stoppingEvolution) return;
            const wasRunning = runningEvolution;
            stoppingEvolution = true;
            syncEvolutionButtons();
            setStatus('Stopping World Evolution…');
            try {
                const result = await debugStopEvolution();
                if (wasRunning && (!runningEvolution || result.stopped)) return;
                if (result.stopped) {
                    setStatus('World Evolution stopped.');
                    await reload();
                } else {
                    setStatus(result.requested ? 'Stop requested. Waiting for the current pass.' : 'No World Evolution pass is running.');
                }
            } finally {
                stoppingEvolution = false;
                syncEvolutionButtons();
            }
        });
        on('[data-debug-action="undo-pass"]', 'click', async () => {
            setStatus('Undoing the affected fields and maps…');
            const result = await debugUndoLastEvolutionPass();
            if (result?.skipped === 'busy') setStatus('An agent is already running.');
            else if (result.ok) {
                setStatus('Pass undone. Redo will restore its saved result.');
            } else setStatus(result.error || 'Undo failed.');
            await reload();
        });
        on('[data-debug-action="redo-pass"]', 'click', async () => {
            setStatus('Restoring the saved pass result…');
            const result = await debugRedoLastEvolutionPass();
            if (result?.skipped === 'busy') setStatus('An agent is already running.');
            else if (result?.ok) setStatus('Saved pass result restored.');
            else setStatus(result?.error || 'Redo failed.');
            await reload();
        });
        on('[data-debug-action="clear-history"]', 'click', async () => {
            const root = sandbox.siteRoot;
            const confirmed = window.confirm(`Clear evolution backlog and causal threads for "${root}"?\n\nThe map occupancy, [TIME], and Last Evolved clock stay as they are. This only removes prompt history so a later Evolution pass is not biased by ticks from a previous prompt.`);
            if (!confirmed) return;
            const result = await debugClearEvolutionHistory(sandbox.siteId);
            setStatus(result.ok ? `Cleared evolution history for ${root}.` : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug-action="add"]', 'click', async () => {
            const result = await debugAddAsset({
                siteId: sandbox.siteId,
                name: popup.querySelector('[data-debug="add-name"]')?.value,
                kind: popup.querySelector('[data-debug="add-kind"]')?.value,
                location: popup.querySelector('[data-debug="add-location"]')?.value,
                count: popup.querySelector('[data-debug="add-count"]')?.value,
                faction: popup.querySelector('[data-debug="add-faction"]')?.value,
                cause: popup.querySelector('[data-debug="add-cause"]')?.value,
                actor: popup.querySelector('[data-debug="add-actor"]')?.value,
            });
            setStatus(result.ok ? 'Entity added.' : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug-action="set"]', 'click', async () => {
            const result = await debugSetAsset({
                siteId: sandbox.siteId,
                assetId: popup.querySelector('[data-debug="set-asset"]')?.value,
                state: popup.querySelector('[data-debug="set-state"]')?.value,
                count: popup.querySelector('[data-debug="set-count"]')?.value,
                actor: popup.querySelector('[data-debug="set-actor"]')?.value,
                cause: popup.querySelector('[data-debug="set-cause"]')?.value,
            });
            setStatus(result.ok ? 'Entity updated.' : result.error);
            if (result.ok) await reload();
        });
        on('[data-debug="arc-subject"]', 'change', (event) => {
            selectedArcId = String(event.target.value || '').trim();
            paintArc();
        });
        popup.querySelectorAll('[data-debug-arc]').forEach(node => {
            node.addEventListener('click', () => {
                selectedArcId = String(node.getAttribute('data-debug-arc') || '').trim();
                paintArc();
            });
        });
    };

    const paintThreads = () => {
        const host = popup.querySelector('[data-debug="threads"]');
        if (host) host.innerHTML = renderThreads(sandbox.threads, sandbox.siteRoot, selectedThreadSubject, threadFilter);
    };

    const followThread = (subject) => {
        selectedThreadSubject = subject;
        threadFilter = 'all';
        popup.querySelector('[data-debug="thread-subject"]').value = subject;
        popup.querySelector('[data-debug="thread-filter"]').value = threadFilter;
        paintThreads();
    };

    const paintArc = () => {
        const host = popup.querySelector('[data-debug="arc"]');
        if (host) host.outerHTML = renderAssetArc(sandbox, selectedArcId);
        popup.querySelectorAll('[data-debug-arc]').forEach(node => {
            node.classList.toggle('is-selected', node.getAttribute('data-debug-arc') === selectedArcId);
        });
        on('[data-debug="arc-subject"]', 'change', (event) => {
            selectedArcId = String(event.target.value || '').trim();
            paintArc();
        });
    };

    paint();
    const onDetach = () => setStatus(detachedMessage);
    signal.addEventListener('abort', onDetach, { once: true });
    try {
        await callGenericPopup(popup, POPUP_TYPE.TEXT, '', {
            okButton: 'Close', cancelButton: false, wide: true, large: true,
            allowVerticalScrolling: true,
            leftAlign: true,
        });
    } finally {
        signal.removeEventListener('abort', onDetach);
    }
}
