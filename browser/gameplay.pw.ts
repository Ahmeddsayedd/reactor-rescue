import { expect, test, type Page } from '@playwright/test';
import { origin } from './origin.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const specialty = (page: Page, role: string) => page.getByRole('button', { name: new RegExp(`^${role} `) });
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const clock = (page: Page) => page.getByRole('timer').locator('strong');
const secondsRemaining = async (page: Page) => {
  const [minutes, seconds] = (await clock(page).innerText()).split(':');
  return Number(minutes) * 60 + Number(seconds);
};
const roster = (page: Page) => region(page, 'Crew roster');
const seat = (page: Page, name: string) => roster(page).getByRole('listitem').filter({ hasText: name });
const objective = (page: Page) => region(page, 'Mandatory coordinated repair');
const feedback = (page: Page) => region(page, 'Reactor controls').locator('p.dashboard-action-feedback');
const assist = 'Assist coordinated repair';

async function createRoom(host: Page, seats = '2') {
  await host.goto(origin());
  await host.getByLabel('Crew size').selectOption(seats);
  await button(host, 'Create room').click();
  await expect(host.getByRole('heading', { name: 'Crew lobby' })).toBeVisible();
  const code = await host.getByLabel('Room code', { exact: true }).inputValue();
  const invite = await host.getByLabel('Invite link', { exact: true }).inputValue();
  expect(new URL(invite).origin).toBe(origin());
  expect(new URL(invite).searchParams.get('invite')).toBe(code);
  return { code, invite };
}

async function joinRoom(guest: Page, room: { code: string; invite: string }, byInvite = false) {
  await guest.goto(byInvite ? room.invite : origin());
  if (byInvite) {
    await expect(guest.getByRole('heading', { name: 'Join invited room' })).toBeVisible();
    await expect(guest.getByText(room.code, { exact: true })).toBeVisible();
  } else {
    await guest.getByLabel('Room code', { exact: true }).fill(room.code.toLowerCase());
  }
  await button(guest, 'Join room').click();
  await expect(guest.getByRole('heading', { name: 'Crew lobby' })).toBeVisible();
}

async function ready(page: Page, role: string) {
  await specialty(page, role).click();
  await expect(specialty(page, role)).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Ready').click();
  await expect(button(page, 'Ready')).toHaveAttribute('aria-pressed', 'true');
}

async function act(page: Page, action: string) {
  await test.step(action, async () => {
    await button(page, action).click();
    await expect(feedback(page)).toHaveText(new RegExp(`^${action} .* Accepted by server\\.$`));
  });
}

async function telemetry(page: Page) {
  const readings = await region(page, 'Reactor telemetry').getByRole('meter').evaluateAll(
    (meters) => meters.map((meter) => (meter as HTMLMeterElement).value),
  );
  const [temperature, energy, integrity] = readings;
  if (temperature === undefined || energy === undefined || integrity === undefined) {
    throw new Error('Expected temperature, energy and integrity meters');
  }
  return { temperature, energy, integrity };
}

async function results(page: Page, outcome: string, reason: string) {
  await expect(page.getByRole('heading', { name: 'Mission results' })).toBeVisible({ timeout: 55_000 });
  await expect(page.getByText(outcome, { exact: true })).toBeVisible();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  const score = page.locator('.results-score strong');
  await expect(score).toHaveText(/^\d+$/);
  const sections = ['Final reactor readings', 'Score breakdown', 'Participating crew'];
  return {
    score: Number(await score.innerText()),
    details: await Promise.all(sections.map(async (name) =>
      (await region(page, name).innerText()).split('\n').filter((line) => line !== 'You').join('\n'))),
  };
}

