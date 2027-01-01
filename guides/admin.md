# Your role: Admin

Everything an ApiUser can do, and you run the service: you decide who holds which role, see and revoke anyone's API
tokens, and read the audit trail. Your other guides cover searching and tokens.

## Giving someone roles

```mermaid
flowchart TD
  pick["On the Administration tab,<br/>enter their buPrincipal<br/>and check their roles"] --> save["Save"]
  save --> q{"Would it leave the service<br/>without an Admin?"}
  q -->|"No"| done(["Their roles are replaced"])
  q -->|"Yes"| refused(["Refused: give someone<br/>else Admin first"])
  classDef you fill:#dbe8f6,stroke:#2c5a8c,stroke-width:2px,color:#1f2328
  classDef good fill:#e3f4e6,stroke:#1a7f37,color:#1f2328
  classDef stop fill:#fbe4e3,stroke:#c4302b,stroke-dasharray:5 3,color:#1f2328
  class pick,save you
  class done good
  class refused stop
```

- **Name the person by their buPrincipal**, or by `<buPrincipal>@bu.edu`.
- **Saving replaces the person's roles**; saving none removes them. **Who holds which roles** lists everyone with a
  role, with **Edit** and **Remove** for each.
- **A person needs only their highest role**: each includes the ones below it, so checking one checks and locks those
  below.
- Every change is recorded in the audit trail, with who made it.

## Everyone's tokens

The **API tokens** tab shows you every token, with its owner, and lets you revoke any of them. Revoking stops new
exchanges at once; JWTs already given out work until they expire, an hour at most.

## The audit trail

```mermaid
flowchart LR
  req["A search,<br/>a token exchange,<br/>a token issued<br/>or revoked,<br/>a role change"] --> mask["BUIDs, emails and<br/>names masked"]
  mask --> kept[("The audit trail,<br/>kept 90 days")]
  kept --> read["You read it on the<br/>Administration tab,<br/>by person or event"]
  classDef other fill:#f1f2f4,stroke:#8c959f,color:#1f2328
  classDef you fill:#dbe8f6,stroke:#2c5a8c,stroke-width:2px,color:#1f2328
  class req,mask,kept other
  class read you
```

A masked value is a keyed hash: the same value masks the same, so repeated searches for one person show, but no one
can read the value back. Searches from the page and from programs are both recorded, refused ones too.

## What you can't do, and who can

| You can't | Because | Who can |
|---|---|---|
| Leave the service without an Admin | Someone must be able to give roles | No one: give someone else Admin first |
| Read a masked value back | The mask is one-way | No one, though those who run the service can find the search in its logs, for three months |
| Change a person's record | The service only reads CDM and Huron | Those systems' own administrators |
| See a token's secret | Only its hash is kept | No one, not even its owner after it's issued |
