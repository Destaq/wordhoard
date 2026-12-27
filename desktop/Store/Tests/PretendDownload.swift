import AppKit

// Stands in for the downloaded app in tests/sandbox_trial.py. It only runs.
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.run()
