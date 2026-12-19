# Marketplace publisher profiles

The canonical VS Code Marketplace identity is `chistiq.workspai-vscode`,
published as **Workspai – AI Coding Agent & Workspace Intelligence**. The
secondary identity is `rapidkit.rapidkit-vscode`, published as
**Workspai – AI Coding Assistant**. Both listings are built from this source
tree and keep separate Marketplace installation and update identities.

Build both release VSIX files with one command:

```bash
corepack npm run package
```

This creates and validates:

- `workspai-vscode-<version>.vsix` for Chistiq;
- `rapidkit-vscode-<version>.vsix` for RapidKit.

To build only the secondary RapidKit package, run
`corepack npm run package:rapidkit`. The ordinary release and publish commands
continue to target the canonical Chistiq identity. Packaging the secondary
VSIX does not publish it. The packager applies each profile temporarily to the
manifest and rewrites the packaged README links to that profile, then restores
the canonical files byte-for-byte, including when packaging fails.

Profile metadata is maintained in [`publisher-profiles.v1.json`](publisher-profiles.v1.json).
