import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { startDelayedWebSocket } from '../server/test/delayed-websocket.ts';
import { origin } from './origin.ts';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const announcement = (page: Page) => page.locator('[data-room-announcements][role="status"][aria-atomic="true"]');

async function scan(page: Page, screen: string) {
  await test.step(`Scan ${screen} with axe`, async () => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(({ id, impact, nodes }) => ({
      id, impact, targets: nodes.map(({ target }) => target),
    })), `axe violations on ${screen}`).toEqual([]);
  });
}

function luminance(color: string) {
  const channels = color.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number);
  if (channels?.length !== 3) throw new Error(`Expected an RGB color, got ${color}`);
  const weights = [0.2126, 0.7152, 0.0722];
  return channels.reduce((sum, channel, index) => {
    const srgb = channel / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * weights[index]!;
  }, 0);
}

function contrast(first: string, second: string) {
  const colors = [luminance(first), luminance(second)];
  return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
}

async function visibleFocus(target: Locator) {
  await expect(target).toBeFocused();
  await expect(target).toHaveCSS('outline-style', 'solid');
  await expect(target).toHaveCSS('outline-width', '2px');
  const { visible, outline, surface } = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const style = getComputedStyle(element);
    let parent = element.parentElement;
    while (parent && getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') {
      parent = parent.parentElement;
    }
    return {
      visible: element.matches(':focus-visible') && element.contains(hit),
      outline: style.outlineColor,
      surface: getComputedStyle(parent ?? document.documentElement).backgroundColor,
    };
  });
  expect(visible, 'Keyboard focus is visible and clear of overlays').toBe(true);
  expect(contrast(outline, surface), 'Focus outline contrast against its surround').toBeGreaterThanOrEqual(3);
}

async function tabTo(page: Page, target: Locator) {
  for (let count = 0; count <= 24; count++) {
    if (await target.evaluateAll((elements) => elements.some((element) => element === document.activeElement))) {
      await visibleFocus(target);
      return;
    }
    if (count < 24) await page.keyboard.press('Tab');
  }
  await expect(target, 'Control reached within 24 Tab presses').toBeFocused();
}

async function operate(page: Page, name: string | RegExp, key = 'Enter') {
  await tabTo(page, button(page, name));
  await expect(button(page, name)).toBeEnabled();
  await page.keyboard.press(key);
}

