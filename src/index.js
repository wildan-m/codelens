#!/usr/bin/env node

/**
 * index.js - Main entry point for CodeLens
 *
 * Provides both a CLI interface for scanning/searching and a web server
 * mode for interactive use. All operations use the shared SQLite database
 * stored in ~/.codelens/index.db.
 *
 * Usage:
 *   codelens serve [--port 3179]          Start the web server
 *   codelens scan <path> [--force]        Index a project directory
 *   codelens search <query> [--project]   Search indexed files
 *   codelens status [path]                Show project indexing status
 */

const path = require("path");
const { openDatabase } = require("./database");
const { syncProject, previewSync } = require("./sync");
const { buildContext } = require("./context");
const {
  listProjects,
  getProject,
  getProjectStats,
  searchFiles,
  searchAllProjects,
} = require("./database");
const { startServer } = require("./server");

const args = process.argv.slice(2);
const command = args[0];

function printUsage() {
  console.log(`
CodeLens - Local Codebase Intelligence

Usage:
  codelens serve [--port <port>]        Start the web interface (default: 3179)
  codelens scan <path> [--force]        Scan and index a project directory
  codelens search <query> [--project <id>] [--limit <n>]
                                        Search across indexed files
  codelens context <query> [--project <id>] [--tokens <n>]
                                        Build LLM context for a query
  codelens status [<path>]              Show index status for a project
  codelens projects                     List all indexed projects

Options:
  --port <port>      Server port (default: 3179)
  --force            Force re-index all files, ignoring cache
  --project <id>     Scope to a specific project ID
  --limit <n>        Maximum search results (default: 20)
  --tokens <n>       Token budget for context building (default: 8000)
  --db <path>        Custom database path (default: ~/.codelens/index.db)
  --help             Show this help message
`);
}

function getFlag(flag, defaultValue) {
  const idx = args.indexOf(flag);
  if (idx === -1) return defaultValue;
  return args[idx + 1] || defaultValue;
}

function hasFlag(flag) {
  return args.includes(flag);
}

