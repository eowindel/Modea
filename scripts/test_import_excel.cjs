// Teste l'import Excel (issue #36) avec les vraies fonctions de modea-editeur.html dans jsdom.
// Les classeurs sont fabriqués ici (zip + XML) : chaînes partagées et en ligne, nombres, trous, erreurs.
// Usage : node scripts/test_import_excel.cjs      Dépendance : jsdom (npm install --prefix scripts jsdom).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.resolve(__dirname, '..');
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log((ok ? 'OK    ' : 'ECHEC ') + label + (!ok && detail ? ' -- ' + detail : ''));
  if (!ok) failures++;
};

function zip(files) {
  const parts = [], dir = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, n, data); dir.push(central, n); offset += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(d.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, d, end]));
}
// sheets : {nom: [[cellules…]…]} ; null = cellule absente, {err:true} = erreur Excel, texte préfixé « ~ » = en ligne
function xlsx(sheets) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const shared = [], files = {}; const names = Object.keys(sheets);
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  names.forEach((name, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet ${ns}><sheetData>` + sheets[name].map((row, r) =>
      `<row r="${r + 1}">` + row.map((v, c) => {
        const ref = `r="${String.fromCharCode(65 + c)}${r + 1}"`;
        if (v == null) return '';
        if (v.err) return `<c ${ref} t="e"><v>#REF!</v></c>`;
        if (typeof v === 'number') return `<c ${ref}><v>${v}</v></c>`;
        if (v.startsWith('~')) return `<c ${ref} t="inlineStr"><is><t>${esc(v.slice(1))}</t></is></c>`;
        shared.push(v); return `<c ${ref} t="s"><v>${shared.length - 1}</v></c>`;
      }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  });
  files['xl/workbook.xml'] = `<workbook ${ns}><sheets>` + names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>';
  files['xl/_rels/workbook.xml.rels'] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    names.map((n, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="${i ? '' : '/xl/'}worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>';
  files['xl/sharedStrings.xml'] = `<sst ${ns}>` + shared.map(s => `<si><r><t>${esc(s.slice(0, 1))}</t></r><r><t xml:space="preserve">${esc(s.slice(1))}</t></r></si>`).join('') + '</sst>';
  return zip(files);
}

(async () => {
  const w = new JSDOM(fs.readFileSync(path.join(root, 'modea-editeur.html'), 'utf8'),
    { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/', virtualConsole: new VirtualConsole() }).window;
  Object.assign(w, { DecompressionStream, TextDecoder }); // absents de jsdom, présents dans les navigateurs
  await new Promise(r => setTimeout(r, 500));
  w.confirm = () => true;
  const q = sql => w.eval(`exec(${JSON.stringify(sql)})`);
  const n = t => q(`SELECT COUNT(*) n FROM ${t}`)[0].n;
  const importer = async sheets => { w.__x = xlsx(sheets); return w.eval(`importXlsx(__x,'t.xlsx')`); };
  const total = (r, k) => r.parts.reduce((s, p) => s + p[k], 0);
  await w.eval('newModel()');

  // onglets et colonnes dans l'ordre du modèle joint à l'issue : relations avant propriétés et affectations
  const classeur = {
    saisie_objet: [['classe', 'nom', 'définition', 'domaine'], ['Produit', 'Moto', 'Deux roues', 'Vente'], [null, '~Roue'], [], ['Produit', 42], [null, null, 'sans nom']],
    saisie_relation: [['source', 'cible', 'type', 'relation'], ['Moto', 'Roue', 'Agrégation', 'comporte'], ['Moto', 'Moto', null, 'remplace'],
      ['Moto', 'Inconnu', null, 'x'], ['Moto', 'Roue', 'héritage', 'verbe_fantome'], ['Roue', 'Roue', 'generalisation', 'verbe_annule']],
    saisie_propriete: [['nom', 'description', 'type'], ['couleur', 'Teinte', null], ['poids', null, 'Décimal'], ['etat', null, 'enum']],
    saisie_applicabilite: [['objet', 'propriete'], ['Moto', 'couleur'], ['Moto', 'poids'], ['Moto', 'etat'], [{ err: true }, 'poids']]
  };
  let r = await importer(classeur);
  check('objets créés (chaîne en ligne, nombre, ligne vide ignorée)', n('objet') === 3 && q("SELECT COUNT(*) n FROM objet WHERE nom IN ('Moto','Roue','42')")[0].n === 3);
  check('nature, domaine et définition rattachés', q(`SELECT c.nom||'/'||d.nom||'/'||o.definition s FROM objet o JOIN classe_objet c ON c.id=o.classe_id JOIN domaine d ON d.id=o.domaine_id WHERE o.nom='Moto'`)[0].s === 'Produit/Vente/Deux roues');
  check('propriétés : type par défaut et type accentué', q("SELECT group_concat(nom||':'||type) s FROM (SELECT nom,type FROM propriete ORDER BY nom)")[0].s === 'couleur:texte,poids:decimal');
  check('affectations créées', n('applicabilite') === 2);
  check('relations : type normalisé et association par défaut', q("SELECT group_concat(type) s FROM (SELECT type FROM relation ORDER BY id)")[0].s === 'agregation,association');
  const err = r.errors.map(e => `${e.sheet}:${e.line}`).join(' ');
  check('lignes refusées signalées avec onglet et numéro', err === 'saisie_objet:6 saisie_propriete:4 saisie_applicabilite:4 saisie_applicabilite:5 saisie_relation:4 saisie_relation:5 saisie_relation:6', err);
  const msg = l => r.errors.find(e => e.sheet === 'saisie_relation' && e.line === l).message;
  check('motifs lisibles', msg(4).includes('Inconnu') && msg(5).includes('héritage') && msg(6).includes('lui-même'), [4, 5, 6].map(msg).join(' | '));
  check('une ligne refusée ne laisse rien derrière elle', q("SELECT COUNT(*) n FROM verbe_relation WHERE nom IN ('x','verbe_fantome','verbe_annule')")[0].n === 0);
  check('modèle marqué à enregistrer, compte rendu affiché', w.eval('dirty') && !w.document.getElementById('importOverlay').classList.contains('hidden'));

  const avant = () => ['objet', 'propriete', 'applicabilite', 'relation', 'domaine', 'classe_objet', 'verbe_relation'].map(n).join();
  const etat = avant(); w.eval('dirty=false');
  r = await importer(classeur);
  check('réimport : aucun doublon, rien de modifié', avant() === etat && total(r, 'added') === 0 && total(r, 'updated') === 0 && w.eval('dirty') === false, JSON.stringify(r.parts));

  r = await importer({ saisie_objet: [['nom', 'definition', 'domaine', 'couleur'], ['Moto', null, 'Atelier', 'rouge']], autre: [['a']] });
  const m = q(`SELECT o.definition def, d.nom dom, o.classe_id c FROM objet o JOIN domaine d ON d.id=o.domaine_id WHERE o.nom='Moto'`)[0];
  check('mise à jour : cellule vide ou colonne absente n\'efface rien', total(r, 'updated') === 1 && m.dom === 'Atelier' && m.def === 'Deux roues' && m.c != null);
  check('onglet et colonne inconnus signalés', r.notes.length === 2, r.notes.join(' | '));
  r = await importer({ saisie_relation: [['source', 'cible', 'relation'], ['Moto', 'Roue', 'comporte']] });
  check('relation sans type : la relation existante suffit', n('relation') === 2 && total(r, 'same') === 1);

  w.eval(`run("INSERT INTO contrainte(propriete_id,type,valeur) SELECT id,'min','1' FROM propriete WHERE nom='poids'")`);
  r = await importer({ saisie_propriete: [['nom', 'type'], ['poids', 'texte'], ['couleur', 'identifiant']] });
  check('type incompatible avec les contraintes : refusé', r.errors.length === 1 && r.errors[0].line === 2 && total(r, 'updated') === 1);

  r = await importer({ saisie_objet: [['classe'], ['Produit']] });
  check('colonne obligatoire absente : onglet refusé', r.errors[0].message.includes('nom') && !r.changed);
  let refus = '';
  await importer({ Feuil1: [['nom']] }).catch(e => refus = e.message);
  check('aucun onglet reconnu : erreur explicite', refus.includes('saisie_objet'), refus);
  refus = ''; w.__x = new Uint8Array(100); await w.eval(`importXlsx(__x,'x')`).catch(e => refus = e.message);
  check('fichier illisible : erreur explicite', refus.includes('.xlsx'), refus);
  refus = ''; w.__x = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0]); await w.eval(`importXlsx(__x,'x')`).catch(e => refus = e.message);
  check('fichier protégé ou .xls : message dédié', refus.includes('protégé'), refus);
  r = await importer({ saisie_objet: [['nom']] });
  check('modèle vierge (en-têtes seuls) : rien à importer', r.parts.length === 0 && !r.errors.length);

  // classeur réel passé en argument (facultatif)
  if (process.argv[2]) { w.__x = new Uint8Array(fs.readFileSync(process.argv[2])); console.log(JSON.stringify(await w.eval(`readXlsx(__x)`))); }
  console.log(failures ? `\n${failures} échec(s)` : '\nTout est OK');
  process.exit(failures ? 1 : 0);
})();
