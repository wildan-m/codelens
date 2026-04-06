/**
 * server.js - Express web server and REST API for CodeLens
 *
 * Provides a clean web interface for searching indexed codebases and
 * building LLM context. All heavy lifting is delegated to the database
 * and context modules; this layer handles HTTP routing and response
 * formatting.
 */

const express = require("express");
const path = require("path");
const {
  listProjects,
  getProject,
  searchFiles,
  searchAllProjects,
  getProjectStats,
  getProjectFiles,
  getRecentScans,
} = require("./database");
const { buildContext, buildProjectOverview, formatBytes } = require("./context");
const { syncProject, previewSync } = require("./sync");

/**
 * Creates and configures the Express application.
 *
 * @param {import("better-sqlite3").Database} db - Open database handle
 * @returns {import("express").Application}
 */
function createApp(db) {
  const app = express();

  app.use(express.json());
  app.use(express.static(path.join(__dirname, "..", "public")));

  // ----------------------------------------------------------------
  //  API Routes
  // ----------------------------------------------------------------

  /**
   * GET /api/projects
   * Lists all indexed projects with basic statistics.
   */
  app.get("/api/projects", (_req, res) => {
    try {
      const projects = listProjects(db);
      const enriched = projects.map((p) => {
        const stats = getProjectStats(db, p.id);
        return { ...p, ...stats };
      });
      res.json({ projects: enriched });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects/:id/stats
   * Detailed statistics for a single project.
   */
  app.get("/api/projects/:id/stats", (req, res) => {
    try {
      const stats = getProjectStats(db, parseInt(req.params.id, 10));
      res.json(stats);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects/:id/files
   * Lists all indexed files in a project.
   */
  app.get("/api/projects/:id/files", (req, res) => {
    try {
      const projectId = parseInt(req.params.id, 10);
      const files = getProjectFiles(db, projectId);
      // Strip content from the response to keep payloads manageable
      const stripped = files.map(({ content, ...rest }) => rest);
      res.json({ files: stripped, total: stripped.length });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects/:id/scans
   * Recent scan history for a project.
   */
  app.get("/api/projects/:id/scans", (req, res) => {
    try {
      const projectId = parseInt(req.params.id, 10);
      const scans = getRecentScans(db, projectId);
      res.json({ scans });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/scan
   * Triggers an incremental sync for a project directory.
   *
   * Body: { path: "/absolute/path/to/project", force?: boolean }
   */
  app.post("/api/scan", (req, res) => {
    try {
      const { path: projectPath, force } = req.body;
      if (!projectPath) {
        return res.status(400).json({ error: "Missing 'path' in request body" });
      }

      const result = syncProject(db, projectPath, {
        forceReindex: !!force,
        onProgress: () => {},
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/scan/preview
   * Previews what an incremental sync would do without executing it.
   *
   * Body: { path: "/absolute/path/to/project" }
   */
  app.post("/api/scan/preview", (req, res) => {
    try {
      const { path: projectPath } = req.body;
      if (!projectPath) {
        return res.status(400).json({ error: "Missing 'path' in request body" });
      }

      const preview = previewSync(db, projectPath);
      res.json(preview);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/search
   * Full-text search across indexed files.
   *
   * Query params:
   *   q         - Search query (required)
   *   project   - Project ID to scope the search (optional)
   *   limit     - Maximum results (default 20)
   */
  app.get("/api/search", (req, res) => {
    try {
      const { q, project, limit } = req.query;
      if (!q) {
        return res.status(400).json({ error: "Missing 'q' query parameter" });
      }

      const maxResults = parseInt(limit, 10) || 20;
      let results;

      if (project) {
        results = searchFiles(db, parseInt(project, 10), q, maxResults);
      } else {
        results = searchAllProjects(db, q, maxResults);
      }

      // Strip full content from search results to keep response size reasonable
      const cleaned = results.map(({ content, ...rest }) => ({
        ...rest,
        imports: safeParseJSON(rest.imports, []),
      }));

      res.json({ query: q, results: cleaned, total: cleaned.length });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/context
   * Builds an LLM-ready context payload for a natural language query.
   *
   * Body: {
   *   query: "How does authentication work?",
   *   projectId?: 1,
   *   maxTokens?: 8000,
   *   maxFiles?: 15,
   *   includeContent?: true
   * }
   */
  app.post("/api/context", (req, res) => {
    try {
      const { query, projectId, maxTokens, maxFiles, includeContent } = req.body;
      if (!query) {
        return res.status(400).json({ error: "Missing 'query' in request body" });
      }

      const context = buildContext(db, {
        query,
        projectId,
        maxTokens,
        maxFiles,
        includeContent,
      });

      res.json(context);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects/:id/overview
   * Generates a project-level summary suitable for LLM context.
   */
  app.get("/api/projects/:id/overview", (req, res) => {
    try {
      const projectId = parseInt(req.params.id, 10);
      const overview = buildProjectOverview(db, projectId);
      res.json(overview);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ----------------------------------------------------------------
  //  SPA fallback - serve index.html for all non-API routes
  // ----------------------------------------------------------------
  app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });

  return app;
}

/**
 * Starts the HTTP server on the specified port.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {number} [port=3179]
 * @returns {import("http").Server}
 */
function startServer(db, port = 3179) {
  const app = createApp(db);

  return app.listen(port, () => {
    console.log(`CodeLens server running at http://localhost:${port}`);
    console.log("Press Ctrl+C to stop.\n");
  });
}

function safeParseJSON(str, fallback) {
  try {
    return JSON.parse(str) || fallback;
  } catch {
    return fallback;
  }
}

module.exports = {
  createApp,
  startServer,
};
