import { gotoIDE } from './helpers';
import { expect, test } from './test-fixtures';

test('the package manifest opens dependencies from another sidebar view', async ({ page }) => {
	await gotoIDE(page);
	await page.getByRole('treeitem', { name: 'package.json', exact: true }).click();
	await page.getByRole('button', { name: 'Tests', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toHaveCount(0);
	await page.getByRole('button', { name: 'Open Dependencies panel', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeVisible();
	const panel = page.locator('#dependencies-panel');
	await expect(panel).not.toHaveCSS('box-shadow', 'none');
	await expect(panel).toHaveCSS('box-shadow', 'none');
	await page.getByRole('button', { name: 'Open Dependencies panel', exact: true }).click();
	await expect(panel).not.toHaveCSS('box-shadow', 'none');
});

test('the package manifest opens the dependency drawer on mobile', async ({ page }) => {
	await gotoIDE(page);
	await page.getByRole('treeitem', { name: 'package.json', exact: true }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.getByRole('button', { name: 'Open Dependencies panel', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'File Explorer', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeVisible();
	await expect(page.locator('#dependencies-panel')).not.toHaveCSS('box-shadow', 'none');
});

test('dependencies can be added, edited, reopened, and removed', async ({ page }) => {
	await gotoIDE(page);
	await page.getByRole('button', { name: 'Add dependency', exact: true }).click();
	await page.getByPlaceholder('name or name@version').fill('is-number@7.0.0');
	await page.getByPlaceholder('name or name@version').press('Enter');
	await expect(page.getByRole('option', { name: 'is-number@7.0.0', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeEnabled();

	await page.reload();
	const dependency = page.getByRole('option', { name: 'is-number@7.0.0', exact: true });
	await expect(dependency).toBeVisible();
	await dependency.hover();
	await page.getByRole('button', { name: 'Edit version for is-number', exact: true }).click();
	const version = page.getByRole('option').filter({ hasText: 'is-number' }).getByRole('textbox');
	await version.fill('^7.0.0');
	await version.press('Enter');
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeEnabled();

	await page.reload();
	await expect(page.getByRole('option', { name: 'is-number@^7.0.0', exact: true })).toBeVisible();
	await page.getByRole('button', { name: /^Dependencies \d+$/ }).click();
	await page.getByRole('button', { name: 'Show dependencies', exact: true }).click();
	await page.getByRole('option', { name: 'is-number@^7.0.0', exact: true }).hover();
	await page.getByRole('button', { name: 'Remove is-number', exact: true }).click();
	await expect(page.getByRole('option', { name: /is-number/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeEnabled();

	await page.reload();
	await expect(page.getByRole('button', { name: 'Add dependency', exact: true })).toBeVisible();
	await expect(page.getByRole('option', { name: /is-number/ })).toHaveCount(0);
});
