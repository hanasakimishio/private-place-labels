// Mount under your own authenticated endpoint. Supply the VPS receipt time separately from real event instants.
export function clockResponse(now = Date.now) {
  return Response.json({ now: new Date(now()).toISOString() }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export function displayTime(instant, siteTimeZone, locale = 'zh-CN') {
  if (typeof instant !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(instant)) throw new TypeError('Supply an absolute instant.');
  return new Intl.DateTimeFormat(locale, {
    timeZone: siteTimeZone, dateStyle: 'medium', timeStyle: 'medium'
  }).format(new Date(instant));
}

export function createDisplayClock(readReceipt, elapsed = () => performance.now()) {
  let anchor;
  return {
    async sync() {
      const { now } = await readReceipt();
      if (typeof now !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(now) || !Number.isFinite(Date.parse(now))) {
        throw new TypeError('Invalid server clock.');
      }
      anchor = { epoch: Date.parse(now), tick: elapsed() };
    },
    instant() { return anchor ? new Date(anchor.epoch + elapsed() - anchor.tick).toISOString() : null; }
  };
}