test('two humans stabilize the reactor, share results, replay and lose to meltdown', async ({ browser, page: host }) => {
  const guestContext = await browser.newContext();
  try {
    const guest = await guestContext.newPage();
    const room = await createRoom(host);
    await joinRoom(guest, room);
    for (const page of [host, guest]) {
      await expect(roster(page)).toContainText('2 of 2 seats occupied');
      await expect(seat(page, 'Player 1')).toContainText('Host');
    }
    await expect(seat(host, 'Player 1')).toContainText('You');
    await expect(seat(guest, 'Player 2')).toContainText('You');
    await expect(button(host, 'Start round')).toBeDisabled();
    await expect(button(guest, 'Start round')).toHaveCount(0);
    await ready(host, 'Engineer');
    await expect(specialty(guest, 'Engineer')).toBeDisabled();
    await expect(button(host, 'Start round')).toBeDisabled();
    await ready(guest, 'Operator');
    await expect(seat(host, 'Player 2')).toContainText('Operator');
    await expect(seat(host, 'Player 2').getByText('Ready', { exact: true })).toBeVisible();
    await expect(seat(guest, 'Player 1')).toContainText('Engineer');
    await button(host, 'Start round').click();

    await test.step('verify the live clock, specialty actions and distinct-seat repair', async () => {
      await expect(clock(host)).toHaveText('03:00');
      await expect(clock(guest)).toHaveText(/02:5[7-9]/);
      await expect(objective(host)).toContainText('Request needed');
      const beforeCooling = (await telemetry(host)).temperature;
      await expect(button(host, 'Cool reactor')).toHaveAccessibleDescription(/Lowers temperature by 12/);
      await act(host, 'Cool reactor');
      await expect.poll(async () => (await telemetry(guest)).temperature).toBeLessThan(beforeCooling - 8);
      await expect.poll(async () => (await telemetry(guest)).energy).toBeLessThanOrEqual(62);
      const beforeRouting = (await telemetry(guest)).energy;
      await expect(button(guest, 'Route power')).toHaveAccessibleDescription(/Restores 20 energy/);
      await act(guest, 'Route power');
      await expect.poll(async () => (await telemetry(host)).energy).toBeGreaterThanOrEqual(beforeRouting + 18);

      await act(guest, 'Request coordinated repair');
      await expect(objective(host)).toContainText('Requested by Player 2');
      await expect(button(guest, assist)).toBeDisabled();
      await act(host, assist);
      for (const page of [host, guest]) await expect(objective(page)).toContainText('Complete');
    });

    await test.step('reload the active guest and restore its Operator seat and objective', async () => {
      const timeBefore = await secondsRemaining(guest);
      await guest.reload();
      await expect(guest.getByText('Connection restored', { exact: true })).toBeVisible();
      await expect(seat(guest, 'Player 2')).toContainText('You');
      await expect(seat(guest, 'Player 2')).toContainText('Operator');
      await expect(objective(guest)).toContainText('Complete');
      await expect.poll(() => secondsRemaining(guest)).toBeLessThan(timeBefore);
      await expect(button(guest, 'Route power')).toBeEnabled({ timeout: 8_000 });
      await act(guest, 'Route power');
    });

    await test.step('respond to synchronized reactor readings until the server ends the round', async () => {
      // Same thresholds as the round-pressure playtest. Use the visible clock to
      // wait for each update, and the live UI to respect cooldowns and energy.
      for (let seconds = await secondsRemaining(host); seconds > 1; seconds = await secondsRemaining(host)) {
        const { temperature, energy, integrity } = await telemetry(host);
        if (energy <= 48 && await button(guest, 'Route power').isEnabled()) await act(guest, 'Route power');
        if (temperature >= 55 && energy >= 6 && await button(host, 'Cool reactor').isEnabled()) {
          await act(host, 'Cool reactor');
        }
        if (integrity <= 80 && energy >= 8 && await button(host, 'Repair systems').isEnabled()) {
          await act(host, 'Repair systems');
        }
        await expect.poll(() => secondsRemaining(host)).toBeLessThan(seconds);
      }
    });

    const winReason = 'The crew stabilized the reactor and completed coordinated repair.';
    const win = await results(host, 'Victory', winReason);
    expect(await results(guest, 'Victory', winReason)).toEqual(win);
    expect(win.score).toBeGreaterThan(800);
    expect(win.details[0]).toContain('Completed');
    await expect(button(guest, 'Play Again')).toHaveCount(0);
    await expect(guest.getByText('Waiting for the host to return the crew to the lobby.')).toBeVisible();
    await button(host, 'Play Again').click();
    for (const page of [host, guest]) {
      await expect(page.getByRole('heading', { name: 'Crew lobby' })).toBeVisible();
      await expect(page.getByLabel('Room code', { exact: true })).toHaveValue(room.code);
      await expect(button(page, 'Ready')).toHaveAttribute('aria-pressed', 'false');
      await button(page, 'Ready').click();
    }
    await button(host, 'Start round').click();
    for (const page of [host, guest]) {
      await expect(clock(page)).toHaveText('03:00');
      await expect(objective(page)).toContainText('Request needed');
      expect(await telemetry(page)).toEqual({ temperature: 40, energy: 70, integrity: 90 });
      await expect(feedback(page)).toBeEmpty();
    }

    const lossReason = 'Reactor temperature reached the meltdown limit.';
    const loss = await results(host, 'Defeat', lossReason);
    expect(await results(guest, 'Defeat', lossReason)).toEqual(loss);
    expect(loss.details[0]).toContain('Incomplete');
    expect(loss.score).toBeLessThan(win.score);
    console.log(`Two-human shared scores: victory ${win.score}, meltdown ${loss.score}`);
  } finally {
    await guestContext.close();
  }
});

