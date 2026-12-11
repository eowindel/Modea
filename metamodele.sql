-- =============================================================================
--  Métamodèle Modea (modélisation de domaine)
--  Structure neutre entité / attribut / relation, projetable vers UML (Modelio)
--  ou ArchiMate. À charger dans une base SQLite vierge.
--
--  Usage :  sqlite3 modea.db < metamodele.sql
--
--  Principe clé de cette version : une PROPRIETE est une définition partagée
--  (pas une instance liée à un seul objet). Elle est rattachée à N objets via
--  la table d'APPLICABILITE, qui porte ce qui est contextuel à l'usage
--  (obligatoire, discipline). Modifier une propriété (ou sa liste de valeurs
--  si elle est de type enum) se répercute donc partout où elle est affectée.
-- =============================================================================

PRAGMA foreign_keys = ON;   -- OFF par défaut sous SQLite : à réactiver à CHAQUE connexion

-- Version de schéma : à incrémenter à chaque migration (nouvelle table/colonne),
-- ici et dans SCHEMA_BASE (modea-editeur.html) en parallèle. Sert à openBytes() côté
-- éditeur pour détecter un fichier trop ancien plutôt que de planter en silence.
PRAGMA user_version = 15;

-- -----------------------------------------------------------------------------
--  Domaine fonctionnel — regroupement métier des objets (facultatif mais utile)
-- -----------------------------------------------------------------------------
CREATE TABLE domaine (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    description TEXT
);

-- -----------------------------------------------------------------------------
--  Classe d'objet — nature/stéréotype de classement (PAS un mécanisme
--  d'héritage : deux objets de même classe ne partagent pas leurs propriétés
--  de fait). L'héritage réel passe par relation.type = 'generalisation'.
-- -----------------------------------------------------------------------------
CREATE TABLE classe_objet (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    description TEXT
);

-- -----------------------------------------------------------------------------
--  Discipline — référentiel métier (ex : 99 | Electricité), utilisé pour
--  qualifier l'affectation d'une propriété à un objet donné.
-- -----------------------------------------------------------------------------
CREATE TABLE discipline (
    id          INTEGER PRIMARY KEY,
    code        TEXT NOT NULL UNIQUE,          -- numéro métier, ex "99"
    nom         TEXT NOT NULL                  -- libellé, ex "Electricité"
);

-- -----------------------------------------------------------------------------
--  Type énuméré — liste de valeurs nommée et réutilisable entre plusieurs
--  propriétés (ex : "Statut de cycle de vie" utilisé sur plusieurs objets).
-- -----------------------------------------------------------------------------
CREATE TABLE type_enumere (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE
);

CREATE TABLE valeur_enumeree (
    id              INTEGER PRIMARY KEY,
    type_enumere_id INTEGER NOT NULL REFERENCES type_enumere(id) ON DELETE CASCADE,
    valeur          TEXT NOT NULL,             -- code stocké
    libelle         TEXT,                      -- libellé affiché, si différent du code
    ordre           INTEGER,
    UNIQUE (type_enumere_id, valeur)
);

-- -----------------------------------------------------------------------------
--  Grandeur physique — famille d'unités réutilisable entre plusieurs propriétés
--  (ex : "Pression" regroupe les unités bar, Pa, psi...).
-- -----------------------------------------------------------------------------
CREATE TABLE grandeur_physique (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE           -- ex "Pression", "Longueur", "Masse"
);

CREATE TABLE unite (
    id              INTEGER PRIMARY KEY,
    grandeur_id     INTEGER NOT NULL REFERENCES grandeur_physique(id) ON DELETE CASCADE,
    symbole         TEXT NOT NULL,             -- ex "bar", "Pa", "mm"
    libelle         TEXT,                      -- libellé affiché, si différent du symbole
    ordre           INTEGER,
    UNIQUE (grandeur_id, symbole)
);

