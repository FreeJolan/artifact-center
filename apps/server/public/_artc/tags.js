// Tags in the lists: their colors, the filter in the address, the second row of the tag bar, and the time groups.
// No DOM here, so the tests import it in Node.

/** How many colors tags take (`.tone-0` to `.tone-7` in app.css). */
export const TAG_TONES = 8;
/** Tags shown in the tag bar before the rest go into "More". */
export const TOP_TAGS = 8;

/**
 * A tag's color: a hash of its name, so a tag has the same color in every list and for everyone. FNV-1a, mixed with
 * murmur3's finalizer, because FNV's low bits alone would put similar names on the same color.
 */
export function tagTone(tag) {
  let hash = 0x811c9dc5;
  for (const char of String(tag)) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) % TAG_TONES;
}

/** Tags from the address (`?tag=a&tag=b`) or the search box: lower case, without `#`, each once, in order. */
export function normalizeTagList(values) {
  const tags = [];
  for (const value of values ?? []) {
    const tag = String(value).trim().replace(/^#/, '').toLowerCase();
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** The tags a row shows: not the ones the list is filtered by, since every row has them. */
export function shownTags(tags, hidden) {
  return (tags ?? []).filter((tag) => !(hidden ?? []).includes(tag));
}

/**
 * The second row of the tag bar, for a list filtered by `filter` (first the tag picked in the first row, then the ones
 * picked here). `inUse` is the tags among the artifacts that match, with counts among them (`{ tags, total }` from
 * `GET /tags?tag=…`). Picked ones stay listed so they can be unpicked; of the others, those every match has are left
 * out, since picking them would change nothing.
 */
export function refineOptions(inUse, filter) {
  const [top, ...picked] = filter;
  return (inUse?.tags ?? []).filter(
    (entry) => entry.tag !== top && (picked.includes(entry.tag) || entry.count < (inUse?.total ?? 0)),
  );
}

/** The first `limit` entries, plus any picked one further down: picked tags are always in view. */
export function firstWithPicked(entries, limit, picked) {
  const shown = entries.slice(0, limit);
  for (const entry of entries.slice(limit)) if (picked.includes(entry.tag)) shown.push(entry);
  return { shown, rest: entries.filter((entry) => !shown.includes(entry)) };
}

const DAY_MS = 86_400_000;

/** The group of the time-ordered list an update falls in: today, yesterday, the last 7 or 30 days, or earlier. */
export function timeGroup(iso, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = new Date(iso).getTime();
  if (at >= today) return 'today';
  if (at >= today - DAY_MS) return 'yesterday';
  if (at >= today - 6 * DAY_MS) return 'week';
  if (at >= today - 29 * DAY_MS) return 'month';
  return 'older';
}

/** Tags the selected artifacts have, the most common first: what "Remove tag" offers. */
export function tagsOfItems(items) {
  const counts = new Map();
  for (const item of items) for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
