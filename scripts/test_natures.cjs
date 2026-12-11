// Teste les sous-natures (issue #38) : référentiel, filtre de la liste et du diagramme, nettoyage,
// migration v14 -> v15, RDF et fusion à trois versions, avec les vraies fonctions de modea-editeur.html
// dans jsdom. Usage : node scripts/test_natures.cjs   Dépendance : jsdom (npm install --prefix scripts jsdom).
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
  const $ = id => w.document.getElementById(id);
  const q = sql => w.eval(`exec(${JSON.stringify(sql)})`);
  const ev = code => w.eval(code);
  w.confirm = () => true;
  await ev(`(async()=>{ await ensureSql(); const d=new SQL.Database(); d.run(SCHEMA_SQL_TEST); await openBytes(d.export(),'n.db'); })()`
    .replace('SCHEMA_SQL_TEST', JSON.stringify(fs.readFileSync(path.join(root, 'metamodele.sql'), 'utf8'))));

  // « Équipement » créé avant « Produit » : l'enfant a l'identifiant le plus petit
  ev(`run("INSERT INTO classe_objet(nom) VALUES ('Équipement')"); run("INSERT INTO classe_objet(nom) VALUES ('Fiche')")`);
  const nid = nom => q(`SELECT id FROM classe_objet WHERE nom='${nom}'`)[0].id;
  const parent = nom => (q(`SELECT p.nom n FROM classe_objet c JOIN classe_objet p ON p.id=c.parent_id WHERE c.nom='${nom}'`)[0] || {}).n || null;
  $('refNatureNom').value = 'Produit'; ev('addNature()');
  const sel = $('ref_classe_body').querySelector(`select[data-nature-parent="${nid('Équipement')}"]`);
  sel.value = String(nid('Produit')); sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  check('référentiel : parente choisie dans la liste', parent('Équipement') === 'Produit', parent('Équipement'));
  ev(`setNatureParent(${nid('Produit')}, ${nid('Équipement')})`);
  check('référentiel : boucle refusée', parent('Produit') === null && parent('Équipement') === 'Produit');
  ev(`run("INSERT INTO objet(nom,classe_id) VALUES ('Pompe',${nid('Équipement')})"); run("INSERT INTO objet(nom,classe_id) VALUES ('Doc',${nid('Fiche')})"); run("INSERT INTO objet(nom) VALUES ('Libre')"); refreshAll()`);
  check('référentiel : parente non supprimable', $('ref_classe_body').querySelector(`button[data-id="${nid('Produit')}"]`).disabled);

  const liste = () => [...$('mgObjBody').querySelectorAll('.mgname')].map(e => e.textContent).join();
  check('liste : parente proposée et indentation', [...$('mgObjNature').options].map(o => o.textContent).join('|') === 'Toutes natures|— sans nature|Fiche|Produit|   Équipement',
    [...$('mgObjNature').options].map(o => o.textContent).join('|'));
  $('mgObjNature').value = 'Produit'; ev('renderMgObjets()');
  check('liste : filtrer la parente montre la sous-nature, avec le chemin', liste() === 'Pompe' && $('mgObjBody').textContent.includes('Produit › Équipement'), liste());
  $('mgObjNature').value = '— sans nature'; ev('renderMgObjets()');
  check('liste : sans nature', liste() === 'Libre', liste());

  // nettoyage : une parente utile reste, une branche entièrement vide part
  ev(`run("INSERT INTO classe_objet(nom) VALUES ('Vide')"); run("INSERT INTO classe_objet(nom,parent_id) VALUES ('Vide fils',(SELECT id FROM classe_objet WHERE nom='Vide'))"); cleanUnusedRef()`);
  check('nettoyage : garde la parente, retire la branche vide', q('SELECT nom FROM classe_objet ORDER BY id').map(r => r.nom).join() === 'Équipement,Fiche,Produit',
    q('SELECT nom FROM classe_objet').map(r => r.nom).join());

  const ttl = ev('buildTurtle("http://example.org/m#")');
  check('RDF : skos:broader', /skos:broader :\w+ \./.test(ttl));

  // migration d'un modèle v14
  await ev(`(async()=>{ window.__v15=exportDb(); const d=new SQL.Database(__v15); d.run("ALTER TABLE classe_objet DROP COLUMN parent_id"); d.run("PRAGMA user_version=14"); await openBytes(d.export(),'v14.db'); })()`);
  check('migration v14 -> v15 : version et colonne', q('PRAGMA user_version')[0].user_version === 15 && q("SELECT 1 n FROM pragma_table_info('classe_objet') WHERE name='parent_id'").length === 1);

  // fusion : j'ajoute une parente créée après son enfant, et un objet qui s'en sert ; l'autre ajoute un domaine
  const merge = (setup, mine, theirs) => ev(`(()=>{ const base=new SQL.Database(__v15); base.run(${JSON.stringify(setup)}); const b=base.export();
    const m=new SQL.Database(b), t=new SQL.Database(b); m.run('PRAGMA foreign_keys=ON'); m.run(${JSON.stringify(mine)}); t.run(${JSON.stringify(theirs)});
    const r=mergeModels(b, m, t.export(), null, 'Bob');
    const get=s=>(r.db.exec(s)[0]||{values:[]}).values.map(v=>v.join('>')).join();
    return { warnings:r.warnings, conflicts:r.conflicts.length, liens:get("SELECT c.nom, p.nom FROM classe_objet c JOIN classe_objet p ON p.id=c.parent_id ORDER BY c.nom"),
      objs:get("SELECT o.nom, c.nom FROM objet o JOIN classe_objet c ON c.id=o.classe_id WHERE o.nom='Neuf'") }; })()`);
  const id = n => `(SELECT id FROM classe_objet WHERE nom='${n}')`;
  let r = merge('SELECT 1',
    `INSERT INTO classe_objet(nom) VALUES ('Enfant'); INSERT INTO classe_objet(nom) VALUES ('Mère'); UPDATE classe_objet SET parent_id=${id('Mère')} WHERE nom='Enfant'; INSERT INTO objet(nom,classe_id) VALUES ('Neuf',${id('Enfant')})`,
    `INSERT INTO domaine(nom) VALUES ('Autre')`);
  check('fusion : enfant et parente ajoutés, rien perdu', r.liens.includes('Enfant>Mère') && r.objs === 'Neuf>Enfant' && !r.warnings.length, JSON.stringify(r));
  r = merge('SELECT 1',
    `INSERT INTO classe_objet(nom) VALUES ('Enfant'); INSERT INTO classe_objet(nom) VALUES ('Mère'); UPDATE classe_objet SET parent_id=${id('Mère')} WHERE nom='Enfant'`,
    `INSERT INTO classe_objet(nom) VALUES ('X'); INSERT INTO classe_objet(nom) VALUES ('Mère')`);
  check('fusion : parente créée des deux côtés', r.liens.includes('Enfant>Mère') && !r.warnings.length, JSON.stringify(r));
  r = merge(`INSERT INTO classe_objet(nom) VALUES ('A'); INSERT INTO classe_objet(nom) VALUES ('B')`,
    `UPDATE classe_objet SET parent_id=${id('B')} WHERE nom='A'`, `UPDATE classe_objet SET parent_id=${id('A')} WHERE nom='B'`);
  check('fusion : boucle évitée et signalée', r.liens.includes('B>A') && !r.liens.includes('A>B') && r.warnings.length === 1, JSON.stringify(r));

  console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
  process.exit(failures ? 1 : 0);
})();
