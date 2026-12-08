from pathlib import Path
import re, xml.etree.ElementTree as ET
root = Path(__file__).resolve().parents[1]
required = ['README.md','AGENTS.md','BRAND.md','LICENSE','TRADEMARK.md','SECURITY.md','CONTRIBUTING.md','THIRD_PARTY_NOTICES.md','assets/brand/logo.svg','docs/09-ux-ui-guidelines.md']
for rel in required:
    assert (root / rel).is_file(), rel
assert len(list((root / 'docs').glob('0[1-9]-*.md'))) == 9
for p in root.rglob('*.md'):
    s = p.read_text(encoding='utf-8')
    assert not re.search(r'Frame Studio|frame-studio|frame-core|Example\.frame/', s), p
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
