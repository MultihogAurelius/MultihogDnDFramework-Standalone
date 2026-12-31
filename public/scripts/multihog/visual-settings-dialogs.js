import { callGenericPopup, POPUP_TYPE } from '../popup.js';
import { readVisualState } from './visual-state.js';
import { captureImageContext, capturePortraitReferenceEditor, imageGenToast, generateNpcPortraitPrompt, generatePortraitPrompt, generatePortraitDirect, showPortraitPromptPopup, normalizeLocationPath, captureLocationReferenceEditor, resolveLocationImageWithMeta, scaleImageToLandscape, generateLocationImagePrompt } from '../extensions/multihog/portraits.js';
import { getChatCampaignSignal, getChatViewSignal, getChatIdentity, waitForLoadedChat } from '../chat-state-client.js';
import { createMemoActorRename, showMemoActorRename } from './memo-actor-rename.js';
import { lookupCustomPortraitSrc } from '../extensions/multihog/portrait-storage.js';
import { escapeHtml } from '../extensions/multihog/memo-processor.js';
import { refreshCampaignRecordsView } from '../extensions/multihog/src/ui/panel/campaign-records-controller.js';
import { fileToDataUrl } from './image-file.js';
import { reviewRetainedImage } from './retained-image-review.js';
import { refreshRenderedView } from './tracker-view.js';
import { resolveImageSubjectContext } from './visual-subject-client.js';
import { captureVisualScan } from './visual-catalog.js';
import { enqueueCampaignVisualWork, getCampaignVisualQueueDepth, runWithVisualConflictRetry } from './visual-generation-queue.js';
import { refreshDatabaseCampaign } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { importRemoteImageUrl } from '../extensions/multihog/npc-library.js';

