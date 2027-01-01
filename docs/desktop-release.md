# Desktop releases

SUBGRID builds on the target operating system. Use Node.js 24, the committed lockfile, and a clean checkout of the public build commit. Keep the version in `package.json` and `package-lock.json` in sync. Build and test commands do not publish anything.

## 1. Build and exercise the packages

1. Run `npm ci`, `npm test`, `npm run typecheck` and `node scripts/third-party-notices.mjs --check`.
2. On Windows x64 install the C++ and Python prerequisites in the [README](../README.md). Run `npm run dist`, `npm run test-audio` and `npm run smoke -- --desktop --update=install --exe "release\win-unpacked\SUBGRID.exe"`. Keep the setup executable, its block map, the portable executable and `latest.yml` together.
3. Push the public build commit to `build/desktop` or run **Desktop packages** manually for that commit. The [workflow](../.github/workflows/desktop.yml) builds the two Mac architectures and both Linux formats on each architecture. Check the logs for the exact commit, processor, test counts and package hashes.
4. Inspect the evidence for each job. The app opens two generated WAVs, detects the beat grid and drops, checks the renderer sandbox and update mode, measures both decks and compares operator and output screenshots. The DJ check requires ten advancing audio readings, a nonzero output and less than 5 ms of phase error. Each pair must arrive within three seconds and both positions must follow the worklet clock within 20 ms. Every packaged desktop check must also match all 27 enabled scene IDs in their original order. The development build retains all 100 slots for the separate full visual walkthrough.

The hosted runners use software WebGL with local synthetic audio. The isolated test driver's switches belong only in the test launcher. Release builds choose WebGPU or WebGL 2 at runtime. On SwiftShader, llvmpipe and softpipe, SUBGRID limits pending 3D frames to one, skips multisample antialiasing and defers speculative shader compilation to keep the CPU available for playback. On the virtual Mac the launcher first checks eight known pixels in an independent sandboxed WebGL window. Only the same Chromium readback warning seen in the control can match that baseline, up to four occurrences per window. The raw console messages remain in each evidence artifact. Other warnings and all errors fail the run. Test hardware acceleration, audio devices, display scaling, file dialogs and a physical second display on real systems before declaring hardware coverage.

### Native checks

- **macOS**. Install the Xcode command line tools and CMake. The packaging hook verifies pinned Khronos source archives, builds the Vulkan loader for the target CPU and adds it alongside Electron's SwiftShader driver before signing. Its source references and licenses ship in Resources. The DMG test verifies the image, copies the signed app out, checks the code signature, CPU architecture and document types, and launches it directly and through LaunchServices. These builds are ad hoc signed. Developer ID signing and notarization require Apple credentials. Keep the manual update path until a signed update flow has been tested.
- **Debian**. Run `npm run dist -- --linux deb` and install the package on a disposable Ubuntu desktop before `node scripts/check-package.mjs deb`. The runner verifies the installed files, desktop entry and package type. A directory extracted from a Debian archive skips post-install setup.
- **AppImage**. Run `npm run dist -- --linux AppImage` and `node scripts/check-package.mjs appimage` on a Linux host with working user namespaces and Xvfb. The check exercises the real launcher in extract-and-run mode. Check normal FUSE mounting on a desktop as well. Never switch off the Chromium sandbox.

## 2. Assemble the release

Download the six verified package artifacts for the same public commit. Keep the default artifact subdirectories. Substitute the run ID and full commit SHA below. Choose a fresh output directory.

```sh
gh run download RUN_ID --pattern "subgrid-*" --dir native
node scripts/collect-release.mjs release native publish FULL_BUILD_SHA
```

The collector checks the version, platform, architecture, commit and hashes. It keeps the Windows feed intact, combines both DMGs in `latest-mac.yml`, and writes `latest-linux.yml` for x64 and `latest-linux-arm64.yml` for ARM64. Each Linux feed contains the matching AppImage with its embedded block map and the corresponding Debian file. Mac and Debian updates open GitHub Releases. An AppImage can replace itself only when running from its own app directory.

## 3. Verify delivery

Create a draft for the exact tested commit, tagged `v<version>`. Attach only the eight downloads, Windows setup block map, four feeds and `SHA256SUMS.txt`. Mark beta releases as prereleases. Compare the draft asset sizes and SHA-256 digests with local files before publishing. After publishing, verify the public tag and feeds from an unauthenticated session. Check an older installed build in an isolated profile with automatic installation disabled. Confirm its download matches the published installer.
