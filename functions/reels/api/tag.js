import { listAll, putSmall, deleteKeys, ID_RE, json } from './_store.js';
import { isValidTreatment, DISCARD } from '../src/treatments.js';

// Mette o toglie un file da una cartella (trattamento). Un file può stare in
// più cartelle; "Da scartare" invece esclude tutte le altre.
//   POST { id, treatment, on: true|false }
export async function POST(request) {
  const { id, treatment, on } = await request.json().catch(() => ({}));
  if (!ID_RE.test(id || '')) return json({ error: 'id non valido' }, 400);
  if (!isValidTreatment(treatment)) return json({ error: 'trattamento non valido' }, 400);
  try {
    const prefix = `tags/${id}/`;
    const target = prefix + treatment;
    const existing = (await listAll(prefix)).map((o) => o.key);
    let remove = [];
    if (!on) {
      remove = existing.filter((k) => k === target);
    } else if (treatment === DISCARD.id) {
      remove = existing.filter((k) => k !== target);
    } else {
      remove = existing.filter((k) => k === prefix + DISCARD.id);
    }
    if (remove.length) await deleteKeys(remove);
    if (on && !existing.includes(target)) await putSmall(target, '1');
    const now = existing.filter((k) => !remove.includes(k));
    if (on && !now.includes(target)) now.push(target);
    return json({ id, treatments: now.map((k) => k.slice(prefix.length)) });
  } catch (err) {
    console.error('tag error:', err);
    return json({ error: err.message }, 500);
  }
}
