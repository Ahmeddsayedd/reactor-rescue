export function origin() {
  const url = process.env.REACTOR_BROWSER_ORIGIN;
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error('Expected the loopback test server');
  return url;
}
