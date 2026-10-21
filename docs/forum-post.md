# An experimental local MCP bridge for Notesnook — looking for Linux testers

Hi everyone,

I have been building **Notesnook Local MCP Bridge**, an unofficial open-source project with a Codex desktop plugin and a Linux x64 installation package.

It lets an AI assistant search locally authorized notes, read text and supported images, and prepare changes for review before applying them. It uses a separate encrypted profile and the pinned official Notesnook core rather than accessing the official desktop app database.

You choose the notebooks the bridge can access. Parent and child notebooks are authorized separately. Changes use previews, conflict checks, single-use plans and encrypted recovery records. Notebook management requires a separate local permission.

**Privacy:** the bridge runs locally, but note content returned by its tools is shared with the AI service you use. Authorization limits tool access, not the official core's account synchronization. Credentials are entered locally. Please read the privacy documentation before connecting anything sensitive.

This is experimental software, not an official Notesnook integration, and it has not received an independent security audit. Linux x64 and a compatible Codex desktop host are the current scope; other platforms and MCP clients have not been validated.

I would appreciate feedback on installation, permission clarity and usability. Please start with an isolated test account or non-sensitive notes.

Source code and documentation: https://github.com/shenzhui007/notesnook-local-mcp

Linux x64 downloads, checksums and matching source archives: https://github.com/shenzhui007/notesnook-local-mcp/releases/tag/v0.1.46

The source is GPL-3.0-or-later. The current build passed 331 source tests, 334 package tests, and 58 isolated installation/connection checks. Conditional skips and unverified behaviors are documented in the validation notes; these results are not a security audit.
