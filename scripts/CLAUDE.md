# scripts: memory

- **`LocalLaunchOptions.ts` decides everything without side effects** and is tested: add new flags there. Its
  `ROLE_NAMES` lists the service's roles by hand, since nothing of the server may load before its environment is set.
- **`--sources live` is refused** by `LocalLaunch.ts` (`LIVE_SOURCES_AVAILABLE`) until the search core has its live
  sources; the options already parse and test it.
- **`LocalSignIn.ts` (copied)** signs every page request in as the local user with a JWT made as `shibboleth-sp`'s
  `JwtTools` makes it, answers `/logout`, and switches between the sample users (`/local/switch-user?user=`).
  A sample user signs in with their sample claims; `USER_*` settings win over them.
- **Port 3000 held after a stop:** on Windows, a stop from outside (stopping a backgrounded task) kills only the top
  of the `npm run dev` chain and leaves the server listening. Ctrl+C in a terminal and the preview pane's stop end it
  all. To clear a leftover, kill just the port-3000 listener; tsx, cmd and npm exit with it. The launch otherwise
  fails with a port-in-use message.