-- -----------------------------------------------------------------------------
--  Objet métier — l'entité (ex : Produit, Fiche)
-- -----------------------------------------------------------------------------
CREATE TABLE objet (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,            -- nom métier, pas le nom de table technique
    definition  TEXT,                            -- définition métier (le "sens")
    domaine_id  INTEGER REFERENCES domaine(id) ON DELETE SET NULL,
    classe_id   INTEGER REFERENCES classe_objet(id) ON DELETE SET NULL,
    discipline_id INTEGER REFERENCES discipline(id) ON DELETE SET NULL,
    origine     TEXT,                            -- trace de la conversion : ex "table T_CLI"
    statut      TEXT NOT NULL DEFAULT 'brouillon'
                CHECK (statut IN ('brouillon','valide','obsolete')),
    cree_le     TEXT NOT NULL DEFAULT (datetime('now')),
    maj_le      TEXT
);

-- -----------------------------------------------------------------------------
--  Propriété — définition d'attribut, indépendante de tout objet.
--  Elle est affectée à un ou plusieurs objets via la table applicabilite.
-- -----------------------------------------------------------------------------
CREATE TABLE propriete (
    id              INTEGER PRIMARY KEY,
    nom             TEXT NOT NULL UNIQUE,
    type            TEXT NOT NULL DEFAULT 'texte'
                    CHECK (type IN ('texte','entier','decimal','booleen',
                                    'date','datetime','enum','identifiant','grandeur')),
    multivalue      INTEGER NOT NULL DEFAULT 0 CHECK (multivalue IN (0,1)),
    type_enumere_id INTEGER REFERENCES type_enumere(id) ON DELETE RESTRICT,
    unite_id        INTEGER REFERENCES unite(id) ON DELETE RESTRICT,
    description     TEXT,
    statut          TEXT NOT NULL DEFAULT 'brouillon'
                    CHECK (statut IN ('brouillon','valide','obsolete')),
    cree_le         TEXT NOT NULL DEFAULT (datetime('now')),
    maj_le          TEXT,
    -- un type_enumere est obligatoire si et seulement si type = 'enum' ;
    -- une unite est obligatoire si et seulement si type = 'grandeur'
    CHECK ( (type = 'enum') = (type_enumere_id IS NOT NULL)
            AND (type = 'grandeur') = (unite_id IS NOT NULL) )
);

-- -----------------------------------------------------------------------------
--  Contrainte — règle de validation portée par une PROPRIETE (même logique
--  que multivalue : intrinsèque à la définition, pas à un usage particulier).
--  Une propriété peut porter plusieurs contraintes de nature différente
--  (UNIQUE(propriete_id, type) empêche seulement les doublons du même type).
--  Conçue pour être projetée en SHACL (regex -> sh:pattern, min/max ->
--  sh:minInclusive/maxInclusive) ; le trigger ci-dessous garde-fou le type
--  de contrainte contre le type de valeur de la propriété qu'elle contraint.
-- -----------------------------------------------------------------------------
CREATE TABLE contrainte (
    id            INTEGER PRIMARY KEY,
    propriete_id  INTEGER NOT NULL REFERENCES propriete(id) ON DELETE CASCADE,
    type          TEXT NOT NULL CHECK (type IN ('regex','min','max')),
    valeur        TEXT NOT NULL,
    message       TEXT,                           -- message d'erreur affiché en cas de violation
    severite      TEXT NOT NULL DEFAULT 'violation'
                  CHECK (severite IN ('violation','avertissement')),
    cree_le       TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (propriete_id, type)
);

CREATE TRIGGER trg_contrainte_type_ins
BEFORE INSERT ON contrainte
FOR EACH ROW
BEGIN
    SELECT RAISE(ABORT, 'Un motif (regex) ne s''applique qu''aux propriétés de type texte ou identifiant')
    WHERE NEW.type = 'regex'
      AND NOT EXISTS (SELECT 1 FROM propriete WHERE id = NEW.propriete_id AND type IN ('texte','identifiant'));
    SELECT RAISE(ABORT, 'Une borne min/max ne s''applique qu''aux propriétés de type entier, decimal ou grandeur')
      WHERE NEW.type IN ('min','max')
      AND NOT EXISTS (SELECT 1 FROM propriete WHERE id = NEW.propriete_id AND type IN ('entier','decimal','grandeur'));
