import { expect, test } from '@playwright/test';

test('Game Cartridges renders its controls and opens the import form', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#preloader')).toHaveCount(0, { timeout: 30_000 });
    await page.locator('#rpg_tracker_btn_manage_cartridges').dispatchEvent('click');

    const manager = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /Manage Game Cartridges/ }) });
    await expect(manager.getByText('Stock (Factory Default)')).toBeVisible();
    await expect(manager.getByRole('button', { name: 'Save Current as New Cartridge' })).toBeVisible();
    await manager.getByRole('button', { name: /\bImport$/ }).click();

    const importer = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /Import Game Cartridge/ }) });
    await expect(importer.getByRole('textbox')).toBeEditable();
    await expect(importer.getByRole('button', { name: 'Load from File' })).toBeVisible();
    await importer.getByText('Cancel', { exact: true }).click();
    await expect(importer).toBeHidden();
    await manager.getByText('Close', { exact: true }).click();
    await expect(manager).toBeHidden();
});

test('Dice Builder previews a deterministic check directly from Advanced RNG Settings', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#preloader')).toHaveCount(0, { timeout: 30_000 });
    const advanced = page.locator('details:has(> summary:text("Advanced RNG Settings"))');
    const open = advanced.locator('#rt_build_rng');
    const builder = page.getByRole('dialog').filter({ has: page.locator('.mh-dice-builder') });
    await open.dispatchEvent('click');
    await expect(builder).toBeVisible();
    await expect(builder).not.toContainText(/cartridge/i);
    await builder.getByRole('button', { name: '3d6 + damage' }).click();
    await builder.getByText('SkillCheck · schema and test roll').click();
    await builder.getByLabel('Sample dice').first().fill('3,5,3');
    await builder.getByRole('button', { name: 'Test roll' }).click();
    await expect(builder.getByText(/11 ≤ 14 → SUCCESS \(margin \+3\)/)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 850 });
    expect(await builder.locator('.mh-dice-builder button:visible').evaluateAll(nodes =>
        nodes.every(node => node.scrollWidth <= node.clientWidth + 1 && getComputedStyle(node).whiteSpace === 'nowrap'))).toBe(true);
    await builder.getByText(/^(Cancel|Close)$/).click();
    await expect(builder).toBeHidden();
});