test('a human confirms a launch-fill bot request and the mixed crew wins', async ({ page }) => {
  await createRoom(page, '4');
  await ready(page, 'Engineer');
  await button(page, 'Start round').click();
  await expect(roster(page).getByText('Server-controlled', { exact: true })).toHaveCount(3);
  await expect(objective(page)).toContainText(/Requested by .*Bot/i);
  await act(page, assist);
  await expect(objective(page)).toContainText('Complete');
  await expect(page.getByRole('heading', { name: 'Mission results' })).toBeVisible({ timeout: 190_000 });
  const win = await results(page, 'Victory', 'The crew stabilized the reactor and completed coordinated repair.');
  await expect(region(page, 'Participating crew').getByText('Bot', { exact: true })).toHaveCount(3);
  expect(win.details[0]).toContain('Completed');
  console.log(`Mixed crew score: victory ${win.score}`);
});

test('an invited guest loses gameplay access when its disconnected seat expires', async ({ browser, page: host }) => {
  const guestContext = await browser.newContext();
  try {
    const guest = await guestContext.newPage();
    const room = await createRoom(host);
    await joinRoom(guest, room, true);
    await ready(host, 'Engineer');
    await ready(guest, 'Operator');
    await button(host, 'Start round').click();
    await expect(button(guest, 'Cool reactor')).toBeEnabled();

    // Same-tab navigation preserves sessionStorage while dropping the game WebSocket.
    await guest.goto(new URL('/health', origin()).href);
    await expect(seat(host, 'Player 2')).toContainText('Disconnected');
    await expect(button(guest, 'Cool reactor')).toHaveCount(0);
    await expect(roster(host).getByText('Server-controlled', { exact: true })).toBeVisible({ timeout: 36_000 });
    await guest.goto(room.invite);
    await expect(guest.locator('[data-connection="unavailable"][role="status"][aria-atomic="true"]'))
      .toContainText('Session unavailable');
    await expect(guest.getByText(/reservation or recovery credential may have expired/)).toBeVisible();
    await expect(region(guest, 'Reactor controls')).toHaveCount(0);
    await expect(button(guest, 'Join room')).toHaveCount(0);
    await expect(button(guest, 'Return to room entry')).toBeFocused();
    await guest.keyboard.press('Enter');
    await expect(guest.getByRole('heading', { name: 'Create room' })).toBeFocused();
    await expect(button(guest, 'Create room')).toBeVisible();
    await guest.reload();
    await expect(guest.getByRole('heading', { name: 'Join invited room' })).toBeVisible();
    await button(guest, 'Join room').click();
    await expect(guest.getByRole('alert')).toContainText(/closed|unavailable|started/i);
    await expect(region(guest, 'Reactor controls')).toHaveCount(0);
  } finally {
    await guestContext.close();
  }
});
