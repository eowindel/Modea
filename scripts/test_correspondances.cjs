// Teste les correspondances métier <-> systèmes applicatifs (issue #40) : import d'un catalogue (CSV et base
// Class Architect), orphelins au réimport, correspondances multiples, migration v11 -> v12 et fusion à
// trois versions, avec les vraies fonctions de modea-editeur.html dans jsdom.
// Usage : node scripts/test_correspondances.cjs      Dépendance : jsdom (npm install --prefix scripts jsdom).
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log((ok ? 'OK    ' : 'ECHEC ') + label + (!ok && detail ? ' -- ' + detail : ''));
  if (!ok) failures++;
};
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'modea-corr-'));
  const moto = path.join(tmp, 'moto.db');
  cp.execFileSync('python3', [path.join(root, 'scripts', 'generate_sample_moto_db.py'), moto]);
  const w = new JSDOM(fs.readFileSync(path.join(root, 'modea-editeur.html'), 'utf8'),
    { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/', virtualConsole: new VirtualConsole() }).window;
  await new Promise(r => setTimeout(r, 500));
  const q = sql => w.eval(`exec(${JSON.stringify(sql)})`);
  const $ = id => w.document.getElementById(id);
  w.confirm = () => true;
  w.__b = new Uint8Array(fs.readFileSync(moto));
  await w.eval(`openBytes(__b,'moto.db')`);
  const set = (id, val) => { $(id).value = val; };

  // systèmes
  set('corrSysNom', '3DX'); w.eval('addSysteme()');
  set('corrSysNom', 'SolidWorks'); w.eval('addSysteme()');
  const sid = nom => q(`SELECT id FROM systeme WHERE nom='${nom}'`)[0].id;
  check('systèmes : deux ajoutés', q('SELECT COUNT(*) n FROM systeme')[0].n === 2);
  set('corrSysNom', '3DX'); w.eval('addSysteme()');
  check('systèmes : un nom en double est refusé', q('SELECT COUNT(*) n FROM systeme')[0].n === 2);

  // catalogue SolidWorks par CSV (point-virgule, guillemets, accents, casse des en-têtes)
  w.__csv = 'Nom;Titre;Genre;Type\r\nFORK_LEN;Longueur de fourche;attribut;Real\r\n"FORK ""DIA""";Diamètre;attribut;Real\r\nFourche_Assy;Fourche;classe;\r\n';
  w.eval(`importCatalogue(${sid('SolidWorks')}, rowsToElements(parseCsv(__csv)), 'sw.csv', 'v1')`);
  check('CSV : 3 éléments, dont une classe', q(`SELECT COUNT(*) n FROM element_applicatif WHERE systeme_id=${sid('SolidWorks')}`)[0].n === 3
    && q("SELECT genre FROM element_applicatif WHERE nom='Fourche_Assy'")[0].genre === 'classe');
  check('CSV : guillemets doublés lus', q(`SELECT COUNT(*) n FROM element_applicatif WHERE nom='FORK "DIA"'`)[0].n === 1);
  check('source : fichier et version conservés', q(`SELECT source_fichier f, source_version v FROM systeme WHERE nom='SolidWorks'`)[0].v === 'v1');
  let err = '';
  try { w.eval(`rowsToElements(parseCsv("Titre;Type\\na;b"))`); } catch (e) { err = e.message; }
  check('CSV sans colonne nom : refusé', /nom/.test(err), err);

  // catalogue 3DX depuis une base Class Architect (schéma minimal)
  const ca = bytes => w.eval(`(async()=>{ await ensureSql(); const d=new SQL.Database();
    d.run("CREATE TABLE classification_node(id INTEGER PRIMARY KEY, kind TEXT, technical_name TEXT, parent_id INTEGER, title TEXT, description TEXT)");
    d.run("CREATE TABLE attribute_definition(id INTEGER PRIMARY KEY, technical_name TEXT, data_type TEXT, description TEXT)");
    d.run("CREATE TABLE localized_text(attribute_id INTEGER, locale TEXT, field TEXT, text TEXT)");
    d.run("INSERT INTO classification_node VALUES (1,'LIBRARY','LIB',NULL,'Lib',NULL),(2,'CLASS','Fork',1,'Fourche',NULL),(3,'CLASS','Engine',1,'Moteur',NULL)");
    d.run("INSERT INTO attribute_definition VALUES (1,'ATT_FORK_LEN','real',NULL),(2,'ATT_FORK_DIAM','real',NULL)");
    d.run("INSERT INTO localized_text VALUES (1,'fr','label','Longueur de fourche')");
    ${bytes}
    const out=d.export(); d.close(); return out; })()`);
  w.__ca1 = await ca('');
  const lu = await w.eval(`readClassArchitect(__ca1)`);
  check('Class Architect : classes et attributs lus, bibliothèque ignorée', lu.items.length === 4 && !lu.items.some(i => i.nom === 'LIB'));
  check('Class Architect : titre français de l\'attribut', lu.items.find(i => i.nom === 'ATT_FORK_LEN').titre === 'Longueur de fourche');
  let err2 = '';
  try { await w.eval(`readClassArchitect(__b)`); } catch (e) { err2 = e.message; }
  check('un modèle Modea n\'est pas pris pour une base Class Architect', /Class Architect/.test(err2), err2);
  w.__items = lu.items; w.eval(`importCatalogue(${sid('3DX')}, __items, 'ca.sqlite', 'abc')`);
  check('Class Architect : 4 éléments importés', q(`SELECT COUNT(*) n FROM element_applicatif WHERE systeme_id=${sid('3DX')}`)[0].n === 4);

  // correspondances : une propriété vers plusieurs attributs d'un même système + un autre système
  const pid = q('SELECT id FROM propriete ORDER BY id')[0].id, oid = q('SELECT id FROM objet ORDER BY id')[0].id;
  w.eval(`addCorrespondance(${pid}, ${sid('3DX')}, 'ATT_FORK_LEN'); addCorrespondance(${pid}, ${sid('3DX')}, 'ATT_FORK_DIAM'); addCorrespondance(${pid}, ${sid('SolidWorks')}, 'FORK_LEN')`);
  check('une propriété vise deux attributs d\'un même système', q(`SELECT COUNT(*) n FROM correspondance WHERE propriete_id=${pid}`)[0].n === 3);
  w.eval(`addCorrespondance(${pid}, ${sid('3DX')}, 'ATT_FORK_LEN')`);
  check('doublon refusé', q(`SELECT COUNT(*) n FROM correspondance WHERE propriete_id=${pid}`)[0].n === 3);
  w.eval(`addCorrespondance(${pid}, ${sid('3DX')}, 'Fork')`);
  check('une propriété ne vise pas une classe', q(`SELECT COUNT(*) n FROM correspondance WHERE propriete_id=${pid}`)[0].n === 3);
  set('corrKind', 'objet'); w.eval(`addCorrespondance(${oid}, ${sid('3DX')}, 'Fork')`); set('corrKind', 'propriete');
  check('un objet vise une classe', q(`SELECT COUNT(*) n FROM correspondance WHERE objet_id=${oid}`)[0].n === 1);
  check('contrainte : une seule cible métier', (() => { try { w.eval(`run("INSERT INTO correspondance(objet_id,propriete_id,element_id) VALUES (${oid},${pid},1)")`); return false; } catch (e) { return true; } })());
  w.eval('renderCorrespondances()');
  check('matrice : une colonne par système, des pastilles', $('corrHead').querySelectorAll('th').length === 3 && $('corrBody').querySelectorAll('.corrchip').length === 3);

  // réimport : ATT_FORK_DIAM disparaît -> orphelin, correspondance conservée ; ATT_NEW s'ajoute
  w.__ca2 = await ca(`d.run("DELETE FROM attribute_definition WHERE technical_name='ATT_FORK_DIAM'"); d.run("INSERT INTO attribute_definition VALUES (3,'ATT_NEW','string',NULL)");`);
  w.__items2 = (await w.eval(`readClassArchitect(__ca2)`)).items;
  w.eval(`importCatalogue(${sid('3DX')}, __items2, 'ca2.sqlite', 'def')`);
  check('réimport : élément disparu marqué orphelin', q("SELECT orphelin o FROM element_applicatif WHERE nom='ATT_FORK_DIAM'")[0].o === 1
    && q("SELECT orphelin o FROM element_applicatif WHERE nom='ATT_FORK_LEN'")[0].o === 0);
  check('réimport : correspondance conservée, nouvel élément ajouté',
    q(`SELECT COUNT(*) n FROM correspondance WHERE propriete_id=${pid}`)[0].n === 3 && q("SELECT COUNT(*) n FROM element_applicatif WHERE nom='ATT_NEW'")[0].n === 1);
  check('réimport : version de la source mise à jour', q(`SELECT source_version v FROM systeme WHERE nom='3DX'`)[0].v === 'def');
  w.eval('renderCorrespondances()');
  check('matrice : pastille orpheline signalée', $('corrBody').querySelectorAll('.corrchip.orph').length === 1);
  w.__ca1b = w.__ca1; w.__items = lu.items; w.eval(`importCatalogue(${sid('3DX')}, __items, 'ca.sqlite', 'abc')`);
  check('réimport : un élément revenu n\'est plus orphelin', q("SELECT orphelin o FROM element_applicatif WHERE nom='ATT_FORK_DIAM'")[0].o === 0);

  // suppression d'une propriété : ses correspondances partent avec elle
  w.eval(`deleteProp(${pid})`);
  check('suppression d\'une propriété : correspondances retirées', q('SELECT COUNT(*) n FROM correspondance WHERE propriete_id IS NOT NULL')[0].n === 0);

  // fusion à trois versions : correspondances ajoutées des deux côtés s'additionnent
  const r = w.eval(`(()=>{ const base=exportDb();
    const lier=(d,o,s,e)=>d.run("INSERT INTO correspondance(objet_id,element_id) SELECT o.id,e.id FROM objet o, element_applicatif e WHERE o.nom=? AND e.nom=? AND e.systeme_id=(SELECT id FROM systeme WHERE nom=?)",[o,e,s]);
    const mine=new SQL.Database(base), theirs=new SQL.Database(base);
    const nom=exec("SELECT nom FROM objet ORDER BY id LIMIT 1 OFFSET 1")[0].nom;
    lier(mine,nom,'3DX','Engine'); lier(theirs,nom,'3DX','Fork');
    const m=mergeModels(base,mine,theirs.export(),null,'Bob');
    const n=m.db ? m.db.exec("SELECT COUNT(*) FROM correspondance WHERE objet_id=(SELECT id FROM objet WHERE nom='"+nom.replace(/'/g,"''")+"')")[0].values[0][0] : -1;
    return JSON.stringify({c:m.conflicts.length, w:m.warnings, n, resume:glChanges(base,mine)}); })()`);
  const m = JSON.parse(r);
  check('fusion : correspondances des deux côtés conservées, sans conflit', m.c === 0 && m.n === 2, r);
  check('résumé des modifications : correspondance mentionnée', m.resume.join().includes('1 correspondance ajoutée'), m.resume.join());

  // migration v11 -> v12
  w.__b = new Uint8Array(fs.readFileSync(moto));
  await w.eval(`(async()=>{ await ensureSql(); const d=new SQL.Database(__b);
    d.run("DROP TABLE element_membre"); d.run("DROP TABLE correspondance"); d.run("DROP TABLE element_applicatif"); d.run("DROP TABLE systeme"); d.run("PRAGMA user_version=11");
    await openBytes(d.export(),'v11.db'); d.close(); })()`);
  check('migration v11 -> v12 : version, tables, uid',
    q('PRAGMA user_version')[0].user_version === w.eval('SCHEMA_VERSION')
    && ['systeme', 'element_applicatif', 'element_membre', 'correspondance'].every(t => q(`SELECT 1 n FROM pragma_table_info('${t}') WHERE name='uid'`).length === 1));
  set('corrSysNom', 'Test'); w.eval('addSysteme()');
  check('migration : un système s\'ajoute avec son uid', q('SELECT uid FROM systeme')[0].uid.length === 32);

  // groupes d'attributs (issues #42 et #43) : un attribut partagé, réimport, héritage et panneau du diagramme
  set('corrSysNom', 'PLM'); w.eval('addSysteme()');
  const plm = q("SELECT id FROM systeme WHERE nom='PLM'")[0].id;
  const imp = csv => { w.__g = csv; w.eval(`importCatalogue(${plm}, rowsToElements(parseCsv(__g)), 'g.csv', '')`); };
  const membres = () => q(`SELECT g.nom||'/'||a.nom x, m.uid FROM element_membre m JOIN element_applicatif g ON g.id=m.groupe_id JOIN element_applicatif a ON a.id=m.attribut_id WHERE g.systeme_id=${plm} ORDER BY x`);
  imp('groupe;attribut;titre\nPiece;masse;Masse brute\nAssemblage;masse;\nPiece;matiere;\n');
  check('groupes : un attribut partagé est gardé dans chaque groupe', membres().map(m => m.x).join() === 'Assemblage/masse,Piece/masse,Piece/matiere', JSON.stringify(membres()));
  const uidAvant = membres()[1].uid;
  imp('groupe;attribut\nPiece;masse\nAssemblage;masse\n');
  check('groupes : réimport retire le rattachement disparu sans changer les uid restants', membres().map(m => m.x).join() === 'Assemblage/masse,Piece/masse' && membres()[1].uid === uidAvant);
  imp('nom;genre;parent\nBase;groupe;\nPiece;groupe;Base\ncode;attribut;Base\nmasse;attribut;Piece\n');
  const o2 = q('SELECT id,nom FROM objet ORDER BY id')[0], p2 = q('SELECT id,nom FROM propriete ORDER BY id')[0];
  w.eval(`addCorrespondance(${p2.id}, ${plm}, 'masse')`);
  set('corrKind', 'objet'); w.eval(`addCorrespondance(${o2.id}, ${plm}, 'Piece')`); set('corrKind', 'propriete');
  const c = w.eval('correspondancesByObjet()')[o2.id].find(x => x.systeme === 'PLM');
  check('panneau : attributs du groupe et hérités, avec le libellé métier',
    c.attributs.map(a => a.nom + ':' + a.herite + ':' + a.metier.join()).join('|') === `masse::${p2.nom}|code:Base:`, JSON.stringify(c));
  const html = w.eval(`buildCorrDetailHtml(correspondancesByObjet()[${o2.id}])`);
  check('panneau : système, groupe et libellé affichés', html.includes('PLM') && html.includes('groupe « Piece »') && html.includes('→ ' + p2.nom));
  w.__ca3 = await ca(`d.run("CREATE TABLE class_attribute(class_id INTEGER, attribute_id INTEGER)"); d.run("INSERT INTO class_attribute VALUES (2,1),(3,1),(2,2)");`);
  const lu3 = await w.eval(`readClassArchitect(__ca3)`);
  check('Class Architect : classes de chaque attribut lues',
    [...lu3.items.find(i => i.nom === 'ATT_FORK_LEN').groupes].sort().join() === 'Engine,Fork');

  // migration v12 -> v13
  w.__b = new Uint8Array(fs.readFileSync(moto));
  await w.eval(`(async()=>{ const d=new SQL.Database(__b); d.run("DROP TABLE element_membre"); d.run("PRAGMA user_version=12");
    await openBytes(d.export(),'v12.db'); d.close(); })()`);
  check('migration v12 -> v13 : version, table, uid',
    q('PRAGMA user_version')[0].user_version === w.eval('SCHEMA_VERSION') && q("SELECT 1 n FROM pragma_table_info('element_membre') WHERE name='uid'").length === 1);

  console.log(failures ? failures + ' échec(s)' : 'Tout est OK');
  process.exit(failures ? 1 : 0);
})();
