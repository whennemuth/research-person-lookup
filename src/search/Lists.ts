/**
 * Huron's units and roles, as the search uses them: to turn orgId, orgName and role names into HRNs, to find a unit's
 * sub-units, and to name units in responses. Both lists are small (3,567 units and 39 roles in preview), so each is
 * loaded once and indexed in memory. Where they come from (the sample lists, Huron itself, or from Phase 3 the org
 * and role tables) is a ListSource's business.
 */

export type OrgEntry = {
  /** The unit's BU code: its Huron sourceIdentifier (what CDM records and DataMapper's org lookups use) */
  id: string;
  hrn: string;
  name: string;
  parentHrn?: string;
  active?: boolean;
};

export type RoleEntry = { hrn: string; name: string; description?: string };

export class OrgIndex {
  private readonly ids = new Map<string, OrgEntry>();
  private readonly hrns = new Map<string, OrgEntry>();
  private readonly names = new Map<string, OrgEntry[]>();
  private readonly children = new Map<string, OrgEntry[]>();

  constructor(readonly entries: OrgEntry[]) {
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
  private readonly hrns = new Map<string, RoleEntry>();
  private readonly names = new Map<string, RoleEntry>();

  constructor(readonly entries: RoleEntry[]) {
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

/** Loads each list once, on first use, and keeps its index. A failed load is tried again on the next use. */
export class Lists {
  private orgIndex?: Promise<OrgIndex>;
  private roleIndex?: Promise<RoleIndex>;

  constructor(private readonly source: ListSource) {}

  orgs(): Promise<OrgIndex> {
    return this.orgIndex ??= this.source.orgs().then(entries => new OrgIndex(entries)).catch(error => {
      this.orgIndex = undefined;
      throw error;
    });
  }

  roles(): Promise<RoleIndex> {
    return this.roleIndex ??= this.source.roles().then(entries => new RoleIndex(entries)).catch(error => {
      this.roleIndex = undefined;
      throw error;
    });
  }
}
