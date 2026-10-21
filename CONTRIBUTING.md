# Contributing

Issues and pull requests are welcome. Use English for public discussion and documentation. Keep Unicode and multilingual synthetic test cases where they verify note handling.

Before submitting a change, run `npm run verify` with the pinned project runtime. For package changes, run the release gate and test the exported archive in an isolated host configuration. Do not test against another person's account or include real notes or credentials in fixtures.

Preserve authorization, preview, stale-content, single-use-plan, operation receipt, lock and recovery checks. Avoid raw HTML write bypasses. Keep network downloads in explicit development preparation; setup, runtime and AI-provider network behavior must remain documented separately.

Include the problem, final behavior and actual test results. Clearly identify skipped tests and behaviors not checked with a real client. Never claim an isolated test proves online synchronization, MFA or cross-machine key migration.

For bug reports, provide the release version, build ID, platform, fixed failure code and the smallest synthetic reproduction. Inspect reports before sharing. Security issues follow SECURITY.md.
