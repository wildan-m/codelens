/**
 * sync.js - Incremental sync engine for CodeLens
 *
 * Orchestrates the scanning and indexing pipeline. Compares on-disk file
 * metadata (mtime, size, content hash) against stored records to determine
 * which files need re-indexing. Unchanged files are skipped entirely,
 * making subsequent scans significantly faster than the initial index.
 */

const path = require("path");
const { scanDirectory } = require("./scanner");
const { extractMetadata } = require("./metadata");
const {
  upsertProject,
  getProjectFiles,
  upsertFile,
  removeFiles,
  getFileRecord,
  insertScanRecord,
  completeScanRecord,
  updateProjectLastScan,
} = require("./database");

/**
 * Runs a full incremental sync for a project directory.
 *
 * The sync process:
 *   1. Scan the file system to discover all indexable files
 *   2. Compare each file against its stored record
 *   3. Skip files whose mtime, size, and hash are unchanged
 *   4. Extract metadata and index new/modified files
 *   5. Remove database records for files that no longer exist on disk
 *
 * @param {import("better-sqlite3").Database} db
 * @param {string} projectPath - Absolute path to the project root
 * @param {Object} [options]
 * @param {Function} [options.onProgress] - Callback: (stage, current, total, filePath)
 * @param {boolean} [options.forceReindex] - Re-index all files regardless of changes
 * @returns {Object} Sync statistics
 */
function syncProject(db, projectPath, options = {}) {
  const resolvedPath = path.resolve(projectPath);
  const projectName = path.basename(resolvedPath);

  const onProgress = options.onProgress || (() => {});
  const forceReindex = options.forceReindex || false;

  // Register or retrieve the project record
  const project = upsertProject(db, resolvedPath, projectName);
  const scanId = insertScanRecord(db, project.id);

  const stats = { added: 0, updated: 0, removed: 0, skipped: 0 };

  // Phase 1: Discover files on disk
  onProgress("scanning", 0, 0, resolvedPath);
  const discoveredFiles = scanDirectory(resolvedPath);
  const discoveredPaths = new Set(discoveredFiles.map((f) => f.relativePath));

  onProgress("discovered", discoveredFiles.length, discoveredFiles.length);

  // Phase 2: Process each discovered file
  const total = discoveredFiles.length;

  for (let i = 0; i < total; i++) {
    const fileInfo = discoveredFiles[i];
    onProgress("indexing", i + 1, total, fileInfo.relativePath);

    const existing = getFileRecord(db, project.id, fileInfo.relativePath);

    // Check if re-indexing is necessary
    if (!forceReindex && existing) {
      const mtimeMatch =
        existing.modified_at === fileInfo.stat.mtime.toISOString();
      const sizeMatch = existing.size_bytes === fileInfo.stat.size;

      if (mtimeMatch && sizeMatch) {
        // Fast path: mtime and size unchanged, very likely the same content
        stats.skipped++;
        continue;
      }
    }

    // Extract full metadata (reads the file content)
    const metadata = extractMetadata(
      fileInfo.absolutePath,
      fileInfo.stat,
      !fileInfo.oversized
    );

    // Double-check with content hash for files that changed mtime but not content
    if (!forceReindex && existing && existing.content_hash === metadata.content_hash) {
      // Content identical despite mtime change (e.g., touched but not edited)
      stats.skipped++;
      continue;
    }

    // Build the database record
    const record = {
      project_id: project.id,
      relative_path: fileInfo.relativePath,
      ...metadata,
    };

    upsertFile(db, record);

    if (existing) {
      stats.updated++;
    } else {
      stats.added++;
    }
  }

  // Phase 3: Remove stale records for files that no longer exist on disk
  onProgress("cleanup", 0, 0);
  const existingFiles = getProjectFiles(db, project.id);
  const stalePaths = existingFiles
    .map((f) => f.relative_path)
    .filter((rp) => !discoveredPaths.has(rp));

  if (stalePaths.length > 0) {
    removeFiles(db, project.id, stalePaths);
    stats.removed = stalePaths.length;
  }

  // Finalize
  completeScanRecord(db, scanId, stats);
  updateProjectLastScan(db, project.id);

  onProgress("complete", total, total);

  return {
    project: {
      id: project.id,
      name: projectName,
      path: resolvedPath,
    },
    stats,
    totalFiles: total,
  };
}

/**
 * Checks which files in a project need re-indexing without actually
 * performing the sync. Useful for previewing what a sync would do.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {string} projectPath
 * @returns {Object} Counts of files needing action
 */
function previewSync(db, projectPath) {
  const resolvedPath = path.resolve(projectPath);
  const project = upsertProject(
    db,
    resolvedPath,
    path.basename(resolvedPath)
  );

  const discoveredFiles = scanDirectory(resolvedPath);
  const discoveredPaths = new Set(discoveredFiles.map((f) => f.relativePath));

  let needsAdd = 0;
  let needsUpdate = 0;
  let needsRemove = 0;
  let unchanged = 0;

  for (const fileInfo of discoveredFiles) {
    const existing = getFileRecord(db, project.id, fileInfo.relativePath);
    if (!existing) {
      needsAdd++;
    } else {
      const mtimeMatch =
        existing.modified_at === fileInfo.stat.mtime.toISOString();
      const sizeMatch = existing.size_bytes === fileInfo.stat.size;
      if (mtimeMatch && sizeMatch) {
        unchanged++;
      } else {
        needsUpdate++;
      }
    }
  }

  const existingFiles = getProjectFiles(db, project.id);
  needsRemove = existingFiles.filter(
    (f) => !discoveredPaths.has(f.relative_path)
  ).length;

  return {
    totalOnDisk: discoveredFiles.length,
    needsAdd,
    needsUpdate,
    needsRemove,
    unchanged,
  };
}

module.exports = {
  syncProject,
  previewSync,
};
