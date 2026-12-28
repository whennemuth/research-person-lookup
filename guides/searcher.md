# Your role: Searcher

You search for BU people on the **Search** tab. The tab is also a showcase of the API: beneath your search, it shows
the request a program would send for the same search.

## Searching

```mermaid
flowchart TD
  fill["Fill in what you know"] --> go["Search"]
  go --> q{"What came back?"}
  q -->|"One person"| one(["Their details: names,<br/>email, title, person<br/>type, units"])
  q -->|"Several people"| list["A list of them, up to 2,000"]
  list --> narrow["Narrow the list: type<br/>part of a name, email,<br/>BUID, title or unit"]
  narrow --> look["Look up one of them"]
  look --> one
  q -->|"No one"| change["Change the search"]
  change --> fill
  classDef you fill:#dbe8f6,stroke:#2c5a8c,stroke-width:2px,color:#1f2328
  classDef good fill:#e3f4e6,stroke:#1a7f37,color:#1f2328
  class fill,go,narrow,look,change you
  class one good
```

- **Give a BUID when you have one.** Only a BUID search reaches the BU source; every other search asks Huron, so it
  finds only people who are in Huron. Anything else you fill in is used only if the BUID isn't found, and a notice
  above the results says so.
- **Names and emails must be whole** (case doesn't matter): Huron has no "starts with" or "contains".
- **What can't be combined is grayed out.** Give a unit by its code or its name, not both; "Also units below the unit"
  needs a unit. Clear a field to get the other back.
- **A list shows 10 people at a time.** "Look up" shows one of them above the list, and "Back to the list" returns to
  their row. A lookup can take a few seconds; Cancel stops waiting for it.
- **Narrowing the list only filters what came back.** It can't find anyone the search didn't. Past 2,000 people,
  narrow the search itself.
- **A person type alone, or nothing at all, is refused:** it would match most of BU. "Employee" misses the few people
  Huron holds no title for.

## The same search, from a program

Under **The same search, from a program**, the tab shows the `curl` request for the search you just made. A program
sends it to the API with a JWT, which it gets by exchanging an API token. Issuing tokens takes the ApiUser role.

The **API** tab is the API's specification: everything a program can ask, and what comes back.

## What you can do

| You can | Where |
|---|---|
| Search by BUID, email, name, unit, person type or Huron role | Search |
| See one person's details, or a list of several | Search |
| See the API request for a search | Search |
| Read or download the API's specification | API |

## What you can't do, and who can

| You can't | Because | Who can |
|---|---|---|
| See a person's whole record | It holds more than a search needs to show | An **ApiUser** or **Admin** |
| Issue API tokens | A token lets a program search as you | An **ApiUser** or **Admin** |
| Give anyone a role | Roles are the service's administration | An **Admin** |
