export function pullRefreshDistance(start, point, scrollTop, blocked) {
  if (!start || !point || blocked || scrollTop > 0) return 0;
  const dx = point.clientX - start.clientX;
  const dy = point.clientY - start.clientY;
  return dy >= 8 && dy > Math.abs(dx) * 1.4 ? dy : 0;
}

export function localizeVisibleError(message, copy = {}) {
  const text = String(message || "").trim();
  if (!text) return text;
  if (/missing or incomplete chunk|incomplete chunk|merged size mismatch/i.test(text)) return copy.errorUploadInterrupted || text;
  if (/failed to fetch|networkerror|network request failed|load failed|connection (?:failed|lost|closed)|timed? ?out/i.test(text)) return copy.errorNetwork || text;
  if (/rate.?limit|quota|too many requests/i.test(text)) return copy.errorQuota || text;
  if (/permission denied|unauthorized|forbidden/i.test(text)) return copy.errorPermission || text;
  if (/^[\x20-\x7e]+$/.test(text) && /[a-z]/i.test(text)) return copy.errorGeneric || text;
  return text;
}
