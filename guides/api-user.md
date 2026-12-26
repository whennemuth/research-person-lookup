# Your role: ApiUser

Everything a Searcher can do, and two things more: you see a person's **whole record** (the **Show full record**
button under their details on the Search tab), and you issue **API tokens** for your programs on the **API tokens**
tab.

## From a token to a search

```mermaid
sequenceDiagram
  box rgb(219,232,246) You
    actor you as You
  end
  participant page as API tokens tab
  participant app as Your program
  participant api as API
  you->>page: Issue a token, with a label (and an expiry date, if you like)
  page-->>you: The token, shown once
  you->>app: Put the token in its secrets
  app->>api: Exchange the token: GET /api/v1/token/{your buPrincipal}
  api-->>app: A JWT, good for an hour at most
  app->>api: Searches and picklists, with the JWT
  api-->>app: Results
```

The tab shows the API's URL, and an example of the exchange. The **API** tab lists every request your program can make,
with its parameters, answers and errors, and has a file to download for Postman or a client generator. A program that
already uses integration-huron-person can make the exchange with its `AuthToken`.

## A token's life

```mermaid
stateDiagram-v2
  [*] --> Active: Issued
  Active --> Expired: Its expiry date ends
  Active --> Revoked: You, or an Admin, revoke it
  Expired --> [*]
  Revoked --> [*]
  classDef good fill:#e3f4e6,stroke:#1a7f37,color:#1f2328
  classDef stop fill:#fbe4e3,stroke:#c4302b,stroke-dasharray:5 3,color:#1f2328
  class Active good
  class Expired stop
  class Revoked stop
```

- **Copy the token when it's issued.** The service keeps only a hash of it, so it can't show it again. If you lose
  it, revoke it and issue another.
- **You may hold 10 active tokens.** To rotate one, issue a new one, switch your program to it, then revoke the old.
- **A revoked token's JWTs work until they expire**, an hour at most: the API checks a JWT without looking up its
  token. Revoking stops new exchanges at once.
- **Your program's searches are recorded** in the audit trail under your name and the token's.
- **If you lose the role,** your tokens' exchanges are refused.

## What you can do

| You can | Where |
|---|---|
| Everything a Searcher can | Search |
| See a person's whole record | Search: Show full record |
| Issue, list and revoke your own tokens | API tokens |
| Search from a program | The API, with a JWT |

## What you can't do, and who can

| You can't | Because | Who can |
|---|---|---|
| See or revoke anyone else's tokens | They're theirs | An **Admin** |
| Give anyone a role | Roles are the service's administration | An **Admin** |
| Read the audit trail | It records everyone's searches | An **Admin** |
