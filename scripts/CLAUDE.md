# scripts: memory

- **`LocalLaunchOptions.ts` decides everything without side effects** and is tested: add new flags there. Its
  `ROLE_NAMES` lists the service's roles by hand, since nothing of the server may load before its environment is set.
- **`--sources live` is refused** by `LocalLaunch.ts` (`LIVE_SOURCES_AVAILABLE`) until the search core has its live
  sources; the options already parse and test it.
- **`LocalSignIn.ts` (copied)** signs every page request in as the local user with a JWT made as `shibboleth-sp`'s
  `JwtTools` makes it, answers `/logout`, and switches between the sample users (`/local/switch-user?user=`).
  A sample user signs in with their sample claims; `USER_*` settings win over them.
- **Port 3000 held after a stop:** on Windows, stopping `npm run dev` can leave `node` listening. Stop every `node.exe`
  whose command line contains `LocalLaunch.ts`, then confirm the port is free.