export async function showPortraitSettingsMenu(entityName, onRefresh, npcContent = null, options = {}) {
    const refresh = onRefresh || refreshRenderedView;
    const s = readVisualState();
    let imageContext = captureImageContext();
    const imageViewSignal = getChatViewSignal();
    const portraitSelector = options.entryId ? { kind: 'npc', entryId: options.entryId }
        : options.actorId ? { kind: 'actor', actorId: options.actorId }
            : options.kind === 'player' ? { kind: 'player' } : { kind: 'character', label: entityName };
    const referenceEditor = typeof options.applyPortrait === 'function' ? null : capturePortraitReferenceEditor(entityName, portraitSelector);
    const actorRename = options.actorId ? createMemoActorRename(options.actorId) : null;
    const currentSrc = String(options.currentSrc || lookupCustomPortraitSrc(s, entityName, undefined, options.entryId ?? null, options.actorId ?? null, options.kind) || '');
    const safeCurrentSrc = escapeHtml(currentSrc);
    const zoomWrapperId = `rt-portrait-zoom-wrap-${Date.now()}`;
    const zoomImgId     = `rt-portrait-zoom-img-${Date.now()}`;
    const zoomBadgeId   = `rt-portrait-zoom-badge-${Date.now()}`;
    const previewHtml = currentSrc
        ? `<div id="${zoomWrapperId}" style="position:relative;overflow:hidden;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,0.4);cursor:zoom-in;user-select:none;margin:0 auto 12px;line-height:0;"><img id="${zoomImgId}" src="${safeCurrentSrc}" style="position:absolute;top:0;left:0;display:block;max-width:none;max-height:none;transform-origin:0 0;will-change:transform;"/><div id="${zoomBadgeId}" style="position:absolute;bottom:8px;right:10px;background:rgba(0,0,0,0.55);color:#fff;font-size:11px;padding:2px 7px;border-radius:10px;pointer-events:none;opacity:0;transition:opacity 0.3s;">100%</div></div>`
        : `<div style="text-align:center;opacity:0.5;margin-bottom:10px;">No portrait set</div>`;
    const inputId = `rt-portrait-url-${Date.now()}`;
    const fileId = `rt-portrait-file-${Date.now()}`;
    const browseBtnId = `rt-portrait-browse-${Date.now()}`;
    const popupContent = `<div style="padding:10px;box-sizing:border-box;width:100%;">
            <b style="display:block;margin-bottom:8px;">Set Portrait — ${escapeHtml(entityName)}</b>
            ${previewHtml}
            <label style="display:block;margin-bottom:4px;font-size:0.85em;opacity:0.8;">Image URL (https://…)</label>
            <div style="display:flex;gap:6px;align-items:center;">
                <input id="${inputId}" type="text" class="text_pole" placeholder="Paste an image URL…" value="${currentSrc.startsWith('http') ? safeCurrentSrc : ''}" style="flex:1;box-sizing:border-box;"/>
                <button id="${browseBtnId}" class="menu_button" style="white-space:nowrap;flex-shrink:0;">Browse…</button>
            </div>
            <input id="${fileId}" type="file" accept="image/*" style="display:none"/>
            <div style="font-size:0.78em;opacity:0.55;margin-top:5px;">Or drag &amp; drop onto the portrait box / paste (Ctrl+V) anywhere on this screen.</div>
        </div>`;
    const popupOpts = {
        okButton: 'Apply', cancelButton: 'Cancel', wide: !!currentSrc,
        customButtons: [
            { text: '🤖 AI Generate', result: 4, classes: ['menu_button'] },
        ],
    };
    if (currentSrc) {
        popupOpts.customButtons.push({ text: '✂️ Crop Existing', result: 5, classes: ['menu_button'] });
        popupOpts.customButtons.push({ text: '🗑 Clear Portrait', result: 2, classes: ['menu_button'] });
    }
    if (actorRename) popupOpts.customButtons.push({ text: 'Rename actor…', result: 7, classes: ['menu_button'] });
    if (!currentSrc && referenceEditor?.retainedImages.length) {
        popupOpts.customButtons.push({ text: 'Attach retained image…', result: 6, classes: ['menu_button'] });
    }

    const persistPortrait = typeof options.applyPortrait === 'function'
        ? options.applyPortrait
        : (src) => referenceEditor.apply(src);
    const localApply = async (src) => {
        if (imageViewSignal.aborted || getChatIdentity().chatId !== imageContext.chatId
            || (!referenceEditor && getChatIdentity().revision !== imageContext.expectedChatRevision)) throw new Error('Reopen the original campaign before applying this image.');
        await persistPortrait(src);
        refresh();
        if (typeof options.applyPortrait !== 'function') {
            void refreshCampaignRecordsView().catch(() => { });
        }
    };

    let capturedUrl = currentSrc.startsWith('http') ? currentSrc : '';
    let capturedRawUrl = '';
    let cleanupPortraitZoom = () => {};

    const popupPasteHandler = async (ev) => {
        const file = ev.clipboardData?.files?.[0];
        if (file && file.type.startsWith('image/')) {
            ev.preventDefault();
            ev.stopPropagation();
            try {
                capturedRawUrl = await fileToDataUrl(file);
                capturedUrl = '';
                const urlInput = /** @type {HTMLInputElement|null} */ (document.getElementById(inputId));
                if (urlInput) urlInput.value = '(image pasted — click Apply to crop ✔)';
            } catch (err) {
                console.error(err);
                toastr['warning']('Could not read image from clipboard.', 'RPG Tracker');
            }
        }
    };

    setTimeout(() => {
        const fileInput = /** @type {HTMLInputElement|null} */ (document.getElementById(fileId));
        const browseBtn = document.getElementById(browseBtnId);
        const urlInput = /** @type {HTMLInputElement|null} */ (document.getElementById(inputId));

        if (urlInput) {
            urlInput.addEventListener('input', () => {
                capturedUrl = urlInput.value.trim();
                capturedRawUrl = '';
            });
        }

        if (browseBtn && fileInput) {
            browseBtn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                fileInput.click();
            });
            fileInput.addEventListener('change', async () => {
                const file = fileInput.files?.[0];
                if (!file) return;
                try {
                    capturedRawUrl = await fileToDataUrl(file);
                    capturedUrl = '';
                    if (urlInput) urlInput.value = '(file selected — click Apply to crop ✔)';
                } catch (err) {
                    console.error(err);
                    toastr['warning']('Could not read image file.', 'RPG Tracker');
                }
            });
        }

        document.addEventListener('paste', popupPasteHandler);

        // ── Zoom & Pan for portrait preview ──────────────────────────────────
        if (currentSrc) {
            const wrap  = document.getElementById(zoomWrapperId);
            const img   = document.getElementById(zoomImgId);
            const badge = document.getElementById(zoomBadgeId);
            if (wrap && img && badge) {
                // panX/panY = image top-left position in wrapper coords.
                // At scale=1 with no pan, image is at (0,0) and wrapper is sized to match.
                let scale    = 1;
                let panX     = 0;
                let panY     = 0;
                let natW     = 0;   // image display width at scale=1
                let natH     = 0;   // image display height at scale=1
                let isDragging  = false;
                let didDrag     = false;
                let dragStartX  = 0, dragStartY  = 0;
                let dragStartPX = 0, dragStartPY = 0;
                let badgeTimer  = null;
                let maxW = 800; // will be set in initView
                let maxH = 600; // will be set in initView
                const MIN_SCALE = 1;
                const MAX_SCALE = 8;

                /** Apply the current transform and cursor style. */
                function applyTransform(animated) {
                    img.style.transition = animated ? 'transform 0.22s ease' : 'none';
                    img.style.transform  = `translate(${panX}px,${panY}px) scale(${scale})`;
                    wrap.style.cursor    = scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'zoom-in';
                }

                function showBadge() {
                    badge.textContent  = Math.round(scale * 100) + '%';
                    badge.style.opacity = '1';
                    clearTimeout(badgeTimer);
                    badgeTimer = setTimeout(() => { badge.style.opacity = '0'; }, 1400);
                }

                /**
                 * Clamp panX/panY so:
                 * - if the scaled image is wider/taller than the wrapper: keep it filling the wrapper
                 *   (pan range = 0 .. wrapSize - scaledSize, i.e. the full image is reachable)
                 * - if smaller: center it
                 */
                function clampPan(newPX, newPY, wrapW, wrapH) {
                    const scaledW = natW * scale;
                    const scaledH = natH * scale;
                    wrapW = wrapW ?? wrap.offsetWidth;
                    wrapH = wrapH ?? wrap.offsetHeight;
                    let x = newPX, y = newPY;
                    if (scaledW >= wrapW) {
                        x = Math.min(0, Math.max(wrapW - scaledW, x));
                    } else {
                        x = (wrapW - scaledW) / 2;
                    }
                    if (scaledH >= wrapH) {
                        y = Math.min(0, Math.max(wrapH - scaledH, y));
                    } else {
                        y = (wrapH - scaledH) / 2;
                    }
                    return [x, y];
                }

                /**
                 * Zoom to newScale keeping the wrapper-space point (cx, cy) fixed.
                 * Also resizes the wrapper to match the zoom up to maxW/maxH, 
                 * and compensates for the popup re-centering layout shift.
                 */
                function zoomAt(cx, cy, newScale) {
                    const oldW = wrap.offsetWidth;
                    const oldH = wrap.offsetHeight;
                    
                    newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, newScale));
                    const sf = newScale / scale;
                    scale    = newScale;
                    
                    const newW = Math.min(maxW, Math.round(natW * scale));
                    const newH = Math.min(maxH, Math.round(natH * scale));
                    wrap.style.width  = newW + 'px';
                    wrap.style.height = newH + 'px';
                    
                    // The popup is centered, so expanding it shifts its top-left corner
                    const shiftX = (newW - oldW) / 2;
                    const shiftY = (newH - oldH) / 2;
                    
                    // Compensate the anchor point and current pan for the coordinate system shift
                    const adjCx = cx + shiftX;
                    const adjCy = cy + shiftY;
                    const adjPanX = panX + shiftX;
                    const adjPanY = panY + shiftY;
                    
                    [panX, panY] = clampPan(
                        adjCx - sf * (adjCx - adjPanX),
                        adjCy - sf * (adjCy - adjPanY),
                        newW, newH
                    );
                    
                    if (scale <= MIN_SCALE) { panX = 0; panY = 0; }
                }

                function resetZoom(animated) {
                    scale = 1; panX = 0; panY = 0;
                    wrap.style.width  = natW + 'px';
                    wrap.style.height = natH + 'px';
                    applyTransform(animated);
                    showBadge();
                }

                /** Size the wrapper and image to the constrained display dimensions, then init pan. */
                function initView() {
                    if (!img.naturalWidth) return;
                    const parentW = wrap.parentElement ? wrap.parentElement.offsetWidth - 20 : window.innerWidth * 0.85;
                    maxW = Math.min(window.innerWidth * 0.85, parentW);
                    maxH = window.innerHeight * 0.80;
                    const ratio   = img.naturalWidth / img.naturalHeight;
                    let dispW     = img.naturalWidth;
                    let dispH     = img.naturalHeight;
                    if (dispW > maxW) { dispW = maxW; dispH = dispW / ratio; }
                    if (dispH > maxH) { dispH = maxH; dispW = dispH * ratio; }
                    natW = Math.round(dispW);
                    natH = Math.round(dispH);
                    // Lock the image's pixel size so transforms don't fight CSS constraints
                    img.style.width  = natW + 'px';
                    img.style.height = natH + 'px';
                    // Size the wrapper to exactly match — panX=0,panY=0 means image fills wrapper
                    wrap.style.width  = natW + 'px';
                    wrap.style.height = natH + 'px';
                    panX = 0; panY = 0;
                    applyTransform(false);
                }

                img.addEventListener('load', initView);
                if (img.complete && img.naturalWidth) initView();

                // ── Scroll to zoom, cursor-anchored ──
                wrap.addEventListener('wheel', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const rect = wrap.getBoundingClientRect();
                    const cx   = ev.clientX - rect.left;
                    const cy   = ev.clientY - rect.top;
                    zoomAt(cx, cy, scale * (ev.deltaY > 0 ? 0.88 : 1.12));
                    applyTransform(false);
                    showBadge();
                }, { passive: false });

                // ── Click to zoom in at cursor, or reset if already zoomed ──
                wrap.addEventListener('click', (ev) => {
                    if (didDrag) { didDrag = false; return; }
                    const rect = wrap.getBoundingClientRect();
                    const cx   = ev.clientX - rect.left;
                    const cy   = ev.clientY - rect.top;
                    if (scale <= MIN_SCALE) {
                        zoomAt(cx, cy, 2.5);
                        applyTransform(true);
                    } else {
                        resetZoom(true);
                    }
                    showBadge();
                });

                // ── Double-click to reset ──
                wrap.addEventListener('dblclick', (ev) => {
                    ev.stopPropagation();
                    resetZoom(true);
                });

                // ── Drag to pan ──
                wrap.addEventListener('mousedown', (ev) => {
                    if (scale <= 1) return;
                    isDragging   = true;
                    didDrag      = false;
                    dragStartX   = ev.clientX;
                    dragStartY   = ev.clientY;
                    dragStartPX  = panX;
                    dragStartPY  = panY;
                    applyTransform(false);
                    ev.preventDefault();
                });

                const onMouseMove = (ev) => {
                    if (!isDragging) return;
                    const dx = ev.clientX - dragStartX;
                    const dy = ev.clientY - dragStartY;
                    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didDrag = true;
                    [panX, panY] = clampPan(dragStartPX + dx, dragStartPY + dy);
                    applyTransform(false);
                };

                const onMouseUp = () => {
                    if (!isDragging) return;
                    isDragging = false;
                    applyTransform(false);
                };

                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup',   onMouseUp);

                // ── Pinch-to-zoom (touch) ──
                let lastPinchDist = null;
                wrap.addEventListener('touchstart', (ev) => {
                    if (ev.touches.length === 2) {
                        const dx = ev.touches[0].clientX - ev.touches[1].clientX;
                        const dy = ev.touches[0].clientY - ev.touches[1].clientY;
                        lastPinchDist = Math.hypot(dx, dy);
                    }
                }, { passive: true });

                wrap.addEventListener('touchmove', (ev) => {
                    if (ev.touches.length === 2 && lastPinchDist !== null) {
                        ev.preventDefault();
                        const dx   = ev.touches[0].clientX - ev.touches[1].clientX;
                        const dy   = ev.touches[0].clientY - ev.touches[1].clientY;
                        const dist = Math.hypot(dx, dy);
                        const rect  = wrap.getBoundingClientRect();
                        const midX  = (ev.touches[0].clientX + ev.touches[1].clientX) / 2 - rect.left;
                        const midY  = (ev.touches[0].clientY + ev.touches[1].clientY) / 2 - rect.top;
                        zoomAt(midX, midY, scale * (dist / lastPinchDist));
                        applyTransform(false);
                        showBadge();
                        lastPinchDist = dist;
                    }
                }, { passive: false });

                wrap.addEventListener('touchend', () => { lastPinchDist = null; }, { passive: true });

                // ── Cleanup when popup is dismissed ──
                cleanupPortraitZoom = () => {
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup',   onMouseUp);
                    clearTimeout(badgeTimer);
                };
            }
        }
        // ─────────────────────────────────────────────────────────────────────
    }, 0);

    const result = await callGenericPopup(popupContent, POPUP_TYPE.CONFIRM, '', popupOpts);
    cleanupPortraitZoom();

    document.removeEventListener('paste', popupPasteHandler);

    if (result === 7) {
        try { await showMemoActorRename(actorRename, refresh); }
        catch (error) { toastr['error'](error.message, 'Multihog'); }
    } else if (result === 6) {
        try { await reviewRetainedImage(referenceEditor, { callGenericPopup, POPUP_TYPE }, refresh); }
        catch (error) { toastr['error']('Retained image was not attached: ' + error.message, 'Multihog'); }
    } else if (result === 2) {
        await localApply(null);
    } else if (result === 5) {
        try {
            const cropped = await callGenericPopup(
                'Set the crop position of the portrait',
                POPUP_TYPE.CROP,
                '',
                { cropImage: currentSrc, cropAspect: 1 }
            );
            if (cropped) {
                await localApply(cropped);
            }
        } catch (err) {
            console.error(err);
            toastr['warning']('Could not crop existing image.', 'RPG Tracker');
        }
    } else if (result === 4) {
        try {
            const skipPromptDialog = readVisualState().portraitSkipPromptDialog;
            const useNpcPrompt = options.kind !== 'player' && npcContent !== null;
            if (referenceEditor) {
                const chatId = imageContext.chatId;
                const assertScanCurrent = captureVisualScan();
                const assertCampaignCurrent = () => {
                    assertScanCurrent?.();
                    if (imageViewSignal.aborted || !chatId || getChatIdentity().chatId !== chatId) {
                        throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'CAMPAIGN_CHANGED' });
                    }
                };
                const refreshCampaign = () => refreshDatabaseCampaign(chatId, { includeGlobal: true });
                assertCampaignCurrent();
                if (skipPromptDialog) {
                    const campaignSignal = getChatCampaignSignal();
                    const assertBackgroundCampaignCurrent = () => {
                        const identity = getChatIdentity();
                        if (campaignSignal.aborted || !chatId
                            || (identity.state !== 'loaded' && identity.state !== 'loading')
                            || identity.chatId !== chatId) {
                            throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'CAMPAIGN_CHANGED' });
                        }
                    };
                    const queuedMessage = getCampaignVisualQueueDepth(chatId) > 0
                        ? `Queued portrait generation for ${entityName}…`
                        : `Generating portrait for ${entityName} in background…`;
                    imageGenToast('info', queuedMessage, 'RPG Tracker');
                    void enqueueCampaignVisualWork(chatId, async () => {
                        try {
                            let applied = false;
                            let cachedPrompt = null;
                            await runWithVisualConflictRetry(async () => {
                                await waitForLoadedChat(chatId, campaignSignal);
                                assertBackgroundCampaignCurrent();
                                const freshContext = await resolveImageSubjectContext(portraitSelector);
                                assertBackgroundCampaignCurrent();
                                const promptKey = `${freshContext.target.subjectId}:${freshContext.target.subjectChecksum}`;
                                let aiPrompt;
                                if (cachedPrompt?.key === promptKey) {
                                    aiPrompt = cachedPrompt.prompt;
                                } else {
                                    aiPrompt = useNpcPrompt
                                        ? await generateNpcPortraitPrompt(entityName, freshContext, { signal: campaignSignal })
                                        : await generatePortraitPrompt(entityName, freshContext, { signal: campaignSignal });
                                    cachedPrompt = { key: promptKey, prompt: aiPrompt };
                                }
                                if (!aiPrompt) {
                                    toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                                    return;
                                }
                                assertBackgroundCampaignCurrent();
                                imageGenToast('info', `Generating image for ${entityName}…`, 'RPG Tracker');
                                await generatePortraitDirect(aiPrompt, entityName, { context: freshContext, background: true });
                                applied = true;
                            }, {
                                signal: campaignSignal,
                                assertCurrent: assertBackgroundCampaignCurrent,
                                refreshCampaign,
                            });
                            if (!applied) return;
                            if (!campaignSignal.aborted && getChatIdentity().chatId === chatId) {
                                refresh();
                                void refreshCampaignRecordsView().catch(() => { });
                            }
                            imageGenToast('success', `Portrait auto-generated and applied for ${entityName}!`, 'RPG Tracker');
                        } catch (err) {
                            if (err?.code === 'CAMPAIGN_CHANGED') return;
                            console.error('[RPG Tracker] AI portrait error:', err);
                            toastr.error('AI portrait generation failed: ' + (err.message || err), 'RPG Tracker');
                        }
                    }, { signal: campaignSignal });
                } else {
                    imageGenToast('info', 'Generating portrait prompt…', 'RPG Tracker');
                    const generated = await runWithVisualConflictRetry(async () => {
                        assertCampaignCurrent();
                        const freshContext = await resolveImageSubjectContext(portraitSelector);
                        assertCampaignCurrent();
                        const aiPrompt = useNpcPrompt
                            ? await generateNpcPortraitPrompt(entityName, freshContext)
                            : await generatePortraitPrompt(entityName, freshContext);
                        return { context: freshContext, prompt: aiPrompt };
                    }, {
                        signal: imageViewSignal,
                        assertCurrent: assertCampaignCurrent,
                        refreshCampaign,
                    });
                    if (generated.prompt) {
                        const applyGeneratedPortrait = (src) => enqueueCampaignVisualWork(chatId, () => runWithVisualConflictRetry(async () => {
                            assertCampaignCurrent();
                            const editor = capturePortraitReferenceEditor(entityName, portraitSelector);
                            await editor.apply(src);
                            if (!imageViewSignal.aborted && getChatIdentity().chatId === chatId) {
                                refresh();
                                void refreshCampaignRecordsView().catch(() => { });
                            }
                        }, {
                            signal: imageViewSignal,
                            assertCurrent: assertCampaignCurrent,
                            refreshCampaign,
                        }), { signal: imageViewSignal });
                        await showPortraitPromptPopup(generated.prompt, entityName, applyGeneratedPortrait, refresh, generated.context);
                    } else {
                        toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                    }
                }
            } else {
                const chatId = imageContext.chatId;
                const assertLibraryCampaign = () => {
                    if (imageViewSignal.aborted || (chatId && getChatIdentity().chatId !== chatId)) {
                        throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'CAMPAIGN_CHANGED' });
                    }
                };
                const refreshCampaign = chatId ? () => refreshDatabaseCampaign(chatId, { includeGlobal: true }) : undefined;
                if (skipPromptDialog) {
                    imageGenToast('info', `Generating portrait for ${entityName} in background…`, 'RPG Tracker');
                    const aiPrompt = await runWithVisualConflictRetry(async () => {
                        assertLibraryCampaign();
                        return useNpcPrompt
                            ? generateNpcPortraitPrompt(entityName, imageContext)
                            : generatePortraitPrompt(entityName, imageContext);
                    }, { signal: imageViewSignal, assertCurrent: assertLibraryCampaign, refreshCampaign });
                    if (!aiPrompt) {
                        toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                        return;
                    }
                    imageGenToast('info', `Generating image for ${entityName}…`, 'RPG Tracker');
                    const dataUrl = await generatePortraitDirect(aiPrompt, entityName, { context: imageContext });
                    await localApply(dataUrl);
                    imageGenToast('success', `Portrait auto-generated and applied for ${entityName}!`, 'RPG Tracker');
                } else {
                    imageGenToast('info', 'Generating portrait prompt…', 'RPG Tracker');
                    const aiPrompt = await runWithVisualConflictRetry(async () => {
                        assertLibraryCampaign();
                        return useNpcPrompt
                            ? generateNpcPortraitPrompt(entityName, imageContext)
                            : generatePortraitPrompt(entityName, imageContext);
                    }, { signal: imageViewSignal, assertCurrent: assertLibraryCampaign, refreshCampaign });
                    if (aiPrompt) {
                        await showPortraitPromptPopup(aiPrompt, entityName, localApply, refresh, imageContext);
                    } else {
                        toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                    }
                }
            }
        } catch (err) {
            if (err?.code === 'CAMPAIGN_CHANGED') return;
            console.error('[RPG Tracker] AI portrait error:', err);
            toastr.error('AI portrait generation failed: ' + (err.message || err), 'RPG Tracker');
        }
    } else if (result) {
        if (capturedRawUrl) {
            try {
                const cropped = await callGenericPopup(
                    'Set the crop position of the portrait',
                    POPUP_TYPE.CROP,
                    '',
                    { cropImage: capturedRawUrl, cropAspect: 1 }
                );
                if (cropped) {
                    await localApply(cropped);
                }
            } catch (err) {
                console.error(err);
                toastr['warning']('Could not crop image.', 'RPG Tracker');
            }
        } else if (capturedUrl && /^https?:\/\//i.test(capturedUrl)) {
            try {
                const ref = await importRemoteImageUrl(capturedUrl);
                await localApply(ref);
            } catch (err) {
                console.error(err);
                toastr.error(`Could not import image URL: ${String(err?.message || err).slice(0, 120)}`, 'RPG Tracker');
            }
        } else if (capturedUrl && capturedUrl.startsWith('data:image/')) {
            await localApply(capturedUrl);
        } else if (capturedUrl) {
            toastr['warning']('Please enter a valid https:// URL or use the Browse button.', 'RPG Tracker');
        }
    }
}

