import type { CatalogTool, ToolMeta } from './catalog.js';

/**
 * The tool finder (design section 5.6): lexical BM25 over name, title, description and manifest tags,
 * with a few synonyms in the person's words. In memory, no model call.
 */

/** Words people use → words the catalogue uses. */
const SYNONYMS: Record<string, string[]> = {
  ticket: ['request'],
  tickets: ['request'],
  case: ['request'],
  task: ['request', 'inbox'],
  tasks: ['request', 'inbox'],
  approval: ['approve', 'request'],
  approvals: ['approve', 'request'],
  file: ['document', 'doc', 'upload'],
  files: ['document', 'doc', 'upload'],
  pdf: ['document', 'doc'],
  invoice: ['document', 'ap', 'request'],
  invoices: ['document', 'ap', 'request'],
  folder: ['repository', 'folder'],
  folders: ['repository', 'folder'],
  cabinet: ['repository'],
  bot: ['agent'],
  evaluate: ['evaluation', 'test'],
  test: ['evaluation', 'try'],
  ai: ['agent', 'summary'],
  process: ['workflow'],
  flow: ['workflow'],
  step: ['workflow', 'stage'],
  stage: ['step', 'workflow'],
  entry: ['form'],
  entries: ['form'],
  signature: ['sign'],
  esign: ['sign'],
  mail: ['email', 'mailbox'],
  inbox: ['inbox', 'request'],
  delete: ['delete', 'trash', 'remove'],
  remove: ['delete', 'remove'],
  find: ['search', 'query', 'list'],
  search: ['search', 'query', 'find'],
  show: ['get', 'list'],
  user: ['user', 'person'],
  people: ['user'],
  permission: ['role', 'security'],
};

/** Plurals to singular, so "invoices" and "invoice" meet. Kept naive on purpose. */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

const STOP = new Set(['a', 'an', 'the', 'my', 'to', 'of', 'for', 'in', 'on', 'and', 'or', 'with', 'from', 'all', 'me', 'i', 'it', 'is', 'this', 'that', 'how', 'do', 'can']);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map(stem);
}

/** The person's own words weigh 1, synonyms half: a synonym helps find a tool but never beats an exact word. */
function expand(words: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of words) out.set(w, 1);
  for (const w of words) {
    for (const s of SYNONYMS[w] ?? SYNONYMS[w + 's'] ?? []) {
      const t = stem(s);
      if (!out.has(t)) out.set(t, 0.5);
    }
  }
  return out;
}

interface Doc {
  name: string;
  tf: Map<string, number>;
  length: number;
}

export interface FinderHit {
  tool: CatalogTool;
  score: number;
  matched: string[];
}

export class ToolFinder {
  private readonly docs: Doc[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;
  private readonly byName: Map<string, CatalogTool>;

  constructor(tools: CatalogTool[]) {
    this.byName = new Map(tools.map((t) => [t.name, t]));
    this.docs = tools.map((t) => {
      const m = t._meta['ezofis/mcp'] as ToolMeta;
      // The name and title count three times: they are what the tool is.
      const nameWords = tokenize(t.name.replace(/_/g, ' ') + ' ' + (t.title ?? ''));
      const words = [
        ...nameWords,
        ...nameWords,
        ...nameWords,
        ...tokenize(t.description ?? ''),
        ...tokenize((m.tags ?? []).join(' ')),
        ...tokenize(m.toolset),
      ];
      const tf = new Map<string, number>();
      for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
      for (const w of tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      return { name: t.name, tf, length: words.length };
    });
    this.avgLength = this.docs.reduce((n, d) => n + d.length, 0) / Math.max(1, this.docs.length);
  }

  search(query: string, filter: (tool: CatalogTool) => boolean = () => true, limit = 10): FinderHit[] {
    const terms = expand(tokenize(query));
    if (!terms.size) return [];
    const N = this.docs.length;
    const k1 = 1.2;
    const b = 0.75;
    const hits: FinderHit[] = [];
    for (const d of this.docs) {
      const tool = this.byName.get(d.name)!;
      if (!filter(tool)) continue;
      let score = 0;
      const matched: string[] = [];
      for (const [term, weight] of terms) {
        const f = d.tf.get(term);
        if (!f) continue;
        const n = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        score += weight * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / this.avgLength)));
        matched.push(term);
      }
      if (score > 0) hits.push({ tool, score, matched });
    }
    hits.sort((a, b2) => b2.score - a.score || a.tool.name.localeCompare(b2.tool.name));
    return hits.slice(0, limit);
  }
}
