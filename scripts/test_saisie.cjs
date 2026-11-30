// Teste les vues de saisie saisie_* (issue #35) : présentes dans un nouveau modèle, ajoutées à l'ouverture
// d'un modèle qui ne les a pas, identiques à saisie.sql, et sans toucher à une vraie table du même nom.
// Usage : node scripts/test_saisie.cjs      Dépendance : jsdom (npm install --prefix scripts jsdom).
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log((ok ? 'OK    ' : 'ECHEC ') + label + (!ok && detail ? ' -- ' + detail : ''));
  if (!ok) failures++;
};
(async () => {
  const w = new JSDOM(fs.readFileSync(path.join(root, 'modea-editeur.html'), 'utf8'),
    { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/', virtualConsole: new VirtualConsole() }).window;
  await new Promise(r => setTimeout(r, 500));
  w.confirm = () => true;
  const q = sql => w.eval(`exec(${JSON.stringify(sql)})`);
  const objets = () => q("SELECT type||' '||name||' '||sql s FROM sqlite_master WHERE name LIKE '%saisie_%' ORDER BY name").map(r => r.s);
  const ouvrir = async bytes => { w.__b = bytes; return w.eval(`openBytes(__b,'x.db')`); };
  const saisir = () => {
    w.eval('exportDb()'); // comme après un enregistrement
    for (const sql of ["INSERT INTO saisie_objet(nom,domaine,classe) VALUES ('A','D','C')", "INSERT INTO saisie_propriete(nom) VALUES ('p')",
      "INSERT INTO saisie_applicabilite(objet,propriete) VALUES ('A','p')", "INSERT INTO saisie_relation(source,cible) VALUES ('A','A')",
      "UPDATE saisie_objet SET definition='def' WHERE nom='A'"]) w.eval(`run(${JSON.stringify(sql)})`);
    return q("SELECT (SELECT COUNT(*) FROM applicabilite)+(SELECT COUNT(*) FROM relation) n")[0].n === 2
      && q("SELECT definition d FROM objet WHERE nom='A'")[0].d === 'def';
  };

  check('copie embarquée identique à saisie.sql',
    w.eval('SCHEMA_SAISIE').trim() === fs.readFileSync(path.join(root, 'saisie.sql'), 'utf8').trim());
  const attendus = (fs.readFileSync(path.join(root, 'saisie.sql'), 'utf8').match(/^CREATE (VIEW|TRIGGER) /gm) || []).length;

  await w.eval('newModel()');
  check('nouveau modèle : toutes les vues et leurs triggers', objets().length === attendus, objets().length + '/' + attendus);
  const reference = objets().join('\n');
  check('nouveau modèle : la saisie par les vues alimente les tables', saisir());

  // modèle tel que créé par « Nouveau modèle » jusqu'à la v0.17 : schéma courant, sans les vues
  await w.eval('newModel()');
  q("SELECT name FROM sqlite_master WHERE type='view' AND name LIKE 'saisie_%'").forEach(r => w.eval(`run('DROP VIEW ${r.name}')`));
  const ancien = w.eval('exportDb()');
  let rep = await ouvrir(ancien);
  check('ouverture : vues ajoutées et modèle marqué à enregistrer', rep.vues === attendus && w.eval('dirty') === true);
  check('ouverture : définitions identiques à celles d\'un nouveau modèle', objets().join('\n') === reference);
  check('ouverture : la saisie fonctionne', saisir());
  rep = await ouvrir(w.eval('exportDb()'));
  check('réouverture : rien à ajouter, rien à enregistrer', rep.vues === 0 && w.eval('dirty') === false);

  // une vraie table porte le nom d'une vue : laissée intacte
  await ouvrir(ancien);
  w.eval(`run('DROP VIEW saisie_objet')`); w.eval(`run('CREATE TABLE saisie_objet(nom TEXT)')`); w.eval(`run("INSERT INTO saisie_objet VALUES ('perdu')")`);
  await ouvrir(w.eval('exportDb()'));
  check('table homonyme : conservée avec ses lignes',
    q("SELECT type t FROM sqlite_master WHERE name='saisie_objet'")[0].t === 'table' && q('SELECT nom FROM saisie_objet')[0].nom === 'perdu');
  check('table homonyme : signalée à l\'utilisateur', w.document.body.textContent.includes('saisie_objet est une table ordinaire'));
  check('table homonyme : les autres vues sont là', q("SELECT COUNT(*) n FROM sqlite_master WHERE type='view' AND name LIKE 'saisie_%'")[0].n === 7);

  // fusion : la version distante n'a pas les vues
  await w.eval('newModel()');
  w.__t = ancien;
  const n = w.eval(`(()=>{ const r=mergeModels(__t, db, __t, null, 'x');
    const n=r.db.exec("SELECT COUNT(*) FROM sqlite_master WHERE name LIKE '%saisie_%'")[0].values[0][0]; r.db.close(); return n; })()`);
  check('fusion : les vues sont présentes dans le résultat', n === attendus, String(n));

  console.log(failures ? `\n${failures} échec(s)` : '\nTout est OK');
  process.exit(failures ? 1 : 0);
})();
