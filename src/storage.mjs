import { initialState, legacySubjectCatalog } from './domain.mjs';

const collections = ['students', 'schools', 'contacts', 'lessons', 'blocks', 'payments', 'billingCharges', 'fixedSeries'];

function separateContactOwners(state) {
  const contacts = new Map(state.contacts.map(contact => [contact.id, contact]));

  function claimContact(id, studentId) {
    const contact = contacts.get(id);
    if (!contact || !studentId) return id;
    contact.studentId ||= studentId;
    if (contact.studentId === studentId) return id;

    // Keep the same ID across reads until an ordinary write saves the copy.
    const copyId = `legacy-contact:${encodeURIComponent(id)}:${encodeURIComponent(studentId)}`;
    if (!contacts.has(copyId)) {
      const copy = { ...contact, id: copyId, studentId };
      contacts.set(copyId, copy);
      state.contacts.push(copy);
    }
    return copyId;
  }

  for (const student of state.students) {
    if (Array.isArray(student.contactIds)) {
      student.contactIds = student.contactIds.map(id => claimContact(id, student.id));
    }
    if (student.financialContactId) {
      student.financialContactId = claimContact(student.financialContactId, student.id);
    }
    if (student.contactTypes && typeof student.contactTypes === 'object') {
      student.contactTypes = Object.fromEntries(Object.entries(student.contactTypes).map(([id, type]) =>
        [claimContact(id, student.id), type]));
    }
  }
  for (const lesson of state.lessons) {
    if (lesson.payerContactId) {
      lesson.payerContactId = claimContact(lesson.payerContactId, lesson.studentId);
    }
  }
}

export async function readState(db) {
  const { results } = await db.prepare(
    'SELECT m.revision, m.request_id, r.collection, r.body FROM agenda_metadata m LEFT JOIN agenda_records r ON 1 = 1 WHERE m.id = 1 ORDER BY r.rowid'
  ).all();
  if (!results.length) throw new Error('Agenda database has no metadata');
  const state = initialState();
  const records = new Map();
  for (const row of results) {
    if (!row.collection) continue;
    const value = JSON.parse(row.body);
    if (row.collection === 'settings') {
      state.settings = value;
      records.set('settings/main', row.body);
    } else if (collections.includes(row.collection)) {
      state[row.collection].push(value);
      records.set(row.collection + '/' + value.id, row.body);
    }
  }
  if (!records.has('settings/main') || !Array.isArray(state.settings.subjects)) {
    state.settings.subjects = legacySubjectCatalog(state.lessons);
  }
  separateContactOwners(state);
  return { state, records, revision: results[0].revision, token: results[0].request_id };
}

export async function commitState(db, previous, requestId) {
  const { state, records, revision } = previous;
  const token = crypto.randomUUID();
  const entries = [['settings', 'main', JSON.stringify(state.settings)]];
  for (const collection of collections) {
    for (const value of state[collection]) entries.push([collection, value.id, JSON.stringify(value)]);
  }
  const upserts = [];
  for (const entry of entries) {
    const [collection, id, body] = entry;
    const key = collection + '/' + id;
    if (records.get(key) !== body) upserts.push(entry);
    records.delete(key);
  }
  const removals = [...records.keys()].map((key) => key.split('/'));
  const updates = [
    db.prepare('UPDATE agenda_metadata SET revision = revision + 1, write_token = ?, request_id = ? WHERE id = 1 AND revision = ?').bind(token, requestId, revision)
  ];
  if (upserts.length) {
    updates.push(db.prepare(
      'INSERT INTO agenda_records (collection,id,body) ' +
      'SELECT json_extract(value,\'$[0]\'),json_extract(value,\'$[1]\'),json_extract(value,\'$[2]\') FROM json_each(?) ' +
      'WHERE (SELECT write_token FROM agenda_metadata WHERE id = 1) = ? ' +
      'ON CONFLICT(collection,id) DO UPDATE SET body = excluded.body'
    ).bind(JSON.stringify(upserts), token));
  }
  if (removals.length) {
    updates.push(db.prepare(
      'DELETE FROM agenda_records WHERE (collection,id) IN (SELECT json_extract(value,\'$[0]\'),json_extract(value,\'$[1]\') FROM json_each(?)) ' +
      'AND (SELECT write_token FROM agenda_metadata WHERE id = 1) = ?'
    ).bind(JSON.stringify(removals), token));
  }
  const [version] = await db.batch(updates);
  return version.meta.changes === 1;
}
