# CodeLens

A local codebase intelligence tool that indexes your project files, extracts structured metadata, and provides full-text search with LLM-ready context building. CodeLens scans source directories, stores file metadata and content in a local SQLite database with FTS5, and serves a web UI for searching and building contextual prompts for LLM-assisted code understanding.

## Features

- **Recursive file system scanning** with smart ignore rules (node_modules, .git, build artifacts, etc.)
- **Metadata extraction** — language detection, line count, file size, content hashing, import/dependency parsing, and content summarization
- **SQLite storage with FTS5** full-text search for fast, ranked queries across large codebases
- **Incremental sync** — compares mtime, file size, and content hash to skip unchanged files on subsequent scans
- **LLM context builder** — selects the most relevant files for a query, formats them with metadata and content, and assembles a structured prompt within a configurable token budget
- **Web interface** — clean search UI with project management, scan triggering, and context preview
- **REST API** — programmatic access to all scanning, searching, and context-building operations
- **CLI** — command-line interface for scripting and automation

## Installation

```bash
git clone https://github.com/wilfriedago/codelens.git
cd codelens
npm install
```

## Usage

### Start the web server

```bash
npm start
# or
node src/index.js serve --port 3179
```

Open `http://localhost:3179` in your browser.

### Index a project

```bash
# Via CLI
node src/index.js scan /path/to/your/project

# Force full re-index (ignore cache)
node src/index.js scan /path/to/your/project --force
```

Or use the **Scan** tab in the web UI.

### Search

```bash
# CLI search
node src/index.js search "authentication middleware"

# Scope to a specific project
node src/index.js search "database connection" --project 1
```

### Build LLM context

```bash
# Generate a context payload for an LLM query
node src/index.js context "How does the routing system work?" --project 1 --tokens 8000
```

This outputs a structured prompt containing the most relevant files, their metadata, and content — ready to be sent to an LLM API.

### Check project status

```bash
# List all indexed projects
node src/index.js projects

# Status of a specific project
node src/index.js status /path/to/your/project
```

## REST API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/projects` | List all indexed projects with stats |
| `GET` | `/api/projects/:id/stats` | Project statistics and language breakdown |
| `GET` | `/api/projects/:id/files` | List all indexed files in a project |
| `GET` | `/api/projects/:id/scans` | Recent scan history |
| `GET` | `/api/projects/:id/overview` | Project summary for LLM context |
| `POST` | `/api/scan` | Trigger incremental sync (`{ path, force? }`) |
| `POST` | `/api/scan/preview` | Preview pending changes (`{ path }`) |
| `GET` | `/api/search?q=...&project=...&limit=...` | Full-text search |
| `POST` | `/api/context` | Build LLM context (`{ query, projectId?, maxTokens?, maxFiles?, includeContent? }`) |

## How It Works

### Scanning

The scanner recursively walks a project directory, filtering by file extension and applying ignore rules. For each source file, it extracts:

- File path, extension, and detected language
- File size and line count
- SHA-256 content hash
- Import/dependency statements (supports JS/TS, Python, Go, Rust, Java, C/C++)
- A structured summary from leading comments and declarations

### Incremental Sync

On subsequent scans, CodeLens compares each file's modification time and size against the stored record. Files that haven't changed are skipped entirely. If mtime or size differs, the content hash is recomputed — if the hash still matches (e.g., the file was touched but not edited), the file is skipped. This makes re-scans fast even on large codebases.

### Context Building

When you query CodeLens, the context builder:

1. Runs an FTS5 search to find the most relevant files
2. Ranks results by BM25 relevance score
3. Iterates through results, adding file metadata and content to the context window
4. Respects a configurable token budget, truncating or omitting content as needed
5. Assembles a structured prompt with system instructions, file context, and the user query

The resulting prompt is formatted for direct use with any LLM API.

## Configuration

CodeLens stores its database at `~/.codelens/index.db` by default. Override with `--db`:

```bash
node src/index.js serve --db /custom/path/index.db
```

## Tech Stack

- **Node.js** — Runtime
- **Express** — HTTP server and API routing
- **better-sqlite3** — SQLite bindings with FTS5 support
- **crypto** — SHA-256 content hashing

## License

MIT
