# reference/

Read-only evidence, not part of the package. These are verbatim copies of the server's original archery files, kept so the old behaviour (ring table, wind formula, power checks, AFK timers, event names) can be compared with the new package.

- Original path: `src/lib/games/archery/` in the beta-gamer API repo (bhetagamer-api-main).
- Not edited. `ArcheryEngine.ts` imports from the server tree, so it does not run on its own; the new shot model is deliberately different, so there is no differential test against it.

sha256 of each original file:

```
347b3066f8a3397b095f75eb556223a43d8f065adfd5c5a71384b42632392c5a  ArcheryControllerContext.ts
903a2e102d52a49dd838d67ca5378caccca7c4ea335c9ab51cab8c5f5c1e6cc2  ArcheryEngine.ts
ff84a359b8e65ef36f1ac5f36694b5aabd8f6135d21178933e1ddb75dea75cf0  ArcheryEventBus.ts
17545a34381a66520cddd55e07013ebd0287e93be6d37627b7244c05eac98fdf  rules.ts
443a8c139713d190504b1f128cfe4b7616daeeb248aa491aedae04436ecc6985  socket-handlers.ts
```

This folder is excluded from the build, the typecheck and the published files.
