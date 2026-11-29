// 0.33: a catalogue of well-known MCP tool servers for Settings → Advanced → Tool servers. "Add" fills in
// the command (or web address) for you; a server that needs a folder or a key asks for it first.
// These are programs made by others: Lotus only starts them, and asks before each use of their tools.
// "needs": node (npx, from nodejs.org) or uv (uvx, from docs.astral.sh/uv), checked with mcp_requirements.

export interface CatalogField { key: string; label: string; kind: 'folder' | 'secret' | 'file'; placeholder?: string }
export interface CatalogEntry {
  id: string;
  name: string;
  /** One line on what it gives Lotus. */
  what: string;
  maker: string;
  licence: string;
  link: string;
  needs: 'node' | 'uv' | null;
  /** stdio servers: the program and its arguments; {key} is replaced by a field's value. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Web servers: the address and headers. */
  url?: string;
  headers?: Record<string, string>;
  fields?: CatalogField[];
  /** Only for people who know what it does (changes files, runs a browser…). */
  caution?: string;
}

export const MCP_CATALOG: CatalogEntry[] = [
  { id: 'fetch', name: 'Fetch', what: 'Reads any web page as clean text (an alternative to Lotus’s own reader).', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch', needs: 'uv', command: 'uvx', args: ['mcp-server-fetch'] },
  { id: 'time', name: 'Time', what: 'The time in any city and time-zone conversions.', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time', needs: 'uv', command: 'uvx', args: ['mcp-server-time'] },
  { id: 'memory-graph', name: 'Knowledge Graph Memory', what: 'A separate memory of people, things and how they relate, kept in a file.', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory', needs: 'node', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
  { id: 'sequential-thinking', name: 'Sequential Thinking', what: 'Helps a model plan a hard problem step by step, revising as it goes.', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking', needs: 'node', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
  { id: 'filesystem', name: 'Filesystem', what: 'Read, search, move and edit files in one folder you choose.', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', needs: 'node', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '{folder}'], fields: [{ key: 'folder', label: 'Folder it may use', kind: 'folder' }], caution: 'It can change and move files in that folder.' },
  { id: 'git', name: 'Git', what: 'Look through a project’s history, branches and changes (log, diff, blame).', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git', needs: 'uv', command: 'uvx', args: ['mcp-server-git', '--repository', '{folder}'], fields: [{ key: 'folder', label: 'Project folder', kind: 'folder' }] },
  { id: 'sqlite', name: 'SQLite', what: 'Ask questions of a SQLite database file and change it.', maker: 'Model Context Protocol', licence: 'MIT', link: 'https://github.com/modelcontextprotocol/servers-archived/tree/main/src/sqlite', needs: 'uv', command: 'uvx', args: ['mcp-server-sqlite', '--db-path', '{file}'], fields: [{ key: 'file', label: 'Database file', kind: 'file', placeholder: 'C:\\Users\\me\\data.db' }], caution: 'It can change the database.' },
  { id: 'playwright', name: 'Playwright Browser', what: 'Drives a real browser by its page structure: fast and good with forms.', maker: 'Microsoft', licence: 'Apache-2.0', link: 'https://github.com/microsoft/playwright-mcp', needs: 'node', command: 'npx', args: ['-y', '@playwright/mcp@latest'], caution: 'It can click and type on websites.' },
  { id: 'duckduckgo', name: 'DuckDuckGo Search', what: 'Another web search (no key needed).', maker: 'Nick Clyde', licence: 'MIT', link: 'https://github.com/nickclyde/duckduckgo-mcp-server', needs: 'uv', command: 'uvx', args: ['duckduckgo-mcp-server'] },
  { id: 'brave', name: 'Brave Search', what: 'Web, news and image search from Brave (free key from brave.com/search/api).', maker: 'Brave', licence: 'MIT', link: 'https://github.com/brave/brave-search-mcp-server', needs: 'node', command: 'npx', args: ['-y', '@brave/brave-search-mcp-server'], env: { BRAVE_API_KEY: '{key}' }, fields: [{ key: 'key', label: 'Brave Search API key', kind: 'secret' }] },
  { id: 'context7', name: 'Context7 Docs', what: 'Up-to-date documentation and examples for programming libraries.', maker: 'Upstash', licence: 'MIT', link: 'https://github.com/upstash/context7', needs: 'node', command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
  { id: 'github', name: 'GitHub', what: 'Issues, pull requests, code search and repositories on GitHub (with your token).', maker: 'GitHub', licence: 'MIT', link: 'https://github.com/github/github-mcp-server', needs: null, url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer {key}' }, fields: [{ key: 'key', label: 'GitHub personal access token', kind: 'secret', placeholder: 'github_pat_…' }], caution: 'It can open issues and pull requests in your name.' },
];

export const NEEDS_LABEL: Record<'node' | 'uv', { name: string; link: string }> = {
  node: { name: 'Node.js', link: 'https://nodejs.org' },
  uv: { name: 'uv', link: 'https://docs.astral.sh/uv/getting-started/installation/' },
};

/** The server entry for Settings, with the fields filled in, or what is missing. */
export function catalogConfig(e: CatalogEntry, values: Record<string, string>, id: string): { id: string; name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; enabled: boolean } | { missing: string } {
  for (const f of e.fields ?? []) if (!String(values[f.key] ?? '').trim()) return { missing: f.label };
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(values[k] ?? '').trim());
  const map = (o?: Record<string, string>) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fill(v)])) : undefined);
  return {
    id, name: e.name, enabled: true,
    ...(e.command ? { command: e.command, args: (e.args ?? []).map(fill) } : {}),
    ...(e.env ? { env: map(e.env) } : {}),
    ...(e.url ? { url: e.url, headers: map(e.headers) } : {}),
  };
}
