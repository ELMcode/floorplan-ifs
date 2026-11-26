# Floorplan for IFS Cloud on Windows

## Install the workbench

Open the Windows x64 MSI, then choose **Floorplan for IFS Cloud** from Start. The local browser workbench opens a workspace picker. Keep the terminal window open during use, then press Ctrl+C to stop the server. The installer includes the Node.js runtime, graph assets, fonts and licenses. Installation and indexing work offline.

Windows Installer registers the application for the current user under **Installed apps**. Its files are in `%LOCALAPPDATA%\Programs\FloorplanIFS`. The shortcut uses `%LOCALAPPDATA%\FloorplanIFS\Data\cache` for the reusable index. Uninstalling removes the application and shortcut while keeping that user-owned cache. To reclaim the space, remove the cache after closing the workbench.

For managed deployment, use Windows Installer's quiet mode. Replace the example filename with the release MSI.

```powershell
msiexec /i Floorplan-IFS-1.0.0-x64.msi /qn /norestart
msiexec /fa Floorplan-IFS-1.0.0-x64.msi /qn /norestart
msiexec /x Floorplan-IFS-1.0.0-x64.msi /qn /norestart
```

## Run the standalone query CLI

Copy `floorplan-ifs-query.exe` to a folder accessible to your assistant or terminal. The executable contains its own runtime and query modules. It can index local files on its own or call an already running workbench on loopback. Successful queries return JSON on standard output. `audit --strict` returns a nonzero exit code for error findings.

```powershell
.\floorplan-ifs-query.exe --help
.\floorplan-ifs-query.exe init --core D:\IFS\Core --cust D:\IFS\Cust --cache-dir D:\Review\index
.\floorplan-ifs-query.exe find Posting --core D:\IFS\Core --cust D:\IFS\Cust --cache-dir D:\Review\index
.\floorplan-ifs-query.exe trace --source D:\IFS\Core\Posting.plsql --line 3
.\floorplan-ifs-query.exe status --port 47917
.\floorplan-ifs-query.exe --licenses
```

## Rebuild from a commit

On Windows x64, extract the official Node.js distribution and install the WiX command-line tool in a build directory. The release build was exercised with Node.js 26.13.1 and WiX 4.0.6. End users receive the compiled files. [Node.js single-executable applications](https://nodejs.org/api/single-executable-applications.html) · [WiX command line](https://docs.firegiant.com/wix/tools/wixexe/)

```powershell
dotnet tool install wix --version 4.0.6 --tool-path D:\BuildTools\wix4
.\tools\windows-distribution\build.ps1 -NodeDistribution D:\BuildTools\node-v26.13.1-win-x64 -WixExecutable D:\BuildTools\wix4\wix.exe -StageDirectory D:\Build\floorplan-1.0.0 -ProductVersion 1.0.0 -Ref HEAD
```

The script archives the selected Git commit and emits both files in the new staging directory's `artifacts` folder. Increase the MSI version for each published upgrade. A stable upgrade code identifies this product family. Both artifacts are unsigned. The CLI embeds the application and Node.js licenses, and the MSI installs these and the bundled asset notices alongside their files.

Run the package checks on a clean Windows test account. The installer check performs an actual per-user installation, repairs a missing application file, checks the standalone CLI against the installed workbench and uninstalls. An optional `-PreviousMsi` exercises a major upgrade and blocked downgrade. The standalone check creates 8,192 synthetic source files in the specified new test directory and checks indexing, persisted queries, traces, licenses and strict audit behavior with an empty executable search path.

```powershell
$artifacts = 'D:\Build\floorplan-1.0.0\artifacts'
.\tools\windows-distribution\verify-install.ps1 -Msi "$artifacts\Floorplan-IFS-1.0.0-x64.msi" -QueryExecutable "$artifacts\floorplan-ifs-query.exe" -TestDirectory D:\Build\install-check
node .\tools\windows-distribution\verify-query.mjs "$artifacts\floorplan-ifs-query.exe" D:\Build\cli-check
.\tools\windows-distribution\verify-privacy.ps1 -StageDirectory D:\Build\floorplan-1.0.0 -NodeDistribution D:\BuildTools\node-v26.13.1-win-x64
```

The privacy check compares the actual MSI image and embedded CLI modules and licenses with the archived inputs. It inspects MSI tables and scans both binaries for local path markers. Supply `-MarkerFile` with one additional private path or identifier per line to check release-specific exclusions.
