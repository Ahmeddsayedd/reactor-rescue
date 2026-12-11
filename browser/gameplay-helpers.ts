import { expect, test, type Page } from '@playwright/test';
import { origin } from './origin.ts';

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const specialty = (page: Page, role: string) => page.getByRole('button', { name: new RegExp(`^${role} `) });
export const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
export const clock = (page: Page) => page.getByRole('timer').locator('strong');
export const secondsRemaining = async (page: Page) => {
  const [minutes, seconds] = (await clock(page).innerText()).split(':');
  return Number(minutes) * 60 + Number(seconds);
};
export const roster = (page: Page) => region(page, 'Crew roster');
export const seat = (page: Page, name: string) => roster(page).getByRole('listitem').filter({ hasText: name });
export const objective = (page: Page) => region(page, 'Mandatory coordinated repair');
export const feedback = (page: Page) => region(page, 'Reactor controls').locator('p.dashboard-action-feedback');
export const assist = 'Assist coordinated repair';

export async function createRoom(host: Page, seats = '2') {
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

export async function joinRoom(guest: Page, room: { code: string; invite: string }, byInvite = false, activation: 'click' | 'tap' = 'click') {
  await guest.goto(byInvite ? room.invite : origin());
  if (byInvite) {
    await expect(guest.getByRole('heading', { name: 'Join invited room' })).toBeVisible();
    await expect(guest.getByText(room.code, { exact: true })).toBeVisible();
  } else {
    await guest.getByLabel('Room code', { exact: true }).fill(room.code.toLowerCase());
  }
  await button(guest, 'Join room')[activation]();
  await expect(guest.getByRole('heading', { name: 'Crew lobby' })).toBeVisible();
}

export async function ready(page: Page, role: string) {
  await specialty(page, role).click();
  await expect(specialty(page, role)).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Ready').click();
  await expect(button(page, 'Ready')).toHaveAttribute('aria-pressed', 'true');
}

export async function act(page: Page, action: string, activation: 'click' | 'tap' | 'keyboard' = 'click') {
  await test.step(action, async () => {
    const control = button(page, action);
    if (activation === 'keyboard') await control.press('Space');
    else await control[activation]();
    await expect(feedback(page)).toHaveText(new RegExp(`^${action} .* Accepted by server\\.$`));
  });
}

export async function telemetry(page: Page) {
  const readings = await region(page, 'Reactor telemetry').getByRole('meter').evaluateAll(
    (meters) => meters.map((meter) => (meter as HTMLMeterElement).value),
  );
  const [temperature, energy, integrity] = readings;
  if (temperature === undefined || energy === undefined || integrity === undefined) {
    throw new Error('Expected temperature, energy and integrity meters');
  }
  return { temperature, energy, integrity };
}

export async function results(page: Page, outcome: string, reason: string, timeout = 55_000) {
  await expect(page.getByRole('heading', { name: 'Mission results' })).toBeVisible({ timeout });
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
