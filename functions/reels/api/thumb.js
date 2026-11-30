import { presignPut, ID_RE, json } from './_store.js';

// URL firmato per caricare l'anteprima JPEG di un file (generata nel browser).
export async function POST(request) {
  const { id, size } = await request.json().catch(() => ({}));
  if (!ID_RE.test(id || '')) return json({ error: 'id non valido' }, 400);
  if (!(size > 0 && size < 2 * 1024 * 1024)) return json({ error: 'anteprima non valida' }, 400);
  try {
    return json({ url: await presignPut(`thumbs/${id}.jpg`, 'image/jpeg') });
  } catch (err) {
    return json({ error: err.message }, 500);
  }
}
