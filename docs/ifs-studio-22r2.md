# Review a 22R2 file in IFS Developer Studio

In the workbench, open **Explore**, select the Core or Cust file, and open **Tools**. On an isolated desktop, select **Studio is isolated from the network. Open the project and file directly.** Then choose **Open review project in offline Studio**. A workspace configured with `studio.offlineDesktop` already shows that button. With the checkbox cleared, **Prepare copy and open Studio** opens a guide and shows the local review folder.

Floorplan stages the selected artifact, its indexed companions, and Studio project metadata outside the source folders. It opens the staged project and selected file together using a fresh Studio profile. A startup tip may appear on first launch. Close the tip to access the editor.

1. In Studio, **File → Project Properties → General** shows the release, update level, and project type. For 22R2 GA the fields read **22R2**, **GA**, and **22R2 General Availability**. For a Cust project, **Core Files** points to the staged Core copy when a Core counterpart was available. Rules that require additional components may need a complete, separate local Core copy.
2. In the source editor, right-click and choose **Static Code Analysis…**. Select the priorities and validations, then click **OK**. Studio writes its diagnostics to **Output → Static Code Analysis (File)**.
3. To view a diagnostic in Floorplan, right-click the Studio output and choose **Save As**. In the artifact's **Tools** tab, use **Import Studio output** and select the saved text.

## Native verification

Two browser-driven launches on Windows used the installed IFS Developer Studio 18 build `25.2.0830` dated 2025-09-04. The synthetic Core supplied `22.2.0` in `fndbas/source/version.txt`. Both files contained an intentional `IF result_ = NULL THEN` at line 5. Each staged entry matched the input bytes. The Studio connection selector was empty and both analyses ran without a database.

| Selected file | Staged source files | Project type shown in Studio | File diagnostic shown in Studio |
| --- | ---: | --- | --- |
| `SyntheticAudit.plsql` | 3 | IFS R&D Core Project | 1 error, 0 warnings, 0 info. Priority 2 `CompareWithNull`, line 5 |
| `SyntheticAudit-Cust.plsql` | 6 | IFS Customization Project | 1 error, 0 warnings, 0 info. Priority 2 `CompareWithNull`, line 5 |

Both project properties dialogs showed **22R2 General Availability**. Each output named the selected implementation and its same-layer entity. The diagnostic message was “Comparing with NULL is always false.”

During an earlier Core launch the JVM exited after displaying the selected file. Its error log recorded an access violation in `jvm.dll`. A fresh launch from the same workbench action completed the Core verification. The workbench launch message confirms that the Studio process started. The native Output tab records the result of running analysis.
