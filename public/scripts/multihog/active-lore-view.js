import { createRouterViewRenderer } from '../extensions/multihog/src/ui/panel/panel-router-view.js';
import { escapeHtml, extractCurrentTimeStr, parseInWorldTime } from '../extensions/multihog/memo-processor.js';
import { formatCurrentCampaignTime } from './campaign-time.js';
import { refreshAgentManifestNow } from './agent-view-refresh.js';
import { refreshImmersionView } from '../extensions/multihog/src/ui/panel/panel-scene-view.js';

/** Each mounted panel owns its render generation and inspected action closures. */
export function createActiveLoreView({ readPanel = () => document.getElementById('rpg-tracker-agent'),
    createRenderer = agentPanel => createRouterViewRenderer({ agentPanel, escapeHtml, extractCurrentTimeStr,
        parseInWorldTime, formatInWorldTime: formatCurrentCampaignTime,
        refreshManifest: refreshAgentManifestNow, refreshScene: refreshImmersionView }),
} = {}) {
    const renderers = new WeakMap();
    return async options => {
        const panel = readPanel();
        if (!panel || panel.isConnected === false) return { ok: true, detached: true };
        let renderer = renderers.get(panel);
        if (!renderer) { renderer = createRenderer(panel); renderers.set(panel, renderer); }
        return renderer(options);
    };
}

const activeLoreView = createActiveLoreView();
export function renderActiveLoreView(options) { return activeLoreView(options); }
