# How the Research admin API works

The Research admin API answers lookups for research administration, for other applications and for the people who build
them. Today it finds BU people; other lookups may join that one. It keeps no copy of anyone's record: each search asks
BU's systems of record, the BU source (CDM) and Huron, at the moment it's made.

## Finding people: one search, several steps

```mermaid
flowchart TD
  req(["A search: BUID, email,<br/>name, unit, person<br/>type or Huron role"]) --> buid{"Is a BUID given?"}
  buid -->|"Yes"| cdm["Ask the BU source (CDM)"]
  cdm --> f1{"Found?"}
  f1 -->|"Yes"| one(["That person"])
  f1 -->|"No"| hb["Ask Huron by BUID"]
  hb --> f2{"Found?"}
  f2 -->|"Yes"| one
  f2 -->|"No, but other<br/>parameters were given"| hs
  f2 -->|"No, and nothing else"| none(["No one"])
  buid -->|"No"| hs["Ask Huron, with every<br/>parameter joined"]
  hs --> many(["The people who match,<br/>a page at a time"])
  classDef other fill:#f1f2f4,stroke:#8c959f,color:#1f2328
  classDef good fill:#e3f4e6,stroke:#1a7f37,color:#1f2328
  classDef stop fill:#fbe4e3,stroke:#c4302b,stroke-dasharray:5 3,color:#1f2328
  class cdm,hb,hs other
  class one,many good
  class none stop
```

Along the way the service writes Huron's query language for you, splits a search too long for one request over
several, and answers in the same shape whichever system found the person.

## Roles

```mermaid
flowchart LR
  s["<b>Searcher</b><br/>searches on this page"] --> a["<b>ApiUser</b><br/>+ whole records<br/>+ API tokens"]
  a --> ad["<b>Admin</b><br/>+ everyone's tokens<br/>+ who holds which role<br/>+ the audit trail"]
  classDef other fill:#f1f2f4,stroke:#8c959f,color:#1f2328
  class s,a,ad other
```

Each role includes everything the one before it can do. An Admin gives people their roles. Your other tabs here are
the guides to the roles you hold.

## What's kept, and what isn't

No one's record is kept. Searches, token use and role changes are recorded in an audit trail for 90 days, with any value
that identifies a person masked so that it can't be read back. For troubleshooting, the service's own logs keep the BUID,
name or email searched for, for three months; only the people who run the service can read those.
