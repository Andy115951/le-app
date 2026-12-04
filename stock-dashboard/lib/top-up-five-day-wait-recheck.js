const MAX_WAIT = 5;

function recheckWaits(rows, deposits, original, stillWait) {
  let earlyReleases = 0, missingStops = 0;
  const lags = original.map((lag, i) => {
    if (lag === 0) return 0;
    if (lag !== MAX_WAIT || !rows[deposits[i].index + MAX_WAIT]) throw new Error("Recheck requires the original five-session wait and checkpoints");
    for (let offset = 1; offset < MAX_WAIT; offset++) {
      const keep = stillWait(rows[deposits[i].index + offset], deposits[i], offset);
      if (keep !== true) {
        earlyReleases++;
        if (keep === null) missingStops++;
        return offset;
      }
    }
    return lag;
  });
  return { lags, earlyReleases, missingStops };
}

function rotateWaitLengths(lags) {
  const active = lags.flatMap((lag, i) => lag > 0 ? [i] : []);
  if (active.length < 2) return [];
  const seen = new Set([lags.join(",")]);
  return [1, 3].flatMap((shift) => {
    const copy = lags.slice();
    active.forEach((i, j) => { copy[i] = lags[active[(j + shift) % active.length]]; });
    const key = copy.join(",");
    if (seen.has(key)) return [];
    seen.add(key);
    return [copy];
  });
}

module.exports = { recheckWaits, rotateWaitLengths };