async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 360, height: 740 }]) {
  test(`accessibility keyboard journey at ${viewport.width}px`, async ({ page: host, browser }) => {
    const guestContext = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    try {
      const guest = await guestContext.newPage();
      await host.setViewportSize(viewport);
      await host.emulateMedia({ reducedMotion: 'no-preference' });
      await host.goto(origin());

      await test.step('Entry focus order, labels, validation and motion preference', async () => {
        const crewSize = host.getByRole('combobox', { name: 'Crew size' });
        const create = button(host, 'Create room');
        const code = host.getByRole('textbox', { name: 'Room code' });
        await expect(host.getByRole('main')).toBeVisible();
        await expect(host.getByRole('form', { name: 'Join room' })).toBeVisible();
        const transitionDurations = () => create.evaluate((element) =>
          getComputedStyle(element).transitionDuration.split(',').map(Number.parseFloat));
        expect((await transitionDurations()).some((duration) => duration > 0)).toBe(true);
        await host.emulateMedia({ reducedMotion: 'reduce' });
        expect((await transitionDurations()).every((duration) => duration === 0)).toBe(true);
        expect(await host.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
        await host.keyboard.press('Tab');
        await visibleFocus(crewSize);
        await host.keyboard.press('Tab');
        await visibleFocus(create);
        await host.keyboard.press('Tab');
        await visibleFocus(code);
        const colors = await code.evaluate((input) => {
          const style = getComputedStyle(input);
          return { border: style.borderTopColor, background: style.backgroundColor, text: style.color };
        });
        expect(contrast(colors.border, colors.background), 'Room code input boundary contrast').toBeGreaterThanOrEqual(3);
        expect(contrast(colors.text, colors.background), 'Room code input text contrast').toBeGreaterThanOrEqual(4.5);
        await host.keyboard.type('bad');
        await host.keyboard.press('Tab');
        await visibleFocus(button(host, 'Join room'));
        await host.keyboard.press('Space');
        await expect(host.getByRole('alert')).toHaveText('Enter the six-character room code from your host.');
        await expect(code).toHaveAttribute('aria-invalid', 'true');
        await expect(code).toHaveAccessibleDescription('Enter the six-character room code from your host.');
        await noHorizontalOverflow(host);
        await scan(host, 'room entry with an invalid code');
        await host.keyboard.press('Shift+Tab');
        await host.keyboard.press('Shift+Tab');
        await host.keyboard.press('Shift+Tab');
        await visibleFocus(crewSize);
        await host.keyboard.press('Home');
        await expect(crewSize).toHaveValue('2');
        await host.keyboard.press('Tab');
        await visibleFocus(create);
        await host.keyboard.press('Enter');
      });

      await test.step('Lobby labels, rejected server action, readiness and host launch', async () => {
        await expect(heading(host, 'Crew lobby')).toBeFocused();
        await expect(button(host, 'Start round')).toHaveAttribute('aria-disabled', 'true');
        await operate(host, 'Add bot');
        await expect(button(host, 'Remove Bot 2')).toBeVisible();
        await operate(host, 'Remove Bot 2');
        await expect(button(host, 'Remove Bot 2')).toHaveCount(0);
        await expect(button(host, 'Add bot')).toBeFocused();

        const name = host.getByRole('textbox', { name: 'Display name' });
        await tabTo(host, name);
        await host.keyboard.press('Home');
        await host.keyboard.press('Shift+End');
        await host.keyboard.type('.');
        await operate(host, 'Save name');
        await expect(host.getByRole('alert')).toContainText('Use a name with at least one letter or number.');
        await expect(name).toHaveAttribute('aria-invalid', 'true');
        await expect(name).toHaveAccessibleDescription(/Use a name with at least one letter or number/);
        await scan(host, 'lobby with a rejected display name');
        await noHorizontalOverflow(host);

        const invite = await host.getByRole('textbox', { name: 'Invite link' }).inputValue();
        await guest.goto(invite);
        await guest.keyboard.press('Tab');
        await visibleFocus(button(guest, 'Join room'));
        await guest.keyboard.press('Enter');
        await expect(heading(guest, 'Crew lobby')).toBeFocused();
        await expect(button(host, /^Engineer /)).toHaveAccessibleName('Engineer Cooling lowers reactor temperature by 12. Available');
        await operate(host, /^Engineer /, 'Space');
        await expect(button(host, /^Engineer /)).toHaveAttribute('aria-pressed', 'true');
        await expect(button(guest, /^Engineer /)).toHaveAttribute('aria-disabled', 'true');
        await operate(guest, /^Operator /);
        await operate(host, 'Ready');
        await tabTo(host, button(host, 'Start round'));
        await expect(button(host, 'Start round')).toHaveAccessibleDescription(/1 of 2 human players ready/);
        await host.keyboard.press('Enter');
        await expect(heading(host, 'Crew lobby')).toBeVisible();
        await operate(guest, 'Ready');
        await expect(button(host, 'Start round')).toBeEnabled();
        await host.keyboard.press('Space');
      });

      await test.step('Gameplay focus, cooperative signals and reload recovery', async () => {
        await expect(heading(host, 'Reactor dashboard')).toBeFocused();
        await expect(heading(guest, 'Reactor dashboard')).toBeFocused();
        const temperature = host.getByRole('meter', { name: 'Reactor temperature' });
        await expect(temperature).toHaveAttribute('aria-valuetext', /\d+ out of 100/);
        await expect(host.getByRole('timer', { name: 'Round time remaining' })).toBeVisible();
        const objective = region(host, 'Mandatory coordinated repair');
        await expect(objective).toContainText('Request needed');
        await expect(button(host, 'Cool reactor')).toHaveAccessibleDescription(/Lowers temperature by 12/);
        await host.keyboard.press('Tab');
        await visibleFocus(button(host, 'Cool reactor'));
        await operate(host, 'Request coordinated repair');
        await expect(objective).toContainText('Awaiting confirmation');
        await expect(announcement(guest)).toContainText('Coordinated repair requested by Player 1.');
        await expect(button(host, 'Assist coordinated repair')).toHaveAttribute('aria-disabled', 'true');
        await expect(button(host, 'Assist coordinated repair')).toHaveAccessibleDescription(/Another crew seat must confirm/);
        await host.keyboard.press('Tab');
        await visibleFocus(button(host, 'Assist coordinated repair'));
        await host.keyboard.press('Space');
        await expect(objective).toContainText('Awaiting confirmation');
        await operate(guest, 'Assist coordinated repair');
        await expect(objective).toContainText('Complete');
        await expect(announcement(host)).toContainText('Coordinated repair complete. The mandatory objective is fulfilled.');
        await expect(region(guest, 'Reactor controls').locator('p[role="status"]').first()).toContainText('Accepted by server.');

        await guest.reload();
        await expect(guest.locator('[data-connection="connected"][role="status"][aria-atomic="true"]'))
          .toContainText('Connection restored');
        await visibleFocus(button(guest, 'Cool reactor'));
        await expect(region(guest, 'Mandatory coordinated repair')).toContainText('Complete');
        await noHorizontalOverflow(host);
        await scan(host, 'active round');
      });

      await test.step('Critical heat, results announcement and keyboard replay', async () => {
        await expect(region(host, 'Reactor alerts').getByText('Critical heat.', { exact: true }))
          .toBeVisible({ timeout: 55_000 });
        await expect(announcement(host)).toContainText('Critical heat. The reactor is taking integrity damage.');
        await expect(heading(host, 'Mission results')).toBeFocused({ timeout: 24_000 });
        await expect(heading(guest, 'Mission results')).toBeFocused();
        await expect(announcement(host)).toContainText('Defeat. Mission results are available.');
        await expect(host.getByText('Reactor temperature reached the meltdown limit.')).toBeVisible();
        await noHorizontalOverflow(host);
        await scan(host, 'defeat results');
        await host.keyboard.press('Tab');
        await visibleFocus(button(host, 'Play Again'));
        await host.keyboard.press('Enter');
        await expect(heading(host, 'Crew lobby')).toBeFocused();
        await expect(heading(guest, 'Crew lobby')).toBeFocused();
        await expect(button(host, 'Start round')).toHaveAttribute('aria-disabled', 'true');
      });
    } finally {
      await guestContext.close();
    }
  });
}

test('accessibility during automatic connection recovery', async ({ page }) => {
  const relay = await startDelayedWebSocket(origin(), [60]);
  try {
    // Keep the native transport and subprotocol negotiation. HTTP stays direct.
    await page.addInitScript(({ server, port }) => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          const endpoint = new URL(url);
          if (endpoint.protocol === 'ws:' && endpoint.host === server) endpoint.port = port;
          super(endpoint, protocols);
        }
      };
    }, { server: new URL(origin()).host, port: new URL(relay.origin).port });
    await page.goto(origin());
    await tabTo(page, page.getByRole('combobox', { name: 'Crew size' }));
    await page.keyboard.press('Home');
    await operate(page, 'Create room');
    await expect(heading(page, 'Crew lobby')).toBeFocused();
    // Admission can reveal the lobby before the delayed seat snapshot.
    await expect(button(page, /^Engineer /)).toBeEnabled();
    await operate(page, /^Engineer /);
    await expect(button(page, 'Ready')).toBeEnabled();
    await operate(page, 'Ready');
    await expect(button(page, 'Start round')).toBeEnabled();
    await operate(page, 'Start round');
    await expect(heading(page, 'Reactor dashboard')).toBeFocused();

    const status = page.locator('.connection-status[role="status"][aria-atomic="true"]');
    expect(relay.forwarded.upstream).toBeGreaterThan(0);
    expect(relay.forwarded.downstream).toBeGreaterThan(0);
    relay.interrupt();
    await expect(status).toContainText('Disconnected. Reconnecting automatically');
    await expect(status).toContainText('Room actions resume after synchronization.');
    await visibleFocus(button(page, 'Stop reconnecting and return to room entry'));
    await expect(region(page, 'Stale reactor telemetry')).toContainText('Last received readings.');
    await expect(region(page, 'Reactor controls')).toHaveCount(0);
    await expect(button(page, 'Join room')).toHaveCount(0);
    relay.resume();
    const resumedAt = performance.now();
    await expect(status).toContainText('Connection restored', { timeout: 12_000 });
    await visibleFocus(button(page, 'Cool reactor'));
    await expect(button(page, 'Cool reactor')).toBeEnabled();
    await expect(region(page, 'Reactor telemetry')).toBeVisible();
    console.log(`Browser recovery with 60 ms each way: ${Math.round(performance.now() - resumedAt)} ms to usable controls`);
  } finally {
    await relay.close();
  }
});
