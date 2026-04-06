/**
 * context.js - LLM context builder for CodeLens
 *
 * Selects and formats relevant file content from the index to build
 * a structured context window for LLM queries. The builder scores
 * files by search relevance, recency, and structural importance, then
 * assembles a prompt that fits within a configurable token budget.
 */

const { searchFiles, searchAllProjects, getProjectStats } = require("./database");

/**
 * Approximate token count for a string. Uses the rough heuristic of
 * ~4 characters per token, which holds reasonably well for code.
 *
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Selects the most relevant files for a query and assembles them into
 * a structured context payload. Files are ranked by FTS5 relevance and
 * trimmed to fit the token budget.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {Object} params
 * @param {string} params.query - The user's natural language question
 * @param {number} [params.projectId] - Limit to a specific project
 * @param {number} [params.maxTokens=8000] - Maximum context size in approximate tokens
 * @param {number} [params.maxFiles=15] - Maximum number of files to include
 * @param {boolean} [params.includeContent=true] - Include file content in context
 * @returns {Object} The prepared context object
 */
function buildContext(db, params) {
  const {
    query,
    projectId,
    maxTokens = 8000,
    maxFiles = 15,
    includeContent = true,
  } = params;

  // Retrieve search results ranked by relevance
  let results;
  if (projectId) {
    results = searchFiles(db, projectId, query, maxFiles * 2);
  } else {
    results = searchAllProjects(db, query, maxFiles * 2);
  }

  // Build context entries, respecting the token budget
  const contextEntries = [];
  let currentTokens = 0;

  // Reserve tokens for the system prompt framing and the user query
  const reservedTokens = estimateTokens(query) + 500;
  const availableTokens = maxTokens - reservedTokens;

  for (const file of results) {
    if (contextEntries.length >= maxFiles) break;
    if (currentTokens >= availableTokens) break;

    const entry = formatFileEntry(file, includeContent, availableTokens - currentTokens);
    const entryTokens = estimateTokens(entry.formatted);

    if (currentTokens + entryTokens > availableTokens) {
      // Try including just the metadata without content
      const metaOnly = formatFileEntry(file, false, 0);
      const metaTokens = estimateTokens(metaOnly.formatted);
      if (currentTokens + metaTokens <= availableTokens) {
        contextEntries.push(metaOnly);
        currentTokens += metaTokens;
      }
      continue;
    }

    contextEntries.push(entry);
    currentTokens += entryTokens;
  }

  // Assemble the full prompt
  const prompt = assemblePrompt(query, contextEntries, projectId ? null : undefined);

  return {
    query,
    files: contextEntries.map((e) => ({
      path: e.path,
      language: e.language,
      relevance: e.relevance,
      included_content: e.hasContent,
    })),
    prompt,
    stats: {
      files_considered: results.length,
      files_included: contextEntries.length,
      estimated_tokens: currentTokens + reservedTokens,
      token_budget: maxTokens,
    },
  };
}

/**
 * Formats a single file record into a context-ready entry.
 *
 * @param {Object} file - Database record with file metadata and content
 * @param {boolean} includeContent - Whether to include the file body
 * @param {number} remainingTokenBudget - Tokens available for this entry
 * @returns {Object}
 */
function formatFileEntry(file, includeContent, remainingTokenBudget) {
  const imports = safeParseJSON(file.imports, []);
  const header = [
    `## ${file.relative_path}`,
    `Language: ${file.language || "Unknown"}`,
    `Lines: ${file.line_count} | Size: ${formatBytes(file.size_bytes)}`,
  ];

  if (imports.length > 0) {
    header.push(`Dependencies: ${imports.join(", ")}`);
  }

  if (file.summary) {
    header.push(`Summary: ${file.summary}`);
  }

  let contentBlock = "";
  let hasContent = false;

  if (includeContent && file.content) {
    const maxContentTokens = remainingTokenBudget - estimateTokens(header.join("\n"));
    const maxContentChars = maxContentTokens * 4;

    if (file.content.length <= maxContentChars) {
      contentBlock = "\n```\n" + file.content + "\n```";
      hasContent = true;
    } else if (maxContentChars > 200) {
      // Truncate content to fit budget
      contentBlock =
        "\n```\n" +
        file.content.substring(0, maxContentChars - 50) +
        "\n... (truncated)\n```";
      hasContent = true;
    }
  }

  const formatted = header.join("\n") + contentBlock;

  return {
    path: file.relative_path,
    language: file.language,
    relevance: file.relevance,
    hasContent,
    formatted,
  };
}

/**
 * Assembles the final prompt string that would be sent to an LLM.
 * Includes a system-level preamble, the file context, and the user query.
 *
 * @param {string} query
 * @param {Array<Object>} contextEntries
 * @returns {string}
 */
function assemblePrompt(query, contextEntries) {
  const parts = [];

  parts.push(
    "You are a code intelligence assistant. You have been provided with " +
      "relevant source files from the user's codebase. Use this context to " +
      "answer their question accurately. Reference specific files and line " +
      "numbers when applicable. If the provided context is insufficient to " +
      "fully answer the question, state what additional information would help."
  );

  parts.push("");
  parts.push("--- BEGIN CODEBASE CONTEXT ---");
  parts.push("");

  for (const entry of contextEntries) {
    parts.push(entry.formatted);
    parts.push("");
  }

  parts.push("--- END CODEBASE CONTEXT ---");
  parts.push("");
  parts.push("User question: " + query);

  return parts.join("\n");
}

/**
 * Generates a standalone context summary for a project without a specific
 * query. Useful for providing project-level overviews to an LLM.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {number} projectId
 * @returns {Object}
 */
function buildProjectOverview(db, projectId) {
  const stats = getProjectStats(db, projectId);

  const overview = {
    total_files: stats.total_files,
    total_lines: stats.total_lines,
    total_size: formatBytes(stats.total_bytes),
    languages: stats.languages.map((l) => ({
      name: l.language,
      files: l.file_count,
      lines: l.lines,
    })),
  };

  const summaryText = [
    `Project contains ${stats.total_files} indexed files (${formatBytes(stats.total_bytes)}, ${stats.total_lines?.toLocaleString() || 0} lines).`,
    "",
    "Language breakdown:",
    ...stats.languages.map(
      (l) => `  - ${l.language}: ${l.file_count} files, ${l.lines?.toLocaleString() || 0} lines`
    ),
  ].join("\n");

  return { overview, summaryText };
}

/* ------------------------------------------------------------------ */
/*  Utilities                                                          */
/* ------------------------------------------------------------------ */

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

function safeParseJSON(str, fallback) {
  try {
    return JSON.parse(str) || fallback;
  } catch {
    return fallback;
  }
}

module.exports = {
  buildContext,
  buildProjectOverview,
  estimateTokens,
  formatBytes,
};
