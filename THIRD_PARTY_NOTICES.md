# Third-party notices and corresponding source

The bridge is licensed under GPL-3.0-or-later. Upstream copyright notices and third-party licenses remain in their respective files; this project does not claim ownership of Notesnook or its name.

- Notesnook, Streetwriters (Private) Limited: official core and related packages, pinned to commit `623ceb4b23e23db44bd1e8ab16fbe4a46f1ccfa7` (core 8.1.3). Upstream: https://github.com/streetwriters/notesnook . The original GPL license is in LICENSE. The sodium CommonJS interoperability change is in `patches/notesnook-sodium-cjs-interop.patch`.
- Node.js 22.20.0 and its bundled components retain the notices in the Node distribution. Source: https://nodejs.org/dist/v22.20.0/ .
- npm dependencies are fixed by the application and upstream lockfiles. Generated binary deliveries preserve package metadata and license files. `THIRD_PARTY_COMPONENTS.json` in a binary package lists the versions and declared licenses actually included; it is an inventory, not a legal conclusion or a vulnerability scan.

Binary publication must be accompanied by matching bridge source, the pinned upstream source and changes, and available corresponding source for bundled copyleft components. The source archives and Node distribution reference should be provided beside the binary download. Do not substitute a link to a moving default branch for the matching source revision.

The public snapshot is a new source history prepared for disclosure. Existing third-party notices are preserved; the initial public commit does not imply all code was written at that time.

## Supplemental notices

Some published npm packages omit standalone license text. Additional upstream notices are in `third-party/licenses/`; exact origins and source archive hashes are in `third-party/SOURCES.json`. Node notices are also copied to `NODE-LICENSE` in the binary plugin directory.

`sqlite-regex-linux-x64` has no license field in its npm manifest. Its upstream version tag and wrapper declare MIT OR Apache-2.0; both original texts are supplied, without rewriting the platform package declaration. `boolbase` 1.0.0 has no npm gitHead, so its supplementary license comes from a separately identified upstream revision rather than an asserted matching source revision. `tr46` 0.0.3 declares MIT but omits standalone license text; the same author's license text is retained from the successor upstream project with an immutable blob reference.

These provenance records describe what was inspected. They are not an independent legal or security audit.
