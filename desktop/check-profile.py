"""Does this provisioning profile allow what the entitlements file claims?"""
from datetime import datetime, timezone
import plistlib
import subprocess
import sys


def problems(profile, claimed, now):
    allowed = profile.get('Entitlements', {})
    expires = profile.get('ExpirationDate')
    if not expires or expires.replace(tzinfo=timezone.utc) <= now:
        yield 'It has expired.'
    # Apple allows Production outside the App Store only with Developer ID.
    if claimed.get('com.apple.developer.icloud-container-environment') == 'Production' and not profile.get('ProvisionsAllDevices'):
        yield 'It isn\'t a Developer ID profile, which Production needs.'
    for name, value in claimed.items():
        if name.startswith('com.apple.security.'):
            continue  # These need nobody's permission.
        granted = allowed.get(name)
        if isinstance(value, list):
            missing = [v for v in value if granted != '*' and v not in (granted or [])]
        else:
            missing = [] if value == granted or isinstance(granted, list) and value in granted else [value]
        for v in missing:
            yield f'It doesn\'t allow {v} for {name}.'


if __name__ == '__main__':
    path, entitlements = sys.argv[1:]
    read = subprocess.run(['/usr/bin/security', 'cms', '-D', '-i', path], capture_output=True)
    try:
        profile = plistlib.loads(read.stdout)
    except plistlib.InvalidFileException:
        sys.exit(f'{path} isn\'t a provisioning profile.')
    with open(entitlements, 'rb') as file:
        found = list(problems(profile, plistlib.load(file), datetime.now(timezone.utc)))
    if found:
        sys.exit('This provisioning profile can\'t be used for iCloud:\n' + '\n'.join('  ' + p for p in found))
