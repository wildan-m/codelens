/**
 * metadata.js - File metadata and content extraction for CodeLens
 *
 * Extracts structured metadata from source files: content hashing,
 * language detection, line counting, import/dependency parsing, and
 * content summarization. Each extractor is designed for the specific
 * characteristics of its target language.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * Map from file extension to canonical language name.
 */
const EXTENSION_LANGUAGE_MAP = {
  ".js": "JavaScript",
  ".jsx": "JavaScript (JSX)",
  ".ts": "TypeScript",
  ".tsx": "TypeScript (TSX)",
  ".mjs": "JavaScript (ESM)",
  ".cjs": "JavaScript (CJS)",
  ".py": "Python",
  ".pyi": "Python (Stub)",
  ".rb": "Ruby",
  ".rake": "Ruby",
  ".go": "Go",
  ".rs": "Rust",
  ".java": "Java",
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".scala": "Scala",
  ".c": "C",
  ".h": "C/C++ Header",
  ".cpp": "C++",
  ".hpp": "C++ Header",
  ".cc": "C++",
  ".cxx": "C++",
  ".cs": "C#",
  ".swift": "Swift",
  ".m": "Objective-C",
  ".mm": "Objective-C++",
  ".php": "PHP",
  ".sh": "Shell",
  ".bash": "Bash",
  ".zsh": "Zsh",
  ".html": "HTML",
  ".htm": "HTML",
  ".css": "CSS",
  ".scss": "SCSS",
  ".sass": "Sass",
  ".less": "Less",
  ".vue": "Vue",
  ".svelte": "Svelte",
  ".json": "JSON",
  ".yaml": "YAML",
  ".yml": "YAML",
  ".toml": "TOML",
  ".xml": "XML",
  ".sql": "SQL",
  ".md": "Markdown",
  ".mdx": "MDX",
  ".rst": "reStructuredText",
  ".lua": "Lua",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".erl": "Erlang",
  ".hs": "Haskell",
  ".r": "R",
  ".R": "R",
  ".dart": "Dart",
  ".graphql": "GraphQL",
  ".gql": "GraphQL",
  ".proto": "Protocol Buffers",
  ".tf": "Terraform",
};

/**
 * Computes a SHA-256 hash of the file content for change detection.
 *
 * @param {string} filePath - Absolute path to the file
 * @returns {string} Hex-encoded SHA-256 hash
 */
function computeContentHash(filePath) {
  const content = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(content).digest("hex");
}

/**
 * Determines the programming language from the file extension.
 *
 * @param {string} filePath
 * @returns {string|null}
 */
function detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] || null;
}

/**
 * Reads the file and counts the number of lines.
 *
 * @param {string} filePath
 * @returns {number}
 */
function countLines(filePath) {
  try {
    const content = fs.readFileSync(filePath, "utf-8");
    if (!content) return 0;
    return content.split("\n").length;
  } catch {
    return 0;
  }
}

/**
 * Extracts import/require statements from a source file. Supports
 * JavaScript/TypeScript (import/require), Python (import/from...import),
 * Go, Rust, Java, and C/C++ include directives.
 *
 * @param {string} filePath
 * @param {string} [language]
 * @returns {string[]} Array of imported module/package names
 */
