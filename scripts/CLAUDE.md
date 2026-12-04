# scripts: memory

- **`LocalLaunchOptions.ts` decides everything without side effects** and is tested: add new flags there. Its
  `ROLE_NAMES` lists the service's roles by hand, since nothing of the server may load before its environment is set.
- **`--sources live` is refused** by `LocalLaunch.ts` (`LIVE_SOURCES_AVAILABLE`) until the search core has its live
  sources; the options already parse and test it.
- **`LocalSignIn.ts` (copied)** signs every page request in as the local user with a JWT made as `shibboleth-sp`'s
  `JwtTools` makes it, answers `/logout`, and switches between the sample users (`/local/switch-user?user=`).
  A sample user signs in with their sample claims; `USER_*` settings win over them.
- **Stopping `npm run dev` never needs a manual kill**, though on Windows a stop from outside can leave the server
  running: `LauncherWatch.ts` stops it when a process above it goes, and `StaleServer.ts` has the next launch stop
  an earlier copy of this app (it answers `/local/server-info`, `src/platform/local/ServerInfo.ts`) and take the
  port. Under a backgrounded Git Bash task the stopped process has already left the server's ancestry, so only the
  next launch clears it. Killing just the server lets tsx, cmd and npm exit with it.
