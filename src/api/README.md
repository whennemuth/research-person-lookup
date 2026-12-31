# The API and its versions

How the API is versioned, and where a change to it goes. What the API does is in its specification
([v1/OpenApi.ts](v1/OpenApi.ts), shown on the page's API tab) and in [docs/API.md](../../docs/API.md).

## What a version is

The API's version has three parts, `major.minor.patch`, and is stated in its specification (`DOCUMENT_VERSION`). Only
the major version is in the path: `/api/v1`.

| Bump | When | Example |
|---|---|---|
| Patch | A fix, or better wording | A search that missed people now finds them |
| Minor | An addition that existing clients can ignore | A new optional parameter, answer field or route |
| Major | Anything that can break an existing client | A field removed or renamed, a parameter made required, a limit lowered, different people found by default |

Every v1 client gets the latest 1.x. Only major versions are served side by side, all by the same deployment.

The app's own version, in `package.json`, is separate. It is raised once per release, and most changes to the app don't
change the API at all.

## How the code is divided

```
request -> ApiHandler -> v1: parse the request -+                    +-> v1: map the result -> answer
           (tokens,                             +-> src/search/ core +
            limits,   -> v2: parse the request -+                    +-> v2: map the result -> answer
            audit)
```

- **A version's folder** (`v1/`) holds its whole contract: routes, parameters and their limits, answers, errors and
  specification.
- **The core** (`src/search/`) decides which system to ask and how, and knows nothing of versions. It takes
  `SearchCriteria` and options, and gives a result or a `SearchProblem`, which each version words as its own error.
- **This folder** holds what every version shares: API tokens, the exchange, JWTs and the rate limit.
  `ApiVersion.ts` says what a version provides, and `Versions.ts` lists the versions served.

Three rules, checked by `test/api/Boundaries.test.ts`:

1. Versions never import from each other.
2. What the versions share (the core, the audit, the unit and role lists, the roles) never imports from a version.
3. Only `Versions.ts`, through which the API's handler serves them all, and the page's handler
   (`src/handlers/UiHandler.ts`) import from a version.

## The pattern: adapters, not decorators or inheritance

Each major version is an **adapter**: it translates its own requests into the core's terms, and the core's results into
its own answers.

```ts
responseOf(await service.search(parsePeopleSearchRequest(body), options))   // v1/PeopleSearch.ts
```

The alternatives, and why they were not chosen:

- **Decorators** add behavior behind the *same* interface. A major version usually exists because the interface changed.
- **Inheritance** (`class V2 extends V1`) ties v2 to v1. A fix to v1 can change v2 without anyone meaning it to, and v1
  can't be deleted while v2 is built on it.
- **A chain of transformations** (v3 to v2 to v1) suits an API with many versions in use. It is too much for two.

Some code is repeated between versions as a result. That is deliberate: the copy is what lets one version change, or be
deleted, without touching the other.

## Same shape, different results

A version can also change **what is found** while its requests and answers look exactly the same: who is included, in
what order, how many, or which system is asked. The schemas are identical, but a client still gets different people for
the same request.

### Does it need a new major version?

| What happened | Version |
|---|---|
| The results were wrong, and are now what the documentation says | Patch, for every version |
| The data in CDM or Huron changed | None: the API promises how it searches, not who is there |
| A client can ask for the new behavior with a new optional parameter, and nothing changes without it | Minor |
| The same request now gives different results by design | **Major**, even though no field changed |

### How to build it

**Add a named option to the core. Don't subclass `SearchService`, and don't tell the core which version is asking.**

```ts
export type SearchOptions = {
  fullRecords: boolean;        // the caller may see whole records
  ceiling: number;             // the most people a search serves
  matchPartialNames: boolean;  // the new behavior (an example, not a real option)
};

// v1's adapter                              // v2's adapter
{ ..., matchPartialNames: false }            { ..., matchPartialNames: true }
```

- **Name the behavior, not the version**: `matchPartialNames`, never `v2` or `if (version === 2)`. The option can then
  be tested alone, offered in v1 as an optional parameter, or used by v3.
- **Give it no default.** Every option is required, so adding one doesn't compile until each version states its choice.
  v1 can't change by omission.
- **If it doesn't change the Huron queries, add it to the cursor's fingerprint** (`src/search/Cursor.ts`). Otherwise a
  cursor from one behavior could be continued under the other.
- **Give v2 its own request and answer files anyway**, even if they start as copies of v1's. Sharing them would put a
  later addition to v1 into v2 as well.
- **Test who is found.** Schema checks can't see this kind of change. Each version's contract tests compare whole
  answers on the sample data.
- **When a version is retired**, remove any option that now has only one value in use.

### When an option is not enough

An option suits a difference in one or two places. If it would need `if`s throughout the core, or v2 finds people in an
entirely different way, write the new method as its own class or function in `src/search/`, built from the same parts
(`Sources.ts`, `HuronQuery.ts`, `Records.ts`), and have the adapter choose it.

The two may share an interface, such as "criteria and options in, result out". An interface is only an agreement on
shape and is fine. What to avoid is **inheriting the implementation**: a `SearchServiceV2 extends SearchService` that
overrides some methods brings back every problem of inheritance above.

## Changing the API

**To add a route**, add it to the version's routes (`v1/V1.ts`), with the action a caller needs, and to the `paths` of
its specification. A test fails if only one has it.

**Within v1** (patch or minor): change `v1/`, and the core if needed. Raise `DOCUMENT_VERSION`, and add to the contract
tests. A saved answer that has to change is a sign the change may be major: a new field or better wording is not, but
anything removed, renamed or found differently is.

`test/api/v1/Released.test.ts` fails if the specification differs from the last release (`ReleasedOpenApi.json`) and
`DOCUMENT_VERSION` wasn't raised. It can't tell which part to raise: the table above does. Several changes may share one
bump. Replace the copy only when a version is released.

**Starting v2**, only when a change can't be made without breaking v1's clients:

1. Copy `v1/` to `v2/` and change the copy. Start its `DOCUMENT_VERSION` at `2.0.0`.
2. Add it to `Versions.ts`. The token exchange then answers under `/api/v2` too, and the next deploy has CloudFront send
   `/api/v2/*` to the API (`lib/ApiBehaviors.ts`).
3. Leave v1's contract tests alone: that they still pass shows that v1 hasn't changed.
4. Record the version with each audited search, so it is known who still uses v1.
5. Choose which version the page uses (the imports of `src/handlers/UiHandler.ts`), and offer both specifications on
   the API tab.
6. Mark v1 deprecated in its specification and in `docs/API.md`, and tell its clients when it ends.

**Retiring v1**: once the audit shows no one uses it, delete `v1/`, its tests and its line in `Versions.ts`.

What the versions share is part of each one's contract: the exchange, the JWTs, the rate limit, and the
`{ error, message }` form of a refusal. Changing any of these for everyone is a breaking change to v1.