function extractImports(filePath, language) {
  let content;
  try {
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return [];
  }

  const lang = (language || "").toLowerCase();
  const imports = new Set();

  if (
    lang.includes("javascript") ||
    lang.includes("typescript") ||
    lang.includes("jsx") ||
    lang.includes("tsx") ||
    lang.includes("esm") ||
    lang.includes("cjs")
  ) {
    // ES module imports: import X from 'module'
    const esImportRe = /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let match;
    while ((match = esImportRe.exec(content)) !== null) {
      imports.add(match[1]);
    }

    // CommonJS requires: require('module')
    const requireRe = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = requireRe.exec(content)) !== null) {
      imports.add(match[1]);
    }

    // Dynamic imports: import('module')
    const dynamicRe = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = dynamicRe.exec(content)) !== null) {
      imports.add(match[1]);
    }
  } else if (lang.includes("python")) {
    // import module / from module import name
    const pyImportRe = /^\s*(?:from\s+([\w.]+)|import\s+([\w.]+))/gm;
    let match;
    while ((match = pyImportRe.exec(content)) !== null) {
      imports.add(match[1] || match[2]);
    }
  } else if (lang === "go") {
    // Go imports
    const goSingleRe = /import\s+"([^"]+)"/g;
    let match;
    while ((match = goSingleRe.exec(content)) !== null) {
      imports.add(match[1]);
    }
    const goBlockRe = /import\s*\(([\s\S]*?)\)/g;
    while ((match = goBlockRe.exec(content)) !== null) {
      const block = match[1];
      const lineRe = /"([^"]+)"/g;
      let lineMatch;
      while ((lineMatch = lineRe.exec(block)) !== null) {
        imports.add(lineMatch[1]);
      }
    }
  } else if (lang === "rust") {
    const rustRe = /use\s+([\w:]+)/g;
    let match;
    while ((match = rustRe.exec(content)) !== null) {
      imports.add(match[1]);
    }
  } else if (lang === "java" || lang === "kotlin" || lang === "scala") {
    const javaRe = /import\s+([\w.]+)/g;
    let match;
    while ((match = javaRe.exec(content)) !== null) {
      imports.add(match[1]);
    }
  } else if (
    lang.includes("c") ||
    lang.includes("c++") ||
    lang.includes("header") ||
    lang.includes("objective")
  ) {
    const includeRe = /#include\s*[<"]([^>"]+)[>"]/g;
    let match;
    while ((match = includeRe.exec(content)) !== null) {
      imports.add(match[1]);
    }
  }

  return Array.from(imports);
}

/**
 * Generates a short summary of the file content. Extracts leading
 * comments, function/class declarations, and structural elements to
 * provide a meaningful description without the full file text.
 *
 * @param {string} filePath
 * @param {string} [language]
 * @param {number} [maxLength=500] - Maximum summary length in characters
 * @returns {string}
 */
function generateSummary(filePath, language, maxLength = 500) {
  let content;
  try {
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }

  if (!content.trim()) return "(empty file)";

  const lines = content.split("\n");
  const summaryParts = [];

  // Extract leading comment block (file-level documentation)
  const leadingComment = extractLeadingComment(lines);
  if (leadingComment) {
    summaryParts.push(leadingComment);
  }

  // Extract structural declarations (functions, classes, exports)
  const declarations = extractDeclarations(lines, language);
  if (declarations.length > 0) {
    summaryParts.push("Declares: " + declarations.join(", "));
  }

  const summary = summaryParts.join(" | ");
  if (summary.length > maxLength) {
    return summary.substring(0, maxLength - 3) + "...";
  }
  return summary || lines.slice(0, 5).join(" ").substring(0, maxLength);
}

/**
 * Pulls the first comment block from the top of a file.
 */
