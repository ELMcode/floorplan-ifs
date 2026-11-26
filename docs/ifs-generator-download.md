# Download and validate an IFS generator

1. Open **IFS engines** for the workspace you want to validate. **Workspace release** identifies the source version. **Active validation engine** identifies the exact target, build, selection mode and local installation, or explains why validation is unavailable.
2. If the recommended build is available locally, use that copy. To acquire a missing build, choose **Install and use** on its card. Floorplan downloads it from the official IFS catalogue. The progress indicator stays with that build during transfer and verification. Closing the window allows the installation to continue.
3. Check **Active validation engine** for the selected build and its location. A downloaded build is stored in **Workbench cache** after the manifest, signature and runtime target have been checked. To choose another compatible build or restore automatic selection, expand **Installed builds and manual catalogue**.
4. Close the dialog, open a supported source artifact, select **Tools**, then **Run IFS validation**. The result identifies the verified engine and build. Select a diagnostic's line number to inspect that source line.

Install Java 11 or later and the official IFS Cloud Development Kit to make its verifier and catalogue available. If the required target is missing from the saved catalogue, use the Kit's **IFS: Select Code Generator Target Version** command. IFS distributes the generator under its Development Tools License Agreement. [IFS Cloud Development Kit](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit) · [IFS Development Tools License Agreement](https://developer.ifs.com/assets/pages/development_license_agreement.pdf)

On Windows the workbench stores downloaded builds under `%LOCALAPPDATA%\floorplan-ifs\engines`. An interrupted download or failed check leaves the build unpublished. A validated build remains on disk and can be selected in a later session. The session's engine selection applies to that release.

## Live transfer check

On November 26, 2026, a headless Edge session opened a synthetic 25R2 workspace with a fresh private cache and clicked **Install and use**. IFS returned HTTP 200 for one HTTPS GET of `IFSCodeGenerator/25R2-GA/ifs-dev-buildtasks.jar`. The declared and received lengths were both 130,744,758 bytes. The manifest and selected build matched `25.2.0.0938.LSP.20260707`.

The downloaded JAR's SHA-256 was `46355ac514008f5b4e5964d25a6187763fef815eefa6504a5872643b547c2a78`. This identifies the tested download. A later build in the catalogue can have a different digest. [Official IFS download origin](https://ifsdevtools.blob.core.windows.net/ifs-dev-tools/IFSCodeGenerator/25R2-GA/ifs-dev-buildtasks.jar)

The final run took 87.8 seconds from the click through verification and selection. **Tools → Run IFS validation** then used that workbench-cache copy with the synthetic procedure and its component context. The verified engine returned one error, **Comparing with NULL is always false.**, at line 5, column 13. The generator and temporary test cache were removed after the run.
