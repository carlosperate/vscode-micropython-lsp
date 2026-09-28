# Release Notes

## v0.4.1 - Unreleased

- Fix issue showing images in VS Code marketplace on vscode.dev
- Testing improvements

## v0.4.0 - 2026-08-27

- Automatically detect if other Python extensions are also checking the project
  for errors and offer a simple way to disable them in a per-project setting.
  To avoid false positives on MicroPython/CircuitPython code from cPython extension.
- On "auto" board detection, the extension will only show messages about other
  Python extensions interfering when the project has been automatically
  detected as MicroPython/CircuitPython.
- Updated icon with more internal padding and better pin alignment.

## v0.3.1 - 2026-08-24

- Fixed issue where engine's VFS rejected colons from Windows paths, so
  rebases path every root.

## v0.3.0 - 2026-08-23

- Added CircuitPython stubs.
- Auto detect CircuitPython board based on the boot_out.txt file.
- As there are many different CircuitPython boards, there is also a board
  picker with easy fuzzy search to select the board you are using.

## v0.2.0 - 2026-08-17

- Added MicroPython stubs.
- Added extension logo/icon.

## v0.1.0 - 2026-08-12

- Initial release.
- Only BBC micro:bit MicroPython stubs included.
