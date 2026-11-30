import { listAll, deleteKeys, ID_RE, json } from './_store.js';

// Elimina definitivamente un media con cartelle, nome e anteprima (es. file caricato per errore).
export async function POST(request) {
  const { id } = await request.json().catch(() => ({}));
  if (!ID_RE.test(id || '')) return json({ error: 'id non valido' }, 400);
  try {
    const lists = await Promise.all([
      listAll(`media/${id}/`), listAll(`tags/${id}/`), listAll(`names/${id}/`), listAll(`thumbs/${id}.jpg`),
    ]);
    await deleteKeys(lists.flat().map((o) => o.key));
    return json({ ok: true });
  } catch (err) {
    return json({ error: err.message }, 500);
  }
}