async function main() {
  if (!command || command === "--help" || command === "-h") {
    printUsage();
    process.exit(0);
  }

  const dbPath = getFlag("--db", undefined);
  const db = openDatabase(dbPath);

  // Ensure clean shutdown
  process.on("SIGINT", () => {
    db.close();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    db.close();
    process.exit(0);
  });

  switch (command) {
    case "serve": {
      const port = parseInt(getFlag("--port", "3179"), 10);
      startServer(db, port);
      break;
    }

    case "scan": {
      const targetPath = args[1];
      if (!targetPath) {
        console.error("Error: Please specify a directory path to scan.");
        process.exit(1);
      }

      const resolvedPath = path.resolve(targetPath);
      const force = hasFlag("--force");

      console.log(`Scanning: ${resolvedPath}`);
      if (force) console.log("(force re-index enabled)");
      console.log("");

      const startTime = Date.now();

      const result = syncProject(db, resolvedPath, {
        forceReindex: force,
        onProgress: (stage, current, total, filePath) => {
          if (stage === "scanning") {
            process.stdout.write("\rDiscovering files...");
          } else if (stage === "discovered") {
            process.stdout.write(`\rDiscovered ${total} files.\n`);
          } else if (stage === "indexing") {
            process.stdout.write(
              `\rIndexing: ${current}/${total} - ${filePath || ""}`
            );
          } else if (stage === "cleanup") {
            process.stdout.write("\nCleaning up stale entries...");
          } else if (stage === "complete") {
            process.stdout.write("\n");
          }
        },
      });

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

      console.log(`\nScan complete in ${elapsed}s`);
      console.log(`  Added:   ${result.stats.added}`);
      console.log(`  Updated: ${result.stats.updated}`);
      console.log(`  Removed: ${result.stats.removed}`);
      console.log(`  Skipped: ${result.stats.skipped} (unchanged)`);
      console.log(`  Total:   ${result.totalFiles} files`);

      db.close();
      break;
    }

    case "search": {
      const query = args[1];
      if (!query) {
        console.error("Error: Please specify a search query.");
        process.exit(1);
      }

      const projectId = getFlag("--project", null);
      const limit = parseInt(getFlag("--limit", "20"), 10);

      let results;
      if (projectId) {
        results = searchFiles(db, parseInt(projectId, 10), query, limit);
      } else {
        results = searchAllProjects(db, query, limit);
      }

      if (results.length === 0) {
        console.log("No results found.");
      } else {
        console.log(`Found ${results.length} results:\n`);
        for (const file of results) {
          const projectLabel = file.project_name
            ? ` [${file.project_name}]`
            : "";
          console.log(`  ${file.relative_path}${projectLabel}`);
          console.log(
            `    ${file.language || "Unknown"} | ${file.line_count} lines | ${file.summary ? file.summary.substring(0, 80) : ""}`
          );
          console.log("");
        }
      }

      db.close();
      break;
    }

    case "context": {
      const query = args[1];
      if (!query) {
        console.error("Error: Please specify a query.");
        process.exit(1);
      }

      const projectId = getFlag("--project", null);
      const maxTokens = parseInt(getFlag("--tokens", "8000"), 10);

      const ctx = buildContext(db, {
        query,
        projectId: projectId ? parseInt(projectId, 10) : undefined,
        maxTokens,
      });

      console.log("=== Context Summary ===");
      console.log(`Query: ${ctx.query}`);
      console.log(
        `Files included: ${ctx.stats.files_included} of ${ctx.stats.files_considered} considered`
      );
      console.log(
        `Estimated tokens: ${ctx.stats.estimated_tokens} / ${ctx.stats.token_budget}`
      );
      console.log("");
      console.log("Files:");
      for (const f of ctx.files) {
        console.log(
          `  ${f.path} (${f.language || "unknown"}, content: ${f.included_content ? "yes" : "no"})`
        );
      }
      console.log("");
      console.log("=== Prepared Prompt ===");
      console.log(ctx.prompt);

      db.close();
      break;
    }

    case "status": {
      const targetPath = args[1];
      if (targetPath) {
        const resolvedPath = path.resolve(targetPath);
        const project = getProject(db, resolvedPath);
        if (!project) {
          console.log(`No index found for: ${resolvedPath}`);
          console.log("Run 'codelens scan <path>' to index this directory.");
        } else {
          const stats = getProjectStats(db, project.id);
          const preview = previewSync(db, resolvedPath);

          console.log(`Project: ${project.name}`);
          console.log(`Path:    ${project.root_path}`);
          console.log(`Indexed: ${project.last_scan || "never"}`);
          console.log("");
          console.log(`  Total files:    ${stats.total_files}`);
          console.log(
            `  Total size:     ${formatBytes(stats.total_bytes)}`
          );
          console.log(`  Total lines:    ${(stats.total_lines || 0).toLocaleString()}`);
          console.log("");
          console.log("Languages:");
          for (const lang of stats.languages) {
            console.log(
              `  ${lang.language}: ${lang.file_count} files, ${(lang.lines || 0).toLocaleString()} lines`
            );
          }

          if (preview.needsAdd || preview.needsUpdate || preview.needsRemove) {
            console.log("\nPending changes:");
            if (preview.needsAdd) console.log(`  New files:     ${preview.needsAdd}`);
            if (preview.needsUpdate) console.log(`  Modified:      ${preview.needsUpdate}`);
            if (preview.needsRemove) console.log(`  Removed:       ${preview.needsRemove}`);
          } else {
            console.log("\nIndex is up to date.");
          }
        }
      } else {
        // Show all projects
        const projects = listProjects(db);
        if (projects.length === 0) {
          console.log("No projects indexed yet.");
          console.log("Run 'codelens scan <path>' to index a directory.");
        } else {
          console.log("Indexed projects:\n");
          for (const p of projects) {
            const stats = getProjectStats(db, p.id);
            console.log(`  [${p.id}] ${p.name}`);
            console.log(`      Path: ${p.root_path}`);
            console.log(
              `      Files: ${stats.total_files} | Last scan: ${p.last_scan || "never"}`
            );
            console.log("");
          }
        }
      }

      db.close();
      break;
    }

    case "projects": {
      const projects = listProjects(db);
      if (projects.length === 0) {
        console.log("No projects indexed yet.");
      } else {
        console.log("Indexed projects:\n");
        for (const p of projects) {
          const stats = getProjectStats(db, p.id);
          console.log(`  [${p.id}] ${p.name}`);
          console.log(`      ${p.root_path}`);
          console.log(
            `      ${stats.total_files} files | ${(stats.total_lines || 0).toLocaleString()} lines | Last scan: ${p.last_scan || "never"}`
          );
          console.log("");
        }
      }

      db.close();
      break;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      db.close();
      process.exit(1);
  }
}

function formatBytes(bytes) {
  if (bytes == null || bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, exponent);
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
