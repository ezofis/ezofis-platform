# Import sources

This repository was created on 31 Oct 2026 from a clean snapshot of these commits.
History stays in the old repositories (to be archived), so no old secrets or sync-bot noise were carried over.

```
ezofis-app-v6 (app,mobile,api,agents) origin/main 68b5d39ec4b68c8300e5ed66a956277da3c4fe70
ez-ocr origin/HEAD 6991d9ad89f18a9254f2a081545fa9d56ffbbfda
ezofis-office-viewer origin/HEAD 1225416856d33c8896290569fd2a6fc2d21e74b6
```

Changes made on import: folders renamed to the layout in ADR-0001; build logs, debug output and caches removed; loose reports moved under `docs/`; the pilot-user password in `services/api/src/Api/appsettings.Production.json` replaced with a placeholder (see CUTOVER.md); CI and deploy workflows rewritten for the new paths.

The old office-viewer workflow (`azure-deploy.yml`, publish-profile deploy to App Service) was not copied. `images-services.yml` replaces it; the VM deploy is added later.
