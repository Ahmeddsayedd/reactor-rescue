import { chromium, expect, firefox, test, webkit } from '@playwright/test';
import { noHorizontalOverflow, scan } from './accessibility-helpers.ts';
import {
  act, assist, button, createRoom, joinRoom, objective, ready, results, roster, seat, telemetry,
} from './gameplay-helpers.ts';

const guests = {
  chromium: firefox,
  firefox: webkit,
  webkit: chromium,
};

test('different browser engines share a round, recover a seat and replay', async ({ browser, browserName, page: host }) => {
  const engine = guests[browserName];
  const guestName = engine.name();
  const channel = guestName === 'chromium' ? process.env.REACTOR_BROWSER_CHANNEL || undefined : undefined;
  const guestBrowser = await engine.launch({ channel });
  try {
    // Firefox supports narrow viewports but Playwright does not implement its isMobile option.
    const mobile = guestName !== 'firefox';
    const guestContext = await guestBrowser.newContext({
      viewport: { width: 360, height: 740 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
      reducedMotion: 'reduce',
    });
    const guest = await guestContext.newPage();
    console.log(`Compatibility: ${browserName} ${browser.version()} desktop → ${guestName} ${guestBrowser.version()} ${mobile ? 'mobile emulation' : 'narrow viewport'}`);
    const room = await createRoom(host);
    await joinRoom(guest, room, true, mobile ? 'tap' : 'click');
    for (const page of [host, guest]) await expect(roster(page)).toContainText('2 of 2 seats occupied');
    await expect(seat(host, 'Player 1')).toContainText('You');
    await expect(seat(guest, 'Player 2')).toContainText('You');
    const guestReady = button(guest, 'Ready');
    await expect(guestReady).toHaveAccessibleName('Ready');
    await expect(guestReady).toHaveCSS('transition-duration', /^0s(?:,\s*0s)*$/);
    await scan(guest, `${guestName} guest lobby`);

    await expect(button(host, 'Start round')).toBeDisabled();
    await ready(host, 'Engineer');
    await ready(guest, 'Operator');
    await expect(seat(host, 'Player 2')).toContainText('Operator');
    await expect(seat(host, 'Player 2').getByText('Ready', { exact: true })).toBeVisible();
    await expect(seat(guest, 'Player 1')).toContainText('Engineer');
    const start = button(host, 'Start round');
    await expect(start).toBeEnabled();
    await start.press('Enter');
    await expect(host.getByRole('heading', { name: 'Reactor dashboard' })).toBeFocused();
    await expect(objective(guest)).toContainText('Request needed');
    for (const page of [host, guest]) await noHorizontalOverflow(page);

    const before = await telemetry(guest);
    const cooling = button(host, 'Cool reactor');
    await expect(cooling).toHaveAccessibleDescription(/Lowers temperature by 12/);
    await expect(cooling).toBeEnabled();
    await act(host, 'Cool reactor', 'keyboard');
    await expect.poll(async () => (await telemetry(guest)).temperature).toBeLessThan(before.temperature - 8);
    await act(guest, 'Request coordinated repair');
    await expect(objective(host)).toContainText('Requested by Player 2');
    await expect(button(guest, assist)).toBeDisabled();
    await act(host, assist);
    await expect(objective(guest)).toContainText('Complete');

    await guest.reload();
    await expect(guest.getByText('Connection restored', { exact: true })).toBeVisible();
    await expect(seat(guest, 'Player 2')).toContainText('You');
    await expect(seat(guest, 'Player 2')).toContainText('Operator');
    await expect(objective(guest)).toContainText('Complete');
    const energy = (await telemetry(host)).energy;
    await act(guest, 'Route power', mobile ? 'tap' : 'click');
    await expect.poll(async () => (await telemetry(host)).energy).toBeGreaterThan(energy + 10);

    // Leave the normal server clock running. A completed repair alone cannot prevent meltdown.
    const reason = 'Reactor temperature reached the meltdown limit.';
    const hostResults = await results(host, 'Defeat', reason, 80_000);
    expect(await results(guest, 'Defeat', reason)).toEqual(hostResults);
    expect(hostResults.details[0]).toContain('Completed');
    await expect(button(guest, 'Play Again')).toHaveCount(0);
    await expect(button(host, 'Play Again')).toBeEnabled();
    await button(host, 'Play Again').press('Enter');
    for (const page of [host, guest]) {
      await expect(page.getByRole('heading', { name: 'Crew lobby' })).toBeFocused();
      await expect(page.getByLabel('Room code', { exact: true })).toHaveValue(room.code);
      await expect(button(page, 'Ready')).toHaveAttribute('aria-pressed', 'false');
    }
  } finally {
    await guestBrowser.close();
  }
});
