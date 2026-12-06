export function formatRoundTime(ticks: number) {
  const seconds = Math.max(0, ticks);
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}
