/**
 * database.js - SQLite operations for CodeLens
 *
 * Manages the persistent storage layer using better-sqlite3. Handles table
 * creation, file record upserts, full-text search via FTS5, and bulk
 * operations for incremental sync.
 */

const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const DEFAULT_DB_DIR = path.join(
  process.env.HOME || process.env.USERPROFILE,
  ".codelens"
);
const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, "index.db");

/**
 * Opens (or creates) the CodeLens database and ensures all required
 * tables and indexes exist.
 *
 * @param {string} [dbPath] - Override the default database location.
 * @returns {import("better-sqlite3").Database}
 */
function openDatabase(dbPath) {
  const resolvedPath = dbPath || DEFAULT_DB_PATH;
  const dir = path.dirname(resolvedPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(resolvedPath);

  // Enable WAL mode for better concurrent read performance
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  initSchema(db);
  return db;
}

/**
 * Creates the core tables if they do not already exist.
 *
 * Tables:
 *   projects     - Tracked project roots
 *   files        - Indexed file records with metadata
 *   files_fts    - FTS5 virtual table for full-text search over file content
 *   scan_history - Log of completed scan runs
 */
function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      root_path   TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      last_scan   TEXT
    );

    CREATE TABLE IF NOT EXISTS files (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      relative_path TEXT    NOT NULL,
      absolute_path TEXT    NOT NULL,
      extension     TEXT,
      language      TEXT,
      size_bytes    INTEGER NOT NULL,
      line_count    INTEGER NOT NULL DEFAULT 0,
      content_hash  TEXT    NOT NULL,
      modified_at   TEXT    NOT NULL,
      indexed_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      imports       TEXT,            -- JSON array of detected imports
      content       TEXT,            -- Raw file content (for FTS indexing)
      summary       TEXT,            -- Short content summary
      UNIQUE(project_id, relative_path)
    );

    CREATE INDEX IF NOT EXISTS idx_files_project   ON files(project_id);
    CREATE INDEX IF NOT EXISTS idx_files_hash       ON files(content_hash);
    CREATE INDEX IF NOT EXISTS idx_files_extension  ON files(extension);
    CREATE INDEX IF NOT EXISTS idx_files_language   ON files(language);

    CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
      relative_path,
      language,
      imports,
      content,
      summary,
      content='files',
      content_rowid='id',
      tokenize='porter unicode61'
    );

    -- Triggers to keep FTS index in sync with the files table
    CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
      INSERT INTO files_fts(rowid, relative_path, language, imports, content, summary)
      VALUES (new.id, new.relative_path, new.language, new.imports, new.content, new.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
      INSERT INTO files_fts(files_fts, rowid, relative_path, language, imports, content, summary)
      VALUES ('delete', old.id, old.relative_path, old.language, old.imports, old.content, old.summary);
    END;

    CREATE TRIGGER IF NOT EXISTS files_au AFTER UPDATE ON files BEGIN
      INSERT INTO files_fts(files_fts, rowid, relative_path, language, imports, content, summary)
      VALUES ('delete', old.id, old.relative_path, old.language, old.imports, old.content, old.summary);
      INSERT INTO files_fts(rowid, relative_path, language, imports, content, summary)
      VALUES (new.id, new.relative_path, new.language, new.imports, new.content, new.summary);
    END;

    CREATE TABLE IF NOT EXISTS scan_history (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      started_at   TEXT    NOT NULL,
      finished_at  TEXT,
      files_added  INTEGER DEFAULT 0,
      files_updated INTEGER DEFAULT 0,
      files_removed INTEGER DEFAULT 0,
      files_skipped INTEGER DEFAULT 0
    );
  `);
}

/* ------------------------------------------------------------------ */
/*  Project operations                                                 */
/* ------------------------------------------------------------------ */

/**
 * Registers a project root or returns the existing record.
 */
function upsertProject(db, rootPath, name) {
  const insert = db.prepare(`
    INSERT INTO projects (root_path, name)
    VALUES (?, ?)
    ON CONFLICT(root_path) DO UPDATE SET name = excluded.name
  `);
  insert.run(rootPath, name);

  return db
    .prepare("SELECT * FROM projects WHERE root_path = ?")
    .get(rootPath);
}

function getProject(db, rootPath) {
  return db
    .prepare("SELECT * FROM projects WHERE root_path = ?")
    .get(rootPath);
}

function listProjects(db) {
  return db.prepare("SELECT * FROM projects ORDER BY created_at DESC").all();
}

function updateProjectLastScan(db, projectId) {
  db.prepare("UPDATE projects SET last_scan = datetime('now') WHERE id = ?").run(
    projectId
  );
}

/* ------------------------------------------------------------------ */
/*  File operations                                                    */
/* ------------------------------------------------------------------ */

/**
 * Inserts or updates a file record. Uses the composite unique key
 * (project_id, relative_path) for conflict resolution.
 */
function upsertFile(db, record) {
  const stmt = db.prepare(`
    INSERT INTO files (
      project_id, relative_path, absolute_path, extension, language,
      size_bytes, line_count, content_hash, modified_at, imports,
      content, summary, indexed_at
    ) VALUES (
      @project_id, @relative_path, @absolute_path, @extension, @language,
      @size_bytes, @line_count, @content_hash, @modified_at, @imports,
      @content, @summary, datetime('now')
    )
    ON CONFLICT(project_id, relative_path) DO UPDATE SET
      absolute_path = excluded.absolute_path,
      extension     = excluded.extension,
      language      = excluded.language,
      size_bytes    = excluded.size_bytes,
      line_count    = excluded.line_count,
      content_hash  = excluded.content_hash,
      modified_at   = excluded.modified_at,
      imports       = excluded.imports,
      content       = excluded.content,
      summary       = excluded.summary,
      indexed_at    = datetime('now')
  `);
  return stmt.run(record);
}

/**
 * Wraps multiple upserts in a single transaction for performance.
 */
function upsertFilesBatch(db, records) {
  const transaction = db.transaction((items) => {
    for (const record of items) {
      upsertFile(db, record);
    }
  });
  transaction(records);
}

/**
 * Retrieves the stored metadata for a file, used by the sync engine
 * to decide whether re-indexing is necessary.
 */
function getFileRecord(db, projectId, relativePath) {
  return db
    .prepare(
      "SELECT * FROM files WHERE project_id = ? AND relative_path = ?"
    )
    .get(projectId, relativePath);
}

/**
 * Returns all indexed files for a project.
 */
function getProjectFiles(db, projectId) {
  return db
    .prepare("SELECT * FROM files WHERE project_id = ? ORDER BY relative_path")
    .all(projectId);
}

/**
 * Removes records for files that no longer exist on disk.
 */
function removeFiles(db, projectId, relativePaths) {
  if (!relativePaths.length) return;
  const transaction = db.transaction((paths) => {
    const stmt = db.prepare(
      "DELETE FROM files WHERE project_id = ? AND relative_path = ?"
    );
    for (const rp of paths) {
      stmt.run(projectId, rp);
    }
  });
  transaction(relativePaths);
}

/* ------------------------------------------------------------------ */
/*  Search                                                             */
/* ------------------------------------------------------------------ */

/**
 * Full-text search across indexed files. Returns results ranked by
 * BM25 relevance score.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {number} projectId
 * @param {string} query - User search terms
 * @param {number} [limit=20]
 * @returns {Array<Object>} Matching file records with relevance scores
 */
function searchFiles(db, projectId, query, limit = 20) {
  // Sanitize query for FTS5: escape double quotes
  const sanitized = query.replace(/"/g, '""');

  const stmt = db.prepare(`
    SELECT
      f.*,
      fts.rank AS relevance
    FROM files_fts fts
    JOIN files f ON f.id = fts.rowid
    WHERE files_fts MATCH ?
      AND f.project_id = ?
    ORDER BY fts.rank
    LIMIT ?
  `);

  return stmt.all(sanitized, projectId, limit);
}

/**
 * Searches across all indexed projects when no specific project is targeted.
 */
function searchAllProjects(db, query, limit = 30) {
  const sanitized = query.replace(/"/g, '""');

  const stmt = db.prepare(`
    SELECT
      f.*,
      p.name AS project_name,
      p.root_path AS project_root,
      fts.rank AS relevance
    FROM files_fts fts
    JOIN files f ON f.id = fts.rowid
    JOIN projects p ON p.id = f.project_id
    WHERE files_fts MATCH ?
    ORDER BY fts.rank
    LIMIT ?
  `);

  return stmt.all(sanitized, limit);
}

/* ------------------------------------------------------------------ */
/*  Scan history                                                       */
/* ------------------------------------------------------------------ */

function insertScanRecord(db, projectId) {
  const stmt = db.prepare(`
    INSERT INTO scan_history (project_id, started_at)
    VALUES (?, datetime('now'))
  `);
  const info = stmt.run(projectId);
  return info.lastInsertRowid;
}

function completeScanRecord(db, scanId, stats) {
  db.prepare(`
    UPDATE scan_history
    SET finished_at = datetime('now'),
        files_added = ?,
        files_updated = ?,
        files_removed = ?,
        files_skipped = ?
    WHERE id = ?
  `).run(
    stats.added,
    stats.updated,
    stats.removed,
    stats.skipped,
    scanId
  );
}

function getRecentScans(db, projectId, limit = 10) {
  return db
    .prepare(
      `SELECT * FROM scan_history
       WHERE project_id = ?
       ORDER BY started_at DESC
       LIMIT ?`
    )
    .all(projectId, limit);
}

/* ------------------------------------------------------------------ */
/*  Statistics                                                         */
/* ------------------------------------------------------------------ */

function getProjectStats(db, projectId) {
  const counts = db
    .prepare(
      `SELECT
         COUNT(*)          AS total_files,
         SUM(size_bytes)   AS total_bytes,
         SUM(line_count)   AS total_lines
       FROM files
       WHERE project_id = ?`
    )
    .get(projectId);

  const languages = db
    .prepare(
      `SELECT language, COUNT(*) AS file_count, SUM(line_count) AS lines
       FROM files
       WHERE project_id = ? AND language IS NOT NULL
       GROUP BY language
       ORDER BY file_count DESC`
    )
    .all(projectId);

  return { ...counts, languages };
}

module.exports = {
  openDatabase,
  upsertProject,
  getProject,
  listProjects,
  updateProjectLastScan,
  upsertFile,
  upsertFilesBatch,
  getFileRecord,
  getProjectFiles,
  removeFiles,
  searchFiles,
  searchAllProjects,
  insertScanRecord,
  completeScanRecord,
  getRecentScans,
  getProjectStats,
};