END;

CREATE TRIGGER trg_contrainte_type_upd
BEFORE UPDATE ON contrainte
FOR EACH ROW
BEGIN
    SELECT RAISE(ABORT, 'Un motif (regex) ne s''applique qu''aux propriétés de type texte ou identifiant')
    WHERE NEW.type = 'regex'
      AND NOT EXISTS (SELECT 1 FROM propriete WHERE id = NEW.propriete_id AND type IN ('texte','identifiant'));
    SELECT RAISE(ABORT, 'Une borne min/max ne s''applique qu''aux propriétés de type entier, decimal ou grandeur')
      WHERE NEW.type IN ('min','max')
      AND NOT EXISTS (SELECT 1 FROM propriete WHERE id = NEW.propriete_id AND type IN ('entier','decimal','grandeur'));
END;

-- -----------------------------------------------------------------------------
--  Applicabilité — affectation d'une propriété à un objet, avec ce qui est
--  contextuel à cet usage précis (obligatoire, discipline). multivalue reste
--  sur propriete car c'est une caractéristique intrinsèque de la propriété.
-- -----------------------------------------------------------------------------
CREATE TABLE applicabilite (
    id              INTEGER PRIMARY KEY,
    objet_id        INTEGER NOT NULL REFERENCES objet(id) ON DELETE CASCADE,
    propriete_id    INTEGER NOT NULL REFERENCES propriete(id) ON DELETE CASCADE,
    obligatoire     INTEGER NOT NULL DEFAULT 0 CHECK (obligatoire IN (0,1)),
    discipline_id   INTEGER REFERENCES discipline(id) ON DELETE SET NULL,
    ordre           INTEGER,
    statut          TEXT NOT NULL DEFAULT 'brouillon'
                    CHECK (statut IN ('brouillon','valide','obsolete')),
    cree_le         TEXT NOT NULL DEFAULT (datetime('now')),
    maj_le          TEXT,
    UNIQUE (objet_id, propriete_id)
);

-- -----------------------------------------------------------------------------
--  Verbe de relation — définition partagée du nom d'une relation (ex :
--  "possède", "est rattaché à"), réutilisable entre plusieurs lignes de
--  RELATION. Même principe que PROPRIETE : un nom de relation n'est pas
--  ressaisi à chaque usage, il est défini une fois et référencé. C'est ce
--  qui permet, à l'export RDF/OWL, de ne déclarer qu'une seule fois la
--  owl:ObjectProperty correspondante au lieu d'une par ligne de relation.
-- -----------------------------------------------------------------------------
CREATE TABLE verbe_relation (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    description TEXT
);

-- -----------------------------------------------------------------------------
--  Relation — lien orienté entre deux objets
--    verbe_id    : nom du lien, référence à VERBE_RELATION (facultatif)
--    type        : nature du lien (mappe UML / ArchiMate)
--    card_*      : cardinalités façon UML, lisibles telles quelles
--    role_*      : nom du rôle à chaque bout (facultatif, aide à la relecture)
--  Une généralisation va du plus spécifique (source) vers le plus général
--  (cible) : Objet source "hérite de" / "est un" objet cible.
-- -----------------------------------------------------------------------------
CREATE TABLE relation (
    id          INTEGER PRIMARY KEY,
    verbe_id    INTEGER REFERENCES verbe_relation(id) ON DELETE SET NULL,
    type        TEXT NOT NULL DEFAULT 'association'
                CHECK (type IN ('association','composition','agregation','generalisation')),
    source_id   INTEGER NOT NULL REFERENCES objet(id) ON DELETE CASCADE,
    cible_id    INTEGER NOT NULL REFERENCES objet(id) ON DELETE CASCADE,
    card_source TEXT NOT NULL DEFAULT '1'
                CHECK (card_source IN ('0..1','1','0..*','1..*')),
    card_cible  TEXT NOT NULL DEFAULT '0..*'
                CHECK (card_cible  IN ('0..1','1','0..*','1..*')),
    role_source TEXT,
    role_cible  TEXT,
    description TEXT,
    statut      TEXT NOT NULL DEFAULT 'brouillon'
                CHECK (statut IN ('brouillon','valide','obsolete')),
    cree_le     TEXT NOT NULL DEFAULT (datetime('now')),
    maj_le      TEXT,
    -- une généralisation ne peut pas pointer sur elle-même ; une association réflexive, si
    CHECK (source_id <> cible_id OR type <> 'generalisation')
);

