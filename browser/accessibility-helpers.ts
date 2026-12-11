import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

export async function scan(page: Page, screen: string) {
  await test.step(`Scan ${screen} with axe`, async () => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(({ id, impact, nodes }) => ({
      id, impact, targets: nodes.map(({ target }) => target),
    })), `axe violations on ${screen}`).toEqual([]);
  });
}

export async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}
