// Sub-accounts: an account may sit under another account of the same main type (accumulated depreciation under the
// asset it wears down). Shared by the chart of accounts, the account form and the reports.

type Node = { id: string; parentId?: string | null; code: string };

/** The top account an account sits under (itself when it has no parent). A broken or looping chain stops where it breaks. */
export function rootOf<T extends Node>(a: T, byId: Map<string, T>): T {
  let cur = a;
  const seen = new Set<string>([a.id]);
  while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
    cur = byId.get(cur.parentId)!;
    seen.add(cur.id);
  }
  return cur;
}

/** The accounts in chart order: each parent, then its sub-accounts beneath it by code, with how deep each sits. */
export function treeOrder<T extends Node>(list: T[]): { a: T; depth: number }[] {
  const ids = new Set(list.map((a) => a.id));
  const kids = new Map<string, T[]>();
  const roots: T[] = [];
  for (const a of [...list].sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }))) {
    if (a.parentId && a.parentId !== a.id && ids.has(a.parentId)) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a]);
    else roots.push(a);
  }
  const out: { a: T; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (a: T, depth: number) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    out.push({ a, depth });
    for (const k of kids.get(a.id) ?? []) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  for (const a of list) if (!seen.has(a.id)) walk(a, 0); // a loop nobody reaches from the top still shows
  return out;
}

/** An account and every account beneath it, at any depth. */
export function withDescendants<T extends Node>(id: string, list: T[]): Set<string> {
  const out = new Set<string>([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const a of list) if (a.parentId && out.has(a.parentId) && !out.has(a.id)) { out.add(a.id); grew = true; }
  }
  return out;
}
