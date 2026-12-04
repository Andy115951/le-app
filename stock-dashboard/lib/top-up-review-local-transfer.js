function selectLocalOnlyRounds(original, local, through) {
  const overlaps = (left, right) => left.firstTrigger <= (right.mark ?? through) && right.firstTrigger <= (left.mark ?? through);
  const matched = [], excluded = [];
  for (const row of [...local].sort((a, b) => a.firstTrigger.localeCompare(b.firstTrigger))) {
    const reject = (status, against = null) => excluded.push({ episode: row.episode, status, against });
    if (row.status !== "matched" || !row.mark || row.mark > through) {
      reject(row.status === "matched" ? "unsettled_at_boundary" : row.status);
      continue;
    }
    const prior = original.find((other) => overlaps(row, other));
    if (prior) { reject("overlaps_original_review", prior.episode); continue; }
    const accepted = matched.find((other) => overlaps(row, other));
    if (accepted) { reject("overlaps_earlier_local_review", accepted.episode); continue; }
    matched.push(row);
  }
  return { matched, excluded };
}

module.exports = { selectLocalOnlyRounds };
