# guides: memory

The page's **Your role** tab: `overview.md` for everyone and one guide per role (`ROLE_GUIDES` in
`src/templates/Guides.ts`). Conventions and the diagram colors are in the README ("Role guides").

- **Every `.md` file here becomes a guide** except those in `NOT_GUIDES` (`src/templates/Markdown.ts`): this file, a
  README.
- **A role guide's title is `# Your role: <Role>`;** the tab label drops "Your role: ".
- **A person sees the guide of every role their roles cover** (an Admin also sees ApiUser's and Searcher's), so a
  guide covers only what its role adds.
- **Update a role's guide in the same change as its work.** The guides name the page's tabs (Search, API,
  API tokens, Administration) and buttons: rename them together.
- **Check every diagram** by drawing it on the local server, as the sample users (bugs sees every guide), with
  Mermaid 11.4.1 (the version `templates/page.js` loads): a failed one shows its source with a red note. Run
  `npm run build` afterwards, or the constants test fails.
- **Keep email addresses out of diagram labels** (Mermaid shows "Unsupported markdown: link") and label lines to
  about 22 characters.
