# Contributing to Floorplan for IFS Cloud

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

[Open an issue](https://github.com/ELMcode/floorplan-ifs/issues/new/choose) with the steps, expected result and actual result. Include your OS, Node version and the IFS Cloud releases or artifact types involved.

**Please don't paste private code, secrets, or screenshots of a map of a private project.** A description of the shape of the problem is usually enough.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Suggesting a feature

Open an issue describing what you were trying to do and what got in the way. Plugin users are often not engineers, so ideas that make the map clearer for them are especially welcome.

## Pull requests

1. Read [Developing Floorplan](docs/development.md) for the layout and how to test a local copy.
2. Branch from `develop` with a name like `fix/<issue number>-short-name` or `feat/short-name`. Open the PR against `develop` and link the issue.
3. Keep changes focused, and follow the guidelines there:
   - no dependencies;
   - plain language in anything the map shows;
   - never store or print secret values;
   - keep examples generic.
4. Use a small synthetic regression fixture for parser and indexing changes. Describe any additional test runs using aggregate results.
5. If you changed behaviour people will notice, add a line to `CHANGELOG.md` under an "Unreleased" heading at the top.
6. Before opening the PR, run the test suite. For changes to the plugin manifest, also run `claude plugin validate .` when Claude Code is available.
   ```bash
   npm test
   ```

Validated changes move from `develop` to the stable `main` branch by pull request. Keep original commit authorship when merging. The original Floorplan repository remains the upstream for updates to the shared plugin and viewer.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
