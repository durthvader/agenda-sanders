import { addDays, validDate } from './ui.js';

const dayMillis = 86_400_000;

function dateMillis(date) {
  return Date.parse(date + 'T12:00:00Z');
}

export function insightSeries(start, end, completed, entries, maxBuckets = 10) {
  if (!validDate(start) || !validDate(end) || start > end) return [];

  const limit = Number.isInteger(maxBuckets) && maxBuckets > 0 ? Math.min(maxBuckets, 10) : 10;
  const firstDay = dateMillis(start);
  const days = (dateMillis(end) - firstDay) / dayMillis + 1;
  const bucketDays = Math.ceil(days / limit);
  const buckets = Array.from({ length: Math.ceil(days / bucketDays) }, (_, index) => {
    const offset = index * bucketDays;
    return {
      start: addDays(start, offset),
      end: addDays(start, Math.min(days, offset + bucketDays) - 1),
      lessons: 0,
      receivedCents: 0,
    };
  });

  function bucketFor(date) {
    if (!validDate(date) || date < start || date > end) return;
    const offset = (dateMillis(date) - firstDay) / dayMillis;
    return buckets[Math.floor(offset / bucketDays)];
  }

  for (const lesson of completed) {
    const bucket = bucketFor(lesson.date);
    if (bucket) bucket.lessons += 1;
  }
  for (const entry of entries) {
    const bucket = bucketFor(entry.date);
    if (bucket && Number.isSafeInteger(entry.paidCents)) bucket.receivedCents += entry.paidCents;
  }
  return buckets;
}
