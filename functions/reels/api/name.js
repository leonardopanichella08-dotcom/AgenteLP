import { listAll, putSmall, deleteKeys, ID_RE, json } from './_store.js';

// Nome del processo mostrato al posto del nome del file (e usato negli ZIP).
//   POST { id, name }   (name vuoto = togli)
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  if (!ID_RE.test(body.id || '')) return json({ error: 'id non valido' }, 400);
  const name = String(body.name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  try {
    const prefix = `names/${body.id}/`;
    const existing = (await listAll(prefix)).map((o) => o.key);
    const target = name ? prefix + encodeURIComponent(name) : null;
    const stale = existing.filter((k) => k !== target);
    if (stale.length) await deleteKeys(stale);
    if (target && !existing.includes(target)) await putSmall(target, '1');
    return json({ id: body.id, title: name });
  } catch (err) {
    console.error('name error:', err);
    return json({ error: err.message }, 500);
  }
}
