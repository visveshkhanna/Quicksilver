
## Installing

Quicksilver is free and open source, and its builds are not signed with an
Apple or Microsoft certificate, so the first launch needs one extra step:

- **macOS** (`.dmg`, Apple silicon and Intel): drag Quicksilver to
  Applications, then right-click it and choose **Open**, and **Open** again.
  Or run `xattr -dr com.apple.quarantine /Applications/Quicksilver.app` once.
- **Windows** (`.msi` or `-setup.exe`): if SmartScreen says it protected your
  PC, choose **More info**, then **Run anyway**.
- **Linux**: `.deb`, `.rpm` or the AppImage (`chmod +x` it first).

After that, Quicksilver updates itself: it checks for a new version when it
starts and asks before installing. Every file here has a build provenance
attestation (`gh attestation verify <file> --repo visveshkhanna/Quicksilver`).