export async function showLocationImageSettingsMenu(locationPath, onRefresh, locContent = '', options = {}) {
    const refresh = onRefresh || refreshRenderedView;
    let imageContext = captureImageContext();
    const imageViewSignal = getChatViewSignal();
    const normPath = normalizeLocationPath(locationPath);
    const locationSelector = options.entryId ? { kind: 'location', entryId: options.entryId } : { kind: 'location', label: normPath };
    const referenceEditor = captureLocationReferenceEditor(normPath, options.entryId ? { kind: 'location', entryId: options.entryId } : null);
    const imageMeta = resolveLocationImageWithMeta(normPath, options.entryId ?? null);
    const currentSrc = imageMeta.src;
    const previewHtml = currentSrc
        ? `<img src="${escapeHtml(currentSrc)}" style="max-width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;display:block;margin:0 auto 10px;"/>`
        : `<div style="text-align:center;opacity:0.5;margin-bottom:10px;">No location image set</div>`;
    const inputId = `rt-loc-image-url-${Date.now()}`;
    const fileId = `rt-loc-image-file-${Date.now()}`;
    const browseBtnId = `rt-loc-image-browse-${Date.now()}`;
    const popupContent = `<div style="padding:10px;min-width:300px;">
            <b style="display:block;margin-bottom:8px;">Set Location Image</b>
            <div style="font-size:0.78em;opacity:0.65;margin-bottom:8px;">${escapeHtml(normPath)}</div>
            ${previewHtml}
            <label style="display:block;margin-bottom:4px;font-size:0.85em;opacity:0.8;">Image URL (https://…)</label>
            <div style="display:flex;gap:6px;align-items:center;">
                <input id="${inputId}" type="text" class="text_pole" placeholder="Paste an image URL…" value="${currentSrc.startsWith('http') ? escapeHtml(currentSrc) : ''}" style="flex:1;box-sizing:border-box;"/>
                <button id="${browseBtnId}" class="menu_button" style="white-space:nowrap;flex-shrink:0;">Browse…</button>
            </div>
            <input id="${fileId}" type="file" accept="image/*" style="display:none"/>
            <div style="font-size:0.78em;opacity:0.55;margin-top:5px;">Or drag &amp; drop onto the image / paste (Ctrl+V) on this screen.</div>
        </div>`;
    const popupOpts = {
        okButton: 'Apply', cancelButton: 'Cancel', wide: false,
        customButtons: [
            { text: '🤖 AI Generate', result: 4, classes: ['menu_button'] },
        ],
    };
    if (currentSrc) {
        popupOpts.customButtons.push({ text: '✂️ Crop Existing', result: 5, classes: ['menu_button'] });
        popupOpts.customButtons.push({ text: '🗑 Clear Image', result: 2, classes: ['menu_button'] });
    }
    if (!currentSrc && referenceEditor.retainedImages.length) {
        popupOpts.customButtons.push({ text: 'Attach retained image…', result: 6, classes: ['menu_button'] });
    }

    const localApply = async (src) => {
        if (imageViewSignal.aborted || getChatIdentity().chatId !== imageContext.chatId) throw new Error('Reopen the original campaign before applying this image.');
        let finalSrc = src;
        if (src && typeof src === 'string' && src.startsWith('data:image/')) {
            finalSrc = await scaleImageToLandscape(src);
        }
        await referenceEditor.apply(finalSrc);
        refresh();
        void refreshCampaignRecordsView().catch(() => { });
    };

    let capturedUrl = currentSrc.startsWith('http') ? currentSrc : '';
    let capturedRawUrl = '';

    const popupPasteHandler = async (ev) => {
        const file = ev.clipboardData?.files?.[0];
        if (file && file.type.startsWith('image/')) {
            ev.preventDefault();
            ev.stopPropagation();
            try {
                capturedRawUrl = await fileToDataUrl(file);
                capturedUrl = '';
                const urlInput = /** @type {HTMLInputElement|null} */ (document.getElementById(inputId));
                if (urlInput) urlInput.value = '(image pasted — click Apply to crop ✔)';
            } catch (err) {
                console.error(err);
                toastr['warning']('Could not read image from clipboard.', 'RPG Tracker');
            }
        }
    };

    setTimeout(() => {
        const fileInput = /** @type {HTMLInputElement|null} */ (document.getElementById(fileId));
        const browseBtn = document.getElementById(browseBtnId);
        const urlInput = /** @type {HTMLInputElement|null} */ (document.getElementById(inputId));

        if (urlInput) {
            urlInput.addEventListener('input', () => {
                capturedUrl = urlInput.value.trim();
                capturedRawUrl = '';
            });
        }

        if (browseBtn && fileInput) {
            browseBtn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                fileInput.click();
            });
            fileInput.addEventListener('change', async () => {
                const file = fileInput.files?.[0];
                if (!file) return;
                try {
                    capturedRawUrl = await fileToDataUrl(file);
                    capturedUrl = '';
                    if (urlInput) urlInput.value = '(file selected — click Apply to crop ✔)';
                } catch (err) {
                    console.error(err);
                    toastr['warning']('Could not read image file.', 'RPG Tracker');
                }
            });
        }

        document.addEventListener('paste', popupPasteHandler);
    }, 0);

    const result = await callGenericPopup(popupContent, POPUP_TYPE.CONFIRM, '', popupOpts);
    document.removeEventListener('paste', popupPasteHandler);

    if (result === 6) {
        try { await reviewRetainedImage(referenceEditor, { callGenericPopup, POPUP_TYPE }, refresh); }
        catch (error) { toastr['error']('Retained image was not attached: ' + error.message, 'Multihog'); }
    } else if (result === 2) {
        await localApply(null);
    } else if (result === 5) {
        try {
            const cropped = await callGenericPopup(
                'Set the crop position of the location image',
                POPUP_TYPE.CROP,
                '',
                { cropImage: currentSrc, cropAspect: 16 / 9 }
            );
            if (cropped) {
                const scaled = await scaleImageToLandscape(cropped);
                await localApply(scaled);
            }
        } catch (err) {
            console.error(err);
            toastr['warning']('Could not crop existing image.', 'RPG Tracker');
        }
    } else if (result === 4) {
        try {
            const skipPromptDialog = readVisualState().portraitSkipPromptDialog;
            const chatId = imageContext.chatId;
            const assertScanCurrent = captureVisualScan();
            const assertCampaignCurrent = () => {
                assertScanCurrent?.();
                if (imageViewSignal.aborted || !chatId || getChatIdentity().chatId !== chatId) {
                    throw Object.assign(new Error('The location image editor context changed. Start again from its original campaign.'), { code: 'CAMPAIGN_CHANGED' });
                }
            };
            const refreshCampaign = () => refreshDatabaseCampaign(chatId, { includeGlobal: true });
            assertCampaignCurrent();
            if (skipPromptDialog) {
                const campaignSignal = getChatCampaignSignal();
                const assertBackgroundCampaignCurrent = () => {
                    const identity = getChatIdentity();
                    if (campaignSignal.aborted || !chatId
                        || (identity.state !== 'loaded' && identity.state !== 'loading')
                        || identity.chatId !== chatId) {
                        throw Object.assign(new Error('The location image editor context changed. Start again from its original campaign.'), { code: 'CAMPAIGN_CHANGED' });
                    }
                };
                const queuedMessage = getCampaignVisualQueueDepth(chatId) > 0
                    ? `Queued location image generation for ${normPath}…`
                    : `Generating location image for ${normPath} in background…`;
                imageGenToast('info', queuedMessage, 'RPG Tracker');
                void enqueueCampaignVisualWork(chatId, async () => {
                    try {
                        let applied = false;
                        let cachedPrompt = null;
                        await runWithVisualConflictRetry(async () => {
                            await waitForLoadedChat(chatId, campaignSignal);
                            assertBackgroundCampaignCurrent();
                            const freshContext = await resolveImageSubjectContext(locationSelector);
                            assertBackgroundCampaignCurrent();
                            const promptKey = `${freshContext.target.subjectId}:${freshContext.target.subjectChecksum}`;
                            let aiPrompt;
                            if (cachedPrompt?.key === promptKey) {
                                aiPrompt = cachedPrompt.prompt;
                            } else {
                                aiPrompt = await generateLocationImagePrompt(normPath, freshContext, { signal: campaignSignal });
                                cachedPrompt = { key: promptKey, prompt: aiPrompt };
                            }
                            if (!aiPrompt) {
                                toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                                return;
                            }
                            assertBackgroundCampaignCurrent();
                            imageGenToast('info', `Generating image for ${normPath}…`, 'RPG Tracker');
                            await generatePortraitDirect(aiPrompt, normPath, { context: freshContext, background: true });
                            applied = true;
                        }, {
                            signal: campaignSignal,
                            assertCurrent: assertBackgroundCampaignCurrent,
                            refreshCampaign,
                        });
                        if (!applied) return;
                        if (!campaignSignal.aborted && getChatIdentity().chatId === chatId) {
                            refresh();
                            void refreshCampaignRecordsView().catch(() => { });
                        }
                        imageGenToast('success', `Location image generated for ${normPath}!`, 'RPG Tracker');
                    } catch (err) {
                        if (err?.code === 'CAMPAIGN_CHANGED') return;
                        console.error('[RPG Tracker] AI location image error:', err);
                        toastr.error('AI location image generation failed: ' + (err.message || err), 'RPG Tracker');
                    }
                }, { signal: campaignSignal });
            } else {
                imageGenToast('info', 'Generating location image prompt…', 'RPG Tracker');
                const generated = await runWithVisualConflictRetry(async () => {
                    assertCampaignCurrent();
                    const freshContext = await resolveImageSubjectContext(locationSelector);
                    assertCampaignCurrent();
                    const aiPrompt = await generateLocationImagePrompt(normPath, freshContext);
                    return { context: freshContext, prompt: aiPrompt };
                }, {
                    signal: imageViewSignal,
                    assertCurrent: assertCampaignCurrent,
                    refreshCampaign,
                });
                if (generated.prompt) {
                    const applyGeneratedLocation = (src) => enqueueCampaignVisualWork(chatId, () => runWithVisualConflictRetry(async () => {
                        assertCampaignCurrent();
                        let finalSrc = src;
                        if (src && typeof src === 'string' && src.startsWith('data:image/')) {
                            finalSrc = await scaleImageToLandscape(src);
                        }
                        const editor = captureLocationReferenceEditor(normPath, options.entryId ? { kind: 'location', entryId: options.entryId } : null);
                        await editor.apply(finalSrc);
                        if (!imageViewSignal.aborted && getChatIdentity().chatId === chatId) {
                            refresh();
                            void refreshCampaignRecordsView().catch(() => { });
                        }
                    }, {
                        signal: imageViewSignal,
                        assertCurrent: assertCampaignCurrent,
                        refreshCampaign,
                    }), { signal: imageViewSignal });
                    await showPortraitPromptPopup(generated.prompt, normPath, applyGeneratedLocation, refresh, generated.context);
                } else {
                    toastr.warning('Could not generate prompt — no context found.', 'RPG Tracker');
                }
            }
        } catch (err) {
            if (err?.code === 'CAMPAIGN_CHANGED') return;
            console.error('[RPG Tracker] AI location image error:', err);
            toastr.error('AI location image generation failed: ' + (err.message || err), 'RPG Tracker');
        }
    } else if (result) {
        if (capturedRawUrl) {
            try {
                const cropped = await callGenericPopup(
                    'Set the crop position of the location image',
                    POPUP_TYPE.CROP,
                    '',
                    { cropImage: capturedRawUrl, cropAspect: 16 / 9 }
                );
                if (cropped) {
                    const scaled = await scaleImageToLandscape(cropped);
                    await localApply(scaled);
                }
            } catch (err) {
                console.error(err);
                toastr['warning']('Could not crop image.', 'RPG Tracker');
            }
        } else if (capturedUrl && /^https?:\/\//i.test(capturedUrl)) {
            try {
                const ref = await importRemoteImageUrl(capturedUrl);
                await localApply(ref);
            } catch (err) {
                console.error(err);
                toastr.error(`Could not import image URL: ${String(err?.message || err).slice(0, 120)}`, 'RPG Tracker');
            }
        } else if (capturedUrl && capturedUrl.startsWith('data:image/')) {
            await localApply(capturedUrl);
        } else if (capturedUrl) {
            toastr['warning']('Please enter a valid https:// URL or use the Browse button.', 'RPG Tracker');
        }
    }
}