-- -----------------------------------------------------------------------------
--  Lien d'exigence — traçabilité depuis un élément A-Box externe (ex : un
--  processus ARIS) vers une zone précise du T-Box de CE modèle. Le A-Box
--  n'est jamais géré ici (aucune table d'instances) : seule l'IRI de
--  l'élément externe est enregistrée, à côté d'un pointeur vers l'objet, la
--  propriété ou la relation qu'il contraint. Arc exclusif (CHECK) : chaque
--  lien cible exactement UN des trois, jamais plusieurs à la fois.
-- -----------------------------------------------------------------------------
CREATE TABLE lien_exigence (
    id              INTEGER PRIMARY KEY,
    iri_externe     TEXT NOT NULL,
    systeme_externe TEXT NOT NULL,                -- ex : "ARIS"
    objet_id        INTEGER REFERENCES objet(id) ON DELETE CASCADE,
    propriete_id    INTEGER REFERENCES propriete(id) ON DELETE CASCADE,
    relation_id     INTEGER REFERENCES relation(id) ON DELETE CASCADE,
    commentaire     TEXT,
    cree_le         TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK ( (objet_id IS NOT NULL) + (propriete_id IS NOT NULL) + (relation_id IS NOT NULL) = 1 )
);

-- -----------------------------------------------------------------------------
--  Configuration de filtre (diagramme) — préférence d'affichage, pas une donnée
--  métier : quelles natures/domaines/statuts sont cochés dans le panneau de
--  filtres du diagramme objet. Stockée dans le fichier (pas dans le navigateur)
--  pour voyager avec le modèle et être partagée telle quelle avec une équipe.
-- -----------------------------------------------------------------------------
CREATE TABLE filtre_diagramme (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    favori      INTEGER NOT NULL DEFAULT 0 CHECK (favori IN (0,1)),
    natures     TEXT,                            -- JSON : liste des natures cochées
    domaines    TEXT,                            -- JSON : liste des domaines cochés
    statuts     TEXT,                            -- JSON : liste des statuts cochés
    cree_le     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- -----------------------------------------------------------------------------
--  Index sur les clés étrangères (non créés automatiquement par SQLite)
-- -----------------------------------------------------------------------------
CREATE INDEX idx_objet_domaine          ON objet(domaine_id);
CREATE INDEX idx_objet_classe           ON objet(classe_id);
CREATE INDEX idx_objet_discipline       ON objet(discipline_id);
CREATE INDEX idx_propriete_type_enumere ON propriete(type_enumere_id);
CREATE INDEX idx_propriete_unite        ON propriete(unite_id);
CREATE INDEX idx_contrainte_propriete   ON contrainte(propriete_id);
CREATE INDEX idx_valeur_enumeree_type   ON valeur_enumeree(type_enumere_id);
CREATE INDEX idx_unite_grandeur         ON unite(grandeur_id);
CREATE INDEX idx_applicabilite_objet    ON applicabilite(objet_id);
CREATE INDEX idx_applicabilite_propriete ON applicabilite(propriete_id);
CREATE INDEX idx_applicabilite_discipline ON applicabilite(discipline_id);
CREATE INDEX idx_relation_source        ON relation(source_id);
CREATE INDEX idx_relation_cible         ON relation(cible_id);
CREATE INDEX idx_relation_verbe         ON relation(verbe_id);
CREATE INDEX idx_lien_exigence_objet    ON lien_exigence(objet_id);
CREATE INDEX idx_lien_exigence_propriete ON lien_exigence(propriete_id);
CREATE INDEX idx_lien_exigence_relation ON lien_exigence(relation_id);

-- -----------------------------------------------------------------------------
--  Horodatage automatique de la dernière modif (un trigger par table : les
--  triggers SQLite sont mono-table, recursive_triggers est OFF par défaut
--  donc pas de boucle malgré l'UPDATE dans l'UPDATE)
-- -----------------------------------------------------------------------------
CREATE TRIGGER trg_objet_maj
AFTER UPDATE ON objet
FOR EACH ROW
BEGIN
    UPDATE objet SET maj_le = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_propriete_maj
AFTER UPDATE ON propriete
FOR EACH ROW
BEGIN
    UPDATE propriete SET maj_le = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_applicabilite_maj
AFTER UPDATE ON applicabilite
FOR EACH ROW
BEGIN
    UPDATE applicabilite SET maj_le = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_relation_maj
AFTER UPDATE ON relation
FOR EACH ROW
BEGIN
    UPDATE relation SET maj_le = datetime('now') WHERE id = NEW.id;
END;

-- -----------------------------------------------------------------------------
--  Vues de lecture
-- -----------------------------------------------------------------------------

-- Objets avec leur domaine, leur classe et le nombre de propriétés affectées
CREATE VIEW v_objet AS
SELECT o.id,
       o.nom,
       d.nom               AS domaine,
       c.nom               AS classe,
       disc.code           AS discipline_code,
       disc.nom            AS discipline_nom,
       o.definition,
       o.statut,
       COUNT(a.id)         AS nb_proprietes
FROM objet o
LEFT JOIN domaine       d ON d.id = o.domaine_id
LEFT JOIN classe_objet  c ON c.id = o.classe_id
LEFT JOIN discipline    disc ON disc.id = o.discipline_id
LEFT JOIN applicabilite a ON a.objet_id = o.id
GROUP BY o.id;

-- Relations en lecture naturelle :  Source [card] --nom(type)--> [card] Cible
CREATE VIEW v_relation AS
SELECT r.id,
       s.nom        AS source,
       r.card_source,
       vb.nom       AS relation,
       r.type,
       r.card_cible,
       c.nom        AS cible,
       r.statut
FROM relation r
JOIN objet s ON s.id = r.source_id
JOIN objet c ON c.id = r.cible_id
LEFT JOIN verbe_relation vb ON vb.id = r.verbe_id;

-- Affectations en lecture naturelle : Objet -- propriete (obligatoire, discipline)
CREATE VIEW v_applicabilite AS
SELECT a.id,
       o.nom          AS objet,
       p.nom          AS propriete,
       p.type,
       a.obligatoire,
       p.multivalue,
       gp.nom         AS grandeur,
       u.symbole      AS unite,
       disc.code      AS discipline_code,
       disc.nom       AS discipline_nom,
       a.ordre,
       a.statut
FROM applicabilite a
JOIN objet     o    ON o.id = a.objet_id
JOIN propriete p    ON p.id = a.propriete_id
LEFT JOIN unite u ON u.id = p.unite_id
LEFT JOIN grandeur_physique gp ON gp.id = u.grandeur_id
LEFT JOIN discipline disc ON disc.id = a.discipline_id;

-- Contraintes en lecture naturelle : Propriete -- type (valeur)
CREATE VIEW v_contrainte AS
SELECT c.id,
       p.nom     AS propriete,
       c.type,
       c.valeur,
       c.message,
       c.severite
FROM contrainte c
JOIN propriete p ON p.id = c.propriete_id;

-- Liens d'exigence en lecture naturelle : IRI externe -- cible (objet/propriete/relation)
CREATE VIEW v_lien_exigence AS
SELECT l.id,
       l.iri_externe,
       l.systeme_externe,
       o.nom          AS objet,
       p.nom          AS propriete,
       l.relation_id,
       l.commentaire
FROM lien_exigence l
LEFT JOIN objet     o ON o.id = l.objet_id
LEFT JOIN propriete p ON p.id = l.propriete_id;

-- Propriétés effectives d'un objet : celles qui lui sont affectées directement,
-- + celles héritées de ses ancêtres le long des relations de généralisation
-- (source = spécifique -> cible = général). La classification (classe_objet)
-- n'entre pas en jeu ici : elle ne fait pas hériter de propriétés.
CREATE VIEW v_propriete_effective AS
WITH RECURSIVE ancetres(objet_id, ancetre_id) AS (
    SELECT id, id FROM objet
    UNION
    SELECT a.objet_id, r.cible_id
    FROM ancetres a
    JOIN relation r ON r.source_id = a.ancetre_id AND r.type = 'generalisation'
)
SELECT anc.objet_id,
       o.nom            AS objet,
       p.id             AS propriete_id,
       p.nom            AS propriete,
       p.type,
       p.multivalue,
       gp.nom           AS grandeur,
       u.symbole        AS unite,
       app.obligatoire,
       disc.code        AS discipline_code,
       (anc.objet_id <> anc.ancetre_id) AS heritee,
       oa.nom           AS heritee_de
FROM ancetres anc
JOIN objet          o   ON o.id = anc.objet_id
JOIN objet          oa  ON oa.id = anc.ancetre_id
JOIN applicabilite   app ON app.objet_id = anc.ancetre_id
JOIN propriete       p   ON p.id = app.propriete_id
LEFT JOIN unite u ON u.id = p.unite_id
LEFT JOIN grandeur_physique gp ON gp.id = u.grandeur_id
LEFT JOIN discipline disc ON disc.id = app.discipline_id;

-- =============================================================================
--  v7 : travail à plusieurs (enregistrement dans GitLab)
--  - META : réglages partagés avec le modèle (ex : gitlab.base_url, gitlab.project,
--    gitlab.branch, gitlab.path). Le jeton d'accès n'y est JAMAIS écrit.
--  - UID : identifiant stable de chaque ligne, identique sur tous les postes, qui
--    permet de reconnaître un même élément dans deux versions du modèle (comparaison,
--    fusion). Rempli automatiquement à l'insertion par un trigger ; une base v6
--    migrée reçoit des uid déterministes (« <table>-<id> »), donc les mêmes chez
--    tous ceux qui la migrent. Ajouté par ALTER TABLE pour que les bases neuves et
--    migrées aient exactement la même structure.
-- =============================================================================
CREATE TABLE meta (
    key     TEXT PRIMARY KEY,
    value   TEXT
);

ALTER TABLE domaine ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_domaine_uid ON domaine(uid);
CREATE TRIGGER trg_domaine_uid AFTER INSERT ON domaine FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE domaine SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE classe_objet ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_classe_objet_uid ON classe_objet(uid);
CREATE TRIGGER trg_classe_objet_uid AFTER INSERT ON classe_objet FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE classe_objet SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE discipline ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_discipline_uid ON discipline(uid);
CREATE TRIGGER trg_discipline_uid AFTER INSERT ON discipline FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE discipline SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE type_enumere ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_type_enumere_uid ON type_enumere(uid);
CREATE TRIGGER trg_type_enumere_uid AFTER INSERT ON type_enumere FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE type_enumere SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE valeur_enumeree ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_valeur_enumeree_uid ON valeur_enumeree(uid);
CREATE TRIGGER trg_valeur_enumeree_uid AFTER INSERT ON valeur_enumeree FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE valeur_enumeree SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE grandeur_physique ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_grandeur_physique_uid ON grandeur_physique(uid);
CREATE TRIGGER trg_grandeur_physique_uid AFTER INSERT ON grandeur_physique FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE grandeur_physique SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE unite ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_unite_uid ON unite(uid);
CREATE TRIGGER trg_unite_uid AFTER INSERT ON unite FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE unite SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE objet ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_objet_uid ON objet(uid);
CREATE TRIGGER trg_objet_uid AFTER INSERT ON objet FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE objet SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE propriete ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_propriete_uid ON propriete(uid);
CREATE TRIGGER trg_propriete_uid AFTER INSERT ON propriete FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE propriete SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE contrainte ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_contrainte_uid ON contrainte(uid);
CREATE TRIGGER trg_contrainte_uid AFTER INSERT ON contrainte FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE contrainte SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE applicabilite ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_applicabilite_uid ON applicabilite(uid);
CREATE TRIGGER trg_applicabilite_uid AFTER INSERT ON applicabilite FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE applicabilite SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE verbe_relation ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_verbe_relation_uid ON verbe_relation(uid);
CREATE TRIGGER trg_verbe_relation_uid AFTER INSERT ON verbe_relation FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE verbe_relation SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE relation ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_relation_uid ON relation(uid);
CREATE TRIGGER trg_relation_uid AFTER INSERT ON relation FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE relation SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE lien_exigence ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_lien_exigence_uid ON lien_exigence(uid);
CREATE TRIGGER trg_lien_exigence_uid AFTER INSERT ON lien_exigence FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE lien_exigence SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

ALTER TABLE filtre_diagramme ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_filtre_diagramme_uid ON filtre_diagramme(uid);
CREATE TRIGGER trg_filtre_diagramme_uid AFTER INSERT ON filtre_diagramme FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE filtre_diagramme SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;

-- v8 : nom technique d'une relation (identifiant libre pour les outils en aval). Ajouté par
-- ALTER TABLE, comme uid, pour que bases neuves et migrées aient les colonnes dans le même ordre.
ALTER TABLE relation ADD COLUMN nom_technique TEXT;

-- v9 : disposition des objets mémorisée avec une configuration du diagramme (JSON
-- { uid d'objet : [x, y] }). Ajoutée par ALTER TABLE, comme les colonnes précédentes.
ALTER TABLE filtre_diagramme ADD COLUMN disposition TEXT;

-- v10 : niveau de détail des objets (vision métier, métier applicative, applicative…). Référentiel
-- libre comme domaine et nature ; les configurations du diagramme retiennent les niveaux cochés.
CREATE TABLE niveau_detail (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    description TEXT
);
ALTER TABLE niveau_detail ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_niveau_detail_uid ON niveau_detail(uid);
CREATE TRIGGER trg_niveau_detail_uid AFTER INSERT ON niveau_detail FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE niveau_detail SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
ALTER TABLE objet ADD COLUMN niveau_id INTEGER REFERENCES niveau_detail(id) ON DELETE SET NULL;
CREATE INDEX idx_objet_niveau ON objet(niveau_id);
ALTER TABLE filtre_diagramme ADD COLUMN niveaux TEXT;

-- v11 : tags libres sur les objets (plusieurs par objet), filtre supplémentaire de la liste et du
-- diagramme. objet_tag a son id et son uid, comme les autres tables, pour la fusion à trois versions.
CREATE TABLE tag (
    id          INTEGER PRIMARY KEY,
    nom         TEXT NOT NULL UNIQUE,
    description TEXT
);
ALTER TABLE tag ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_tag_uid ON tag(uid);
CREATE TRIGGER trg_tag_uid AFTER INSERT ON tag FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE tag SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE TABLE objet_tag (
    id        INTEGER PRIMARY KEY,
    objet_id  INTEGER NOT NULL REFERENCES objet(id) ON DELETE CASCADE,
    tag_id    INTEGER NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    UNIQUE (objet_id, tag_id)
);
ALTER TABLE objet_tag ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_objet_tag_uid ON objet_tag(uid);
CREATE TRIGGER trg_objet_tag_uid AFTER INSERT ON objet_tag FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE objet_tag SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE INDEX idx_objet_tag_tag ON objet_tag(tag_id);
ALTER TABLE filtre_diagramme ADD COLUMN tags TEXT;

-- v12 : correspondances entre le modèle métier et des systèmes applicatifs (SolidWorks, Class Architect…).
-- systeme : référentiel des systèmes. element_applicatif : catalogue en lecture seule (classes et attributs
-- du système), alimenté par import et rapproché par nom technique ; un élément disparu de la source est
-- marqué orphelin sans être supprimé. correspondance : relie un objet OU une propriété métier à un élément
-- applicatif (plusieurs possibles, y compris dans un même système), sans lien avec l'affectation des
-- propriétés aux objets. uid et id comme les autres tables, pour la fusion à trois versions.
CREATE TABLE systeme (
    id                 INTEGER PRIMARY KEY,
    nom                TEXT NOT NULL UNIQUE,
    type               TEXT NOT NULL DEFAULT 'autre' CHECK (type IN ('class-architect','autre')),
    description        TEXT,
    source_fichier     TEXT,
    source_version     TEXT,
    source_importee_le TEXT
);
ALTER TABLE systeme ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_systeme_uid ON systeme(uid);
CREATE TRIGGER trg_systeme_uid AFTER INSERT ON systeme FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE systeme SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE TABLE element_applicatif (
    id          INTEGER PRIMARY KEY,
    systeme_id  INTEGER NOT NULL REFERENCES systeme(id) ON DELETE CASCADE,
    genre       TEXT NOT NULL CHECK (genre IN ('classe','attribut')),
    nom         TEXT NOT NULL,
    titre       TEXT,
    type_donnee TEXT,
    parent      TEXT,
    description TEXT,
    orphelin    INTEGER NOT NULL DEFAULT 0 CHECK (orphelin IN (0,1)),
    UNIQUE (systeme_id, genre, nom)
);
ALTER TABLE element_applicatif ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_element_applicatif_uid ON element_applicatif(uid);
CREATE TRIGGER trg_element_applicatif_uid AFTER INSERT ON element_applicatif FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE element_applicatif SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE TABLE correspondance (
    id           INTEGER PRIMARY KEY,
    objet_id     INTEGER REFERENCES objet(id) ON DELETE CASCADE,
    propriete_id INTEGER REFERENCES propriete(id) ON DELETE CASCADE,
    element_id   INTEGER NOT NULL REFERENCES element_applicatif(id) ON DELETE CASCADE,
    commentaire  TEXT,
    cree_le      TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK ((objet_id IS NOT NULL) + (propriete_id IS NOT NULL) = 1)
);
ALTER TABLE correspondance ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_correspondance_uid ON correspondance(uid);
CREATE TRIGGER trg_correspondance_uid AFTER INSERT ON correspondance FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE correspondance SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE UNIQUE INDEX idx_correspondance_objet ON correspondance(objet_id, element_id) WHERE objet_id IS NOT NULL;
CREATE UNIQUE INDEX idx_correspondance_propriete ON correspondance(propriete_id, element_id) WHERE propriete_id IS NOT NULL;
CREATE INDEX idx_correspondance_element ON correspondance(element_id);

-- v13 : rattachement des attributs à leurs groupes (une classe Class Architect, ou un groupe d'attributs
-- d'un autre système). Un attribut peut appartenir à plusieurs groupes. Alimenté par l'import du catalogue.
CREATE TABLE element_membre (
    id          INTEGER PRIMARY KEY,
    groupe_id   INTEGER NOT NULL REFERENCES element_applicatif(id) ON DELETE CASCADE,
    attribut_id INTEGER NOT NULL REFERENCES element_applicatif(id) ON DELETE CASCADE,
    UNIQUE (groupe_id, attribut_id)
);
ALTER TABLE element_membre ADD COLUMN uid TEXT;
CREATE UNIQUE INDEX idx_element_membre_uid ON element_membre(uid);
CREATE TRIGGER trg_element_membre_uid AFTER INSERT ON element_membre FOR EACH ROW WHEN NEW.uid IS NULL
BEGIN UPDATE element_membre SET uid = lower(hex(randomblob(16))) WHERE rowid = NEW.rowid; END;
CREATE INDEX idx_element_membre_attribut ON element_membre(attribut_id);

-- v14 : codes discipline (discipline de l'objet) retenus par les configurations du diagramme.
ALTER TABLE filtre_diagramme ADD COLUMN disciplines TEXT;      -- JSON : codes cochés ; NULL = tous

-- v15 : sous-natures. Une nature peut être rattachée à une nature parente (classement seulement,
-- pas d'héritage de propriétés) ; filtrer sur la parente inclut ses sous-natures.
ALTER TABLE classe_objet ADD COLUMN parent_id INTEGER REFERENCES classe_objet(id) ON DELETE SET NULL;
