# Encrypted profile backup and restore

Close every bridge connection or setup session using the profile before backup. Keep the original profile, keyring and recovery history. The program archive contains no account data and is not an account backup.

In an installed plugin directory run `sh profile-maintenance.sh --help`. In a development checkout use `sh profile-maintenance.sh --help`. Use explicit absolute paths:

```sh
sh profile-maintenance.sh backup --profile /absolute/profile --to /new/backup
sh profile-maintenance.sh verify --backup /backup
sh profile-maintenance.sh restore --backup /backup --to /new/restore
```

The backup does not export the system keyring key. Byte verification is not an unlock test. Restore only creates a new directory and never switches the active profile or synchronizes automatically. You still need the same original keyring key or local passphrase; the Notesnook account password is not a substitute. Cross-machine key migration is unverified.

After interruption or write failure preserve the partial copy and incomplete marker. Retry into another new destination; do not remove markers to force a partial restore open. Inspect failure codes without sharing profile files or raw logs.