function extractLeadingComment(lines) {
  const parts = [];
  let inBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Single-line comments at file start
    if (!inBlock && (trimmed.startsWith("//") || trimmed.startsWith("#"))) {
      parts.push(trimmed.replace(/^\/\/\s?|^#\s?/, ""));
      continue;
    }

    // Block comment start
    if (!inBlock && (trimmed.startsWith("/*") || trimmed.startsWith("/**"))) {
      inBlock = true;
      const text = trimmed.replace(/^\/\*\*?\s?/, "").replace(/\*\/\s?$/, "");
      if (text) parts.push(text);
      if (trimmed.endsWith("*/")) break;
      continue;
    }

    // Inside block comment
    if (inBlock) {
      if (trimmed.endsWith("*/")) {
        const text = trimmed.replace(/\*\/\s?$/, "").replace(/^\*\s?/, "");
        if (text) parts.push(text);
        break;
      }
      const text = trimmed.replace(/^\*\s?/, "");
      if (text) parts.push(text);
      continue;
    }

    // Stop at first non-comment, non-empty line
    if (trimmed) break;
  }

  return parts.join(" ").trim();
}

/**
 * Extracts function, class, and export declarations from source lines.
 */
function extractDeclarations(lines, language) {
  const lang = (language || "").toLowerCase();
  const declarations = [];
  const seen = new Set();
  const limit = 15;

  for (const line of lines) {
    if (declarations.length >= limit) break;
    const trimmed = line.trim();

    let name = null;

    if (
      lang.includes("javascript") ||
      lang.includes("typescript") ||
      lang.includes("jsx") ||
      lang.includes("tsx")
    ) {
      // function declarations
      const funcMatch = trimmed.match(
        /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)/
      );
      if (funcMatch) name = `function ${funcMatch[1]}`;

      // class declarations
      const classMatch = trimmed.match(
        /^(?:export\s+)?(?:default\s+)?class\s+(\w+)/
      );
      if (classMatch) name = `class ${classMatch[1]}`;

      // const/let arrow functions or named exports
      const constMatch = trimmed.match(
        /^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=/
      );
      if (constMatch && trimmed.includes("=>")) {
        name = `function ${constMatch[1]}`;
      }
    } else if (lang.includes("python")) {
      const defMatch = trimmed.match(/^(?:async\s+)?def\s+(\w+)/);
      if (defMatch) name = `function ${defMatch[1]}`;

      const pyClassMatch = trimmed.match(/^class\s+(\w+)/);
      if (pyClassMatch) name = `class ${pyClassMatch[1]}`;
    } else if (lang === "go") {
      const goFuncMatch = trimmed.match(/^func\s+(?:\(.*?\)\s+)?(\w+)/);
      if (goFuncMatch) name = `function ${goFuncMatch[1]}`;

      const goTypeMatch = trimmed.match(/^type\s+(\w+)\s+struct/);
      if (goTypeMatch) name = `struct ${goTypeMatch[1]}`;
    } else if (lang === "rust") {
      const rustFnMatch = trimmed.match(/^pub\s+(?:async\s+)?fn\s+(\w+)/);
      if (rustFnMatch) name = `function ${rustFnMatch[1]}`;

      const rustStructMatch = trimmed.match(/^pub\s+struct\s+(\w+)/);
      if (rustStructMatch) name = `struct ${rustStructMatch[1]}`;
    } else if (lang === "java" || lang === "kotlin" || lang === "c#") {
      const jClassMatch = trimmed.match(
        /^(?:public|private|protected)?\s*(?:static\s+)?(?:abstract\s+)?class\s+(\w+)/
      );
      if (jClassMatch) name = `class ${jClassMatch[1]}`;

      const jMethodMatch = trimmed.match(
        /^(?:public|private|protected)\s+(?:static\s+)?(?:\w+\s+)?(\w+)\s*\(/
      );
      if (jMethodMatch && !jMethodMatch[1].match(/^(if|for|while|switch)$/)) {
        name = `method ${jMethodMatch[1]}`;
      }
    }

    if (name && !seen.has(name)) {
      seen.add(name);
      declarations.push(name);
    }
  }

  return declarations;
}

/**
 * Extracts all metadata for a single file. This is the main entry point
 * called by the sync engine for each file that needs (re-)indexing.
 *
 * @param {string} filePath - Absolute path
 * @param {fs.Stats} stat - Pre-fetched stat object
 * @param {boolean} [includeContent=true] - Whether to read and store content
 * @returns {Object} Metadata record ready for database insertion
 */
function extractMetadata(filePath, stat, includeContent = true) {
  const language = detectLanguage(filePath);
  const contentHash = computeContentHash(filePath);
  const lineCount = countLines(filePath);
  const imports = extractImports(filePath, language);
  const summary = generateSummary(filePath, language);

  let content = null;
  if (includeContent && stat.size <= 2 * 1024 * 1024) {
    try {
      content = fs.readFileSync(filePath, "utf-8");
    } catch {
      content = null;
    }
  }

  return {
    absolute_path: filePath,
    extension: path.extname(filePath).toLowerCase() || null,
    language,
    size_bytes: stat.size,
    line_count: lineCount,
    content_hash: contentHash,
    modified_at: stat.mtime.toISOString(),
    imports: JSON.stringify(imports),
    content,
    summary,
  };
}

module.exports = {
  extractMetadata,
  computeContentHash,
  detectLanguage,
  countLines,
  extractImports,
  generateSummary,
  EXTENSION_LANGUAGE_MAP,
};
