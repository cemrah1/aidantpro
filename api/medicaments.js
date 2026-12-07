// Base de données publique des médicaments (ANSM / HAS / Assurance Maladie).
// Données ouvertes : https://base-donnees-publique.medicaments.gouv.fr/telechargement
// Lecture seule, aucune donnée patient ne transite ici.
const BASE = 'https://base-donnees-publique.medicaments.gouv.fr/download/file/';
const INFO = 'https://base-donnees-publique.medicaments.gouv.fr/download/CIS_InfoImportantes.txt';
const TTL = 12 * 3600 * 1000;
let cache = null, loading = null;

function decode(buf) {
  const u = new TextDecoder('utf-8').decode(buf);
  return u.includes('�') ? new TextDecoder('windows-1252').decode(buf) : u;
}
async function getFile(url, optional) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return decode(await r.arrayBuffer());
  } catch (e) { if (optional) return ''; throw e; }
}
const rows = t => t.split(/\r?\n/).filter(Boolean).map(l => l.split('\t').map(c => c.trim()));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function load() {
  if (cache && Date.now() - cache.at < TTL) return cache;
  if (loading) return loading;
  loading = (async () => {
    const [spec, compo, cip, info] = await Promise.all([
      getFile(BASE + 'CIS_bdpm.txt'), getFile(BASE + 'CIS_COMPO_bdpm.txt'),
      getFile(BASE + 'CIS_CIP_bdpm.txt', true), getFile(INFO, true)
    ]);
    const db = new Map();
    for (const c of rows(spec)) {
      if (!/^\d{8}$/.test(c[0])) continue;
      db.set(c[0], { cis: c[0], nom: c[1], forme: c[2], voies: c[3], amm: c[4], commercialise: /commercialis/i.test(c[6] || '') && !/non/i.test(c[6] || ''), etat: c[6], alerte: c[8] || '', titulaire: c[10], surveillance: /oui/i.test(c[11] || ''), sa: [], pres: [], infos: [], k: norm(c[1]) });
    }
    for (const c of rows(compo)) {
      const m = db.get(c[0]); if (!m || (c[6] || '').toUpperCase() !== 'SA') continue;
      if (!m.sa.some(s => s.nom === c[3])) m.sa.push({ code: c[2], nom: c[3], dosage: c[4], ref: c[5] });
    }
    for (const c of rows(cip)) {
      const m = db.get(c[0]); if (!m || m.pres.length > 5) continue;
      m.pres.push({ libelle: c[2], etat: c[4], taux: c[8] || '', prix: c[10] || c[9] || '' });
    }
    for (const c of rows(info)) {
      const m = db.get(c[0]); if (!m) continue;
      const txt = (c[3] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const href = ((c[3] || '').match(/href=['"]([^'"]+)/) || [])[1] || '';
      if (txt) m.infos.push({ debut: c[1], fin: c[2], texte: txt.slice(0, 400), lien: /^https:\/\//.test(href) ? href : '' });
    }
    for (const m of db.values()) m.k += ' ' + norm(m.sa.map(s => s.nom).join(' '));
    cache = { db, at: Date.now() }; loading = null; return cache;
  })().catch(e => { loading = null; throw e; });
  return loading;
}
const pub = m => ({ cis: m.cis, nom: m.nom, forme: m.forme, voies: m.voies, amm: m.amm, commercialise: m.commercialise, etat: m.etat, alerte: m.alerte, titulaire: m.titulaire, surveillance: m.surveillance, substances: m.sa, presentations: m.pres, infos: m.infos.slice(-5), lien: 'https://base-donnees-publique.medicaments.gouv.fr/medicament/' + m.cis + '/extrait' });

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const url = new URL(req.url, 'http://x');
    const q = (url.searchParams.get('q') || '').slice(0, 80);
    const cis = (url.searchParams.get('cis') || '').split(',').filter(x => /^\d{8}$/.test(x)).slice(0, 30);
    if (!q && !cis.length) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'Paramètre q ou cis requis' })); }
    const { db, at } = await load();
    let out;
    if (cis.length) out = cis.map(c => db.get(c)).filter(Boolean).map(pub);
    else {
      const terms = norm(q).split(/\s+/).filter(t => t.length > 1);
      if (!terms.length) out = [];
      else {
        const hits = [];
        for (const m of db.values()) if (terms.every(t => m.k.includes(t))) hits.push(m);
        hits.sort((a, b) => (b.commercialise - a.commercialise) || (a.k.startsWith(terms[0]) ? -1 : 0) - (b.k.startsWith(terms[0]) ? -1 : 0) || a.nom.length - b.nom.length);
        out = hits.slice(0, 15).map(pub);
      }
    }
    res.setHeader('Cache-Control', 'public, s-maxage=43200, stale-while-revalidate=86400');
    res.end(JSON.stringify({ source: 'Base de données publique des médicaments', majLe: new Date(at).toISOString(), resultats: out }));
  } catch (e) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Base publique des médicaments indisponible pour le moment' }));
  }
};
