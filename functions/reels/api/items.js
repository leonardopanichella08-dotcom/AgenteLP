import { listAll, presignGet, json } from './_store.js';
import { isValidTreatment } from '../src/treatments.js';

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|3gp|avi|mkv|hevc)$/i;

const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// Elenco di tutti i media con cartelle (trattamenti), nome del processo e anteprima.
//   media/<id>/<nome file>         il file
//   tags/<id>/<trattamento>        una voce per ogni cartella in cui sta il file
//   names/<id>/<nome codificato>   nome del processo
//   thumbs/<id>.jpg                anteprima
export async function GET() {
  try {
    const [media, tags, names, thumbs] = await Promise.all([
      listAll('media/'), listAll('tags/'), listAll('names/'), listAll('thumbs/'),
    ]);
    const tagsById = new Map();
    for (const t of tags) {
      const [, id, treatment] = t.key.split('/');
      if (!id || !isValidTreatment(treatment)) continue;
      if (!tagsById.has(id)) tagsById.set(id, []);
      tagsById.get(id).push(treatment);
    }
    const nameById = new Map();
    for (const n of names) {
      const [, id, enc] = n.key.split('/');
      if (id && enc) nameById.set(id, decode(enc));
    }
    const thumbById = new Map();
    for (const t of thumbs) {
      const id = t.key.slice('thumbs/'.length).replace(/\.jpg$/, '');
      thumbById.set(id, t.key);
    }
    const items = await Promise.all(media.map(async (o) => {
      const [, id, ...rest] = o.key.split('/');
      const name = rest.join('/');
      const thumbKey = thumbById.get(id);
      const title = nameById.get(id) || '';
      const ext = (name.match(/\.[^.]+$/) || [''])[0];
      return {
        id,
        name,
        title,
        url: await presignGet(o.key),
        downloadUrl: await presignGet(o.key, title ? title + ext : name),
        thumbUrl: thumbKey ? await presignGet(thumbKey) : null,
        size: o.size,
        uploadedAt: o.lastModified,
        kind: VIDEO_EXT.test(name) ? 'video' : 'image',
        treatments: tagsById.get(id) || [],
      };
    }));
    items.sort((a, b) => a.id.localeCompare(b.id));
    return json({ items });
  } catch (err) {
    console.error('items error:', err);
    return json({ error: err.message }, 500);
  }
}
