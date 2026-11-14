export const markdownDateHeading = /^ {0,3}#[ \t]+(\d{4}-\d{2}-\d{2})(?: \(conflict [1-9]\d*\))?[ \t]*$/;
const markdownFenceMarker = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const literalFence = /^(~{3,})diary-inbox-text$/;
export const markdownMetadataLine = /^<!-- diary-inbox-meta-v1 (\{[^\r\n]*\}) -->$/;

export function nextMarkdownFence(line: string, fence: string | undefined) {
  const marker = markdownFenceMarker.exec(line);
  if (!marker) return fence;
  const [, delimiter, info] = marker;
  if (fence) {
    return delimiter[0] === fence[0] && delimiter.length >= fence.length && !info.trim() ? undefined : fence;
  }
  return delimiter[0] === '`' && info.includes('`') ? undefined : delimiter;
}

export function protectMarkdownBody(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let fence: string | undefined;
  // Import trims blank lines around an ordinary section as document spacing.
  let needsProtection = !lines[0].trim() || !lines[lines.length - 1].trim();
  let longestTildeFence = 2;
  for (const line of lines) {
    if ((!fence && markdownDateHeading.test(line)) || literalFence.test(line) || markdownMetadataLine.test(line)) {
      needsProtection = true;
    }
    const marker = markdownFenceMarker.exec(line);
    if (marker?.[1][0] === '~') longestTildeFence = Math.max(longestTildeFence, marker[1].length);
    fence = nextMarkdownFence(line, fence);
  }
  if (!needsProtection && !fence) return text;
  const wrapper = '~'.repeat(longestTildeFence + 1);
  return `${wrapper}diary-inbox-text\n${normalized}\n${wrapper}`;
}

export function unwrapMarkdownBody(lines: readonly string[]): string | undefined {
  const fence = literalFence.exec(lines[0] ?? '')?.[1];
  if (fence && lines.at(-1) === fence) return lines.slice(1, -1).join('\n');
}
