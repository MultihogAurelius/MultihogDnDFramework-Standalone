import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const appMarkup = readFileSync(new URL('../../../../index.html', import.meta.url), 'utf8');
const appStyle = readFileSync(new URL('../../../../style.css', import.meta.url), 'utf8');
const extensionStyle = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const lightTheme = readFileSync(new URL('../light-theme.css', import.meta.url), 'utf8');
const spectatorUi = readFileSync(new URL('../src/ui/spectator-ui.js', import.meta.url), 'utf8');

function specificityOf(selector) {
    const ids = (selector.match(/#[\w-]+/g) || []).length;
    const classes = (selector.match(/\.[\w-]+/g) || []).length;
    const elements = selector
        .replace(/#[\w-]+|\.[\w-]+/g, ' ')
        .split(/[\s>+~]+/)
        .filter(part => /^[a-zA-Z][\w-]*$/.test(part))
        .length;
    return [ids, classes, elements];
}

function compareSpecificity(a, b) {
    for (let index = 0; index < 3; index++) {
        if (a[index] !== b[index]) return a[index] - b[index];
    }
    return 0;
}

describe('anchored generation status overlay', () => {
    it('anchors the status stack at the top of #form_sheld so it can only overlay the chat, never form controls', () => {
        // The stack is absolutely positioned with bottom: 0 against the anchor, so it
        // grows upward from the anchor's line. With the anchor as the first child of
        // #form_sheld, that line is the top edge of the form area: the overlay can
        // cover the lowest chat messages but never the delete-confirmation bar, the
        // Direct strip, or the composer, at any width.
        const stackRule = appStyle.match(/#generation-session-status-stack\s*\{([^}]*)\}/);
        expect(stackRule).not.toBeNull();
        expect(stackRule[1]).toMatch(/position:\s*absolute/);
        expect(stackRule[1]).toMatch(/bottom:\s*0/);

        const formSheldAt = appMarkup.indexOf('<div id="form_sheld">');
        expect(formSheldAt).toBeGreaterThanOrEqual(0);
        const sendFormAt = appMarkup.indexOf('<div id="send_form"', formSheldAt);
        expect(sendFormAt).toBeGreaterThan(formSheldAt);
        const formSheldHtml = appMarkup.slice(formSheldAt, sendFormAt);
        const anchorAt = formSheldHtml.indexOf('id="generation-session-status-anchor"');
        const deleteBarAt = formSheldHtml.indexOf('id="dialogue_del_mes"');
        expect(anchorAt).toBeGreaterThanOrEqual(0);
        expect(deleteBarAt).toBeGreaterThan(anchorAt);
    });

    it('keeps the Direct strip below the anchor line, directly above the composer', () => {
        expect(spectatorUi).toContain('statusStack.append(pilotStreamRow)');
        expect(spectatorUi).toContain('formSheld.insertBefore(strip, sendForm)');
    });

    it('lets the light theme override the stacked Pilot preview backdrop', () => {
        // The dark stack rule carries an ID, so the plain light-theme class rule loses
        // the background battle and the stream would keep light-theme text on a dark
        // SmartTheme backdrop. The light override must out-specify the dark rule.
        const darkStack = extensionStyle.match(/(#generation-session-status-stack\s*>\s*\.rt-spectator-pilot-stream)\s*\{([^}]*)\}/);
        const lightStack = lightTheme.match(/(body\.rt-theme-light-active\s+#generation-session-status-stack\s*>\s*\.rt-spectator-pilot-stream)\s*\{([^}]*)\}/);
        expect(darkStack).not.toBeNull();
        expect(lightStack).not.toBeNull();
        expect(compareSpecificity(specificityOf(lightStack[1]), specificityOf(darkStack[1]))).toBeGreaterThan(0);
        expect(lightStack[2]).toMatch(/background:/);
        expect(lightStack[2]).toMatch(/color:/);
    });
});
