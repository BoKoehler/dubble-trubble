// In-game clip search, using the official YouTube Data API v3.
// Needs a free API key in the YOUTUBE_API_KEY environment variable (see README).
// A search costs 101 quota units, so the free daily quota (10,000) covers ~95 searches a day;
// results are cached for 12 hours so repeated searches are free.

const cache = new Map();
const CACHE_MS = 12 * 60 * 60 * 1000;

export const searchEnabled = () => Boolean(process.env.YOUTUBE_API_KEY);

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  const [, d, h, min, s] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

async function api(endpoint, params) {
  const qs = new URLSearchParams({ ...params, key: process.env.YOUTUBE_API_KEY });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${endpoint}?${qs}`, {
    signal: AbortSignal.timeout(8000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason || '';
    if (/quota/i.test(reason)) throw new Error("Today's search limit is used up. Paste a YouTube link instead.");
    throw new Error(body?.error?.message || `YouTube search failed (${res.status}).`);
  }
  return body;
}

export async function searchYouTube(rawQuery) {
  const q = String(rawQuery || '').trim().slice(0, 100);
  if (!q) return [];
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;

  const search = await api('search', {
    part: 'snippet',
    type: 'video',
    maxResults: '25',
    q,
    videoEmbeddable: 'true',
    videoSyndicated: 'true',
    safeSearch: 'moderate',
  });
  const items = (search.items || []).filter((i) => i.id?.videoId);
  if (!items.length) return [];

  const details = await api('videos', {
    part: 'contentDetails,status',
    id: items.map((i) => i.id.videoId).join(','),
  });
  const info = new Map((details.items || []).map((v) => [v.id, v]));

  const results = items
    .map((i) => {
      const d = info.get(i.id.videoId);
      if (!d || d.status?.embeddable === false) return null;
      const duration = parseDuration(d.contentDetails?.duration);
      if (!duration) return null; // live streams / premieres
      return {
        videoId: i.id.videoId,
        title: decodeEntities(i.snippet?.title),
        channel: decodeEntities(i.snippet?.channelTitle),
        thumb: i.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${i.id.videoId}/mqdefault.jpg`,
        duration,
        cc: d.contentDetails?.caption === 'true', // has subtitles someone added (not just auto ones)
      };
    })
    .filter(Boolean);

  cache.set(key, { at: Date.now(), results });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return results;
}
