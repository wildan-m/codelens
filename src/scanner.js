/**
 * scanner.js - Recursive file system scanner for CodeLens
 *
 * Walks a project directory tree, applies ignore rules, and yields
 * discovered source files for indexing. Designed to handle large
 * repositories efficiently by streaming results and respecting common
 * ignore patterns (node_modules, .git, build artifacts, etc.).
 */

const fs = require("fs");
const path = require("path");

/**
 * Directories that are always excluded from scanning regardless
 * of user configuration.
 */
const ALWAYS_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "__pycache__",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".cache",
  "coverage",
  ".venv",
  "venv",
  "env",
  ".env",
  ".idea",
  ".vscode",
  ".DS_Store",
  "vendor",
  "target",
  "out",
  "bin",
  "obj",
]);

/**
 * File extensions that CodeLens considers indexable source files.
 * Binary and media files are excluded to keep the index meaningful.
 */
const SOURCE_EXTENSIONS = new Set([
  // JavaScript / TypeScript
  ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
  // Python
  ".py", ".pyi",
  // Ruby
  ".rb", ".rake",
  // Go
  ".go",
  // Rust
  ".rs",
  // Java / Kotlin / Scala
  ".java", ".kt", ".kts", ".scala",
  // C / C++
  ".c", ".h", ".cpp", ".hpp", ".cc", ".hh", ".cxx",
  // C#
  ".cs",
  // Swift / Objective-C
  ".swift", ".m", ".mm",
  // PHP
  ".php",
  // Shell
  ".sh", ".bash", ".zsh", ".fish",
  // Web
  ".html", ".htm", ".css", ".scss", ".sass", ".less",
  ".vue", ".svelte",
  // Data / Config
  ".json", ".yaml", ".yml", ".toml", ".xml", ".ini", ".cfg",
  ".env",
  // Documentation
  ".md", ".mdx", ".rst", ".txt",
  // SQL
  ".sql",
  // Lua
  ".lua",
  // Elixir / Erlang
  ".ex", ".exs", ".erl",
  // Haskell
  ".hs",
  // R
  ".r", ".R",
  // Dart
  ".dart",
  // Misc
  ".graphql", ".gql", ".proto", ".tf", ".dockerfile",
]);

/**
 * Maximum file size to index (2 MB). Files larger than this are
 * recorded in metadata but their content is not stored in the database.
 */
const MAX_FILE_SIZE = 2 * 1024 * 1024;

/**
 * Recursively scans a directory and returns an array of file info objects.
 *
 * @param {string} rootDir - Absolute path to the project root
 * @param {Object} [options]
 * @param {Set<string>} [options.ignoreDirs] - Additional directory names to skip
 * @param {Set<string>} [options.extensions] - Override the default set of indexed extensions
 * @param {number} [options.maxFileSize] - Override the maximum file size
 * @returns {Array<{absolutePath: string, relativePath: string, stat: fs.Stats}>}
 */
function scanDirectory(rootDir, options = {}) {
  const ignoreDirs = options.ignoreDirs
    ? new Set([...ALWAYS_IGNORE_DIRS, ...options.ignoreDirs])
    : ALWAYS_IGNORE_DIRS;
  const extensions = options.extensions || SOURCE_EXTENSIONS;
  const maxSize = options.maxFileSize || MAX_FILE_SIZE;

  const results = [];

  function walk(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      // Permission denied or broken symlink - skip silently
      if (err.code === "EACCES" || err.code === "ENOENT") return;
      throw err;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name) && !entry.name.startsWith(".")) {
          walk(fullPath);
        }
        continue;
      }

      if (!entry.isFile()) continue;

      // Check extension
      const ext = path.extname(entry.name).toLowerCase();
      if (!extensions.has(ext) && !isSpecialFile(entry.name)) continue;

      // Stat the file for metadata
      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }

      // Skip files that exceed the size limit (still record them but flag)
      const relativePath = path.relative(rootDir, fullPath);
      results.push({
        absolutePath: fullPath,
        relativePath,
        stat,
        oversized: stat.size > maxSize,
      });
    }
  }

  walk(rootDir);
  return results;
}

/**
 * Checks for common project files that lack a traditional extension
 * but are still valuable for indexing (e.g., Dockerfile, Makefile).
 */
function isSpecialFile(filename) {
  const specialFiles = new Set([
    "Dockerfile",
    "Makefile",
    "Rakefile",
    "Gemfile",
    "Procfile",
    "Vagrantfile",
    ".gitignore",
    ".dockerignore",
    ".eslintrc",
    ".prettierrc",
    ".babelrc",
    ".editorconfig",
  ]);
  return specialFiles.has(filename);
}

/**
 * Parses a .gitignore-style file and returns patterns.
 * Used to respect project-specific ignore rules during scanning.
 *
 * @param {string} rootDir - Project root containing .gitignore
 * @returns {string[]} Array of ignore patterns
 */
function loadGitignorePatterns(rootDir) {
  const gitignorePath = path.join(rootDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return [];

  try {
    const content = fs.readFileSync(gitignorePath, "utf-8");
    return content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch {
    return [];
  }
}

module.exports = {
  scanDirectory,
  loadGitignorePatterns,
  SOURCE_EXTENSIONS,
  ALWAYS_IGNORE_DIRS,
  MAX_FILE_SIZE,
};
