from pathlib import Path
import re, xml.etree.ElementTree as ET
root = Path(__file__).resolve().parents[1]
required = ['README.md','AGENTS.md','BRAND.md','LICENSE','TRADEMARK.md','SECURITY.md','CONTRIBUTING.md','THIRD_PARTY_NOTICES.md','assets/brand/logo.svg','docs/09-ux-ui-guidelines.md','PRIVACY.md','CODE_OF_CONDUCT.md','docs/10-telemetry-diagnostics.md','docs/11-project-lifecycle.md','docs/12-release-maintenance.md','.github/ISSUE_TEMPLATE/bug_report.yml','.github/ISSUE_TEMPLATE/feature_request.yml']
for rel in required:
    assert (root / rel).is_file(), rel
numbers = sorted(int(p.name[:2]) for p in (root / 'docs').glob('[0-9][0-9]-*.md'))
assert numbers == list(range(1, 13)), numbers
IGNORED_DIRS = {'node_modules', '.git', 'dist', 'build', 'coverage', 'target'}
for p in root.rglob('*.md'):
    if any(part in IGNORED_DIRS or part.startswith('.vite') for part in p.parts):
        continue
    s = p.read_text(encoding='utf-8')
    assert not re.search(r'Frame Studio|frame-studio|frame-core|frame-server|Example\.frame/', s), p
    for target in re.findall(r'\]\(([^)]+)\)', s):
        target = target.split('#')[0]
        if target and not re.match(r'^[a-z]+:|^/', target):
            assert (p.parent / target).exists(), (p, target)
for p in (root / 'assets/brand').glob('*.svg'):
    ET.parse(p)
icons = root / 'assets/brand/icons'
# Raster binaries are a separate publication step; validate the complete set if present.
if icons.exists():
    for n in (16,24,32,48,64,128,256,512,1024):
        assert (icons / f'icon-{n}.png').is_file()
    assert (icons / 'kator.ico').is_file()
else:
    print('Raster icon publication pending; SVG masters are included.')
print('Documentation and vector brand baseline checks passed')
