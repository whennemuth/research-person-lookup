/**
 * Huron's units and roles, as the search uses them: to turn orgId, orgName and role names into HRNs, to find a unit's
 * sub-units, and to name units in responses; and as the picklists serve them (/api/orgs, /api/roles). Both lists are
 * small (3,567 units and 39 roles in preview), so each is loaded whole and indexed in memory. Where they come from (the
 * org and role tables, or Huron itself for the search harness) is a ListSource's business.
 */
import { createHash } from 'crypto';

export type OrgEntry = {
  /** The unit's BU code: its Huron sourceIdentifier (what CDM records and DataMapper's org lookups use) */
  id: string;
  hrn: string;
  name: string;
  parentHrn?: string;
  active?: boolean;
};

export type RoleEntry = { hrn: string; name: string; description?: string };

/** A list's version for HTTP caching: the same entries, in any order, give the same tag */
const etagOf = (entries: object[], key: (entry: any) => string): string => {
  const sorted = [...entries].sort((a, b) => key(a).localeCompare(key(b)));
  return `"${createHash('sha256').update(JSON.stringify(sorted)).digest('base64url').slice(0, 27)}"`;
};

export class OrgIndex {
  readonly etag: string;
  private readonly ids = new Map<string, OrgEntry>();
  private readonly hrns = new Map<string, OrgEntry>();
  private readonly names = new Map<string, OrgEntry[]>();
  private readonly children = new Map<string, OrgEntry[]>();

  constructor(readonly entries: OrgEntry[]) {
    this.etag = etagOf(entries, entry => entry.hrn);
    for (const entry of entries) {
      this.ids.set(entry.id.toLowerCase(), entry);
      this.hrns.set(entry.hrn, entry);
      const name = entry.name.trim().toLowerCase();
      this.names.set(name, [...(this.names.get(name) ?? []), entry]);
      if (entry.parentHrn) {
        this.children.set(entry.parentHrn, [...(this.children.get(entry.parentHrn) ?? []), entry]);
      }
    }
  }

  byId(id: string): OrgEntry | undefined {
    return this.ids.get(id.trim().toLowerCase());
  }

  byHrn(hrn: string): OrgEntry | undefined {
    return this.hrns.get(hrn);
  }

  /** Every unit of that name (case ignored): units in different places may share one */
  byName(name: string): OrgEntry[] {
    return [...(this.names.get(name.trim().toLowerCase()) ?? [])];
  }

  /** Every unit below a unit, nearest first (a cycle in the parents is never followed twice) */
  descendantsOf(hrn: string): OrgEntry[] {
    const found: OrgEntry[] = [];
    const seen = new Set<string>([hrn]);
    const queue = [hrn];
    while (queue.length) {
      for (const child of this.children.get(queue.shift()!) ?? []) {
        if (!seen.has(child.hrn)) {
          seen.add(child.hrn);
          found.push(child);
          queue.push(child.hrn);
        }
      }
    }
    return found;
  }
}

export class RoleIndex {
  readonly etag: string;
  private readonly hrns = new Map<string, RoleEntry>();
  private readonly names = new Map<string, RoleEntry>();

  constructor(readonly entries: RoleEntry[]) {
    this.etag = etagOf(entries, entry => entry.hrn);
    for (const entry of entries) {
      this.hrns.set(entry.hrn.toLowerCase(), entry);
      this.names.set(entry.name.trim().toLowerCase(), entry);
    }
  }

  /** A role by its HRN or its name (case ignored) */
  resolve(hrnOrName: string): RoleEntry | undefined {
    const key = hrnOrName.trim().toLowerCase();
    return this.hrns.get(key) ?? this.names.get(key);
  }
}

/** Where the lists come from */
export interface ListSource {
  orgs(): Promise<OrgEntry[]>;
  roles(): Promise<RoleEntry[]>;
}

type Slot<T> = { value?: T; loadedAt?: number; loading?: Promise<T> };

export type ListsOptions = {
  /**
   * How long a loaded list serves before it is read again (default: for good). Deployed, the tables are refreshed
   * daily, so a warm Lambda reads them again after this.
   */
  maxAgeMs?: number;
  now?: () => number;
};

/**
 * Loads each list on first use and keeps its index, reading it again once older than maxAgeMs. A failed first load is
 * tried again on the next use; a failed reload keeps the list loaded before, for another maxAgeMs.
 */
export class Lists {
  private readonly orgSlot: Slot<OrgIndex> = {};
  private readonly roleSlot: Slot<RoleIndex> = {};
  private readonly maxAgeMs?: number;
  private readonly now: () => number;

  constructor(private readonly source: ListSource, options: ListsOptions = {}) {
    this.maxAgeMs = options.maxAgeMs;
    this.now = options.now ?? Date.now;
  }

  orgs(): Promise<OrgIndex> {
    return this.load(this.orgSlot, async () => new OrgIndex(await this.source.orgs()), 'unit');
  }

  roles(): Promise<RoleIndex> {
    return this.load(this.roleSlot, async () => new RoleIndex(await this.source.roles()), 'role');
  }

  private async load<T>(slot: Slot<T>, read: () => Promise<T>, what: string): Promise<T> {
    if (slot.value !== undefined && (this.maxAgeMs === undefined || this.now() - slot.loadedAt! < this.maxAgeMs)) {
      return slot.value;
    }
    slot.loading ??= read()
      .then(value => {
        slot.value = value;
        slot.loadedAt = this.now();
        return value;
      })
      .finally(() => {
        slot.loading = undefined;
      });
    try {
      return await slot.loading;
    } catch (error) {
      if (slot.value === undefined) {
        throw error;
      }
      console.warn(`Reading the ${what} list again failed (${error instanceof Error ? error.message : 'unknown error'}): ` +
        'keeping the one read before');
      slot.loadedAt = this.now();
      return slot.value;
    }
  }
}
