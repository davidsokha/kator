import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildInitialProject, scanMediaFolder } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { readSvg, type SvgFile } from './svg-file.js';
import { SVG_PICTURES_DIR, drawSvgPicture, svgPictureSize } from './svg-picture.js';

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (inside: string, size = 'viewBox="0 0 200 100"') =>
  `<svg ${NS} ${size}>${inside}</svg>`;
const read = (source: string) => readSvg(Buffer.from(source));
const file = (source: string) => {
  const result = read(source);
  if (typeof result === 'string') throw new Error(result);
  return result;
};
/** Half see-through orange on the left, a blue circle on the right. */
const LOGO =
  '<rect width="100" height="100" fill="#ff8000" fill-opacity="0.5"/><circle cx="150" cy="50" r="40" fill="#00aaff"/>';

describe('reading an SVG', () => {
  it('finds its proportions', () => {
    const size = (attributes: string) => {
      const { width, height } = file(svg(LOGO, attributes));
      return [Math.round(width), Math.round(height)];
    };
    expect(size('viewBox="0 0 200 100"')).toEqual([200, 100]);
    expect(size('viewBox="-10,-10 200 100" width="100%" height="100%"')).toEqual([200, 100]);
    expect(size('width="25.4mm" height="1in"')).toEqual([96, 96]);
    expect(size('viewBox="0 0 200 100" width="50px"')).toEqual([50, 25]);
    expect(read(svg(LOGO, ''))).toBe('size');
    expect(read(svg(LOGO, 'viewBox="0 0 0 100"'))).toBe('size');
  });

  it('changes nothing but the size', () => {
    const source = `<?xml version="1.0"?><!-- made by hand -->\n${svg(LOGO, 'width="200" height="100" style="fill:red;width:3px" id="a&amp;b"')}`;
    const { sized } = file(source);
    expect(sized(400, 200)).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<svg ${NS} style="fill:red" id="a&amp;b" viewBox="0 0 200 100" width="400" height="200">${LOGO}</svg>`,
    );
  });

  it('refuses scripts and anything that lies in another file', () => {
    for (const script of [
      '<script>alert(1)</script>',
      '<svg:script xmlns:svg="http://www.w3.org/2000/svg" href="a.js"/>',
      '<rect onclick="go()" width="5" height="5"/>',
      '<a href="java&#115;cript:go()"><rect/></a>',
    ]) {
      expect(read(svg(script)), script).toBe('script');
    }
    for (const link of [
      '<image href="photo.png" width="9" height="9"/>',
      '<image xlink:href="https://example.com/a.png"/>',
      '<image href="&#104;ttp://example.com/a.png"/>',
      '<use href="icons.svg#a"/>',
      '<rect fill="url(other.svg#g)"/>',
      '<rect style="fill: url( &quot;other.svg#g&quot; )"/>',
      "<style>@import url('https://fonts.example.com/css');</style>",
      '<style><![CDATA[@font-face { src: url(font.woff) }]]></style>',
    ]) {
      expect(read(svg(link)), link).toBe('link');
    }
    expect(read(`<?xml-stylesheet href="a.css"?>${svg(LOGO)}`)).toBe('link');
    expect(read(svg('<foreignObject><p>Hi</p></foreignObject>'))).toBe('page');
  });

  it('accepts what stays inside the file', () => {
    const inside = [
      '<defs><linearGradient id="g"/><path id="p" d="M0 0"/></defs>',
      '<rect fill="url(#g)"/><use xlink:href="#p"/><rect style="fill:url(\'#g\')"/>',
      '<image href="data:image/png;base64,AAAA"/>',
      '<a href="https://example.com"><rect/></a>',
      '<style>.a > .b { fill: red }</style>',
      '<foreignObject requiredExtensions="http://ns.adobe.com/x"/>',
    ];
    for (const part of inside) expect(file(svg(part)).hasText, part).toBe(false);
  });

  it('says when words are still text', () => {
    expect(file(svg('<title>Logo</title><text> <tspan/></text>')).hasText).toBe(false);
    expect(file(svg('<text x="5"><tspan>Kator</tspan></text>')).hasText).toBe(true);
  });

  it('reads the names Illustrator defines, and no other document type', () => {
    const subset = '<!ENTITY ns_svg "http://www.w3.org/2000/svg"> <!-- x -->';
    const made = `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [${subset}]><svg xmlns="&ns_svg;" viewBox="0 0 2 1"/>`;
    expect(file(made).sized(20, 10)).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    for (const entity of [
      '<!ENTITY a SYSTEM "file:///etc/passwd">',
      '<!ENTITY a "lol"><!ENTITY b "&a;&a;&a;">',
      '<!ENTITY % a "x">',
    ]) {
      expect(read(`<!DOCTYPE svg [${entity}]>${svg('')}`), entity).toBe('unreadable');
    }
    // A small file that would unfold into gigabytes.
    const long = `<!ENTITY a "${'x'.repeat(100_000)}">`;
    const bomb = `<!DOCTYPE svg [${long}]>${svg(`<desc>${'&a;'.repeat(100_000)}</desc>`)}`;
    expect(read(bomb)).toBe('unreadable');
  });

  it('refuses what is no whole SVG', () => {
    for (const source of [
      '',
      'PNG',
      '<html></html>',
      svg('<g>'),
      `${svg('')}<`,
      '<svg',
      svg('</g>'),
    ])
      expect(read(source), source).toBe('unreadable');
    expect(readSvg(Buffer.from([0x3c, 0xff, 0xfe]))).toBe('unreadable');
    const wide = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg(LOGO), 'utf16le')]);
    expect((readSvg(wide) as SvgFile).width).toBe(200);
  });
});

describe('drawing an SVG', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-svg-test-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pixelsOf = (picture: string) =>
    execFileSync(
      resolveRuntimeTool('ffmpeg'),
      ['-v', 'error', '-i', picture, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
      { maxBuffer: 1 << 26 },
    );

  it('makes one sharp, see-through picture and leaves the file alone', () => {
    const source = path.join(dir, 'My logo.svg');
    fs.writeFileSync(source, svg(LOGO));
    const media = path.join(dir, 'made');
    const drawn = drawSvgPicture(source, media);
    if ('refused' in drawn) throw new Error(drawn.refused);
    expect(path.dirname(drawn.file)).toBe(path.join(fs.realpathSync(media), SVG_PICTURES_DIR));
    expect(fs.readFileSync(source, 'utf8')).toBe(svg(LOGO));

    const { width, height } = svgPictureSize({ width: 200, height: 100 });
    expect([width, height]).toEqual([2828, 1414]);
    const pixels = pixelsOf(drawn.file);
    expect(pixels).toHaveLength(width * height * 4);
    const at = (x: number, y: number) => {
      const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
      return [...pixels.subarray(i, i + 4)];
    };
    // Its own colour, not one that is darkened by its opacity.
    const [red, green, blue, alpha] = at(0.25, 0.5);
    expect(Math.abs(red! - 255) + Math.abs(green! - 128) + blue!).toBeLessThanOrEqual(3);
    expect(Math.abs(alpha! - 128)).toBeLessThanOrEqual(1);
    expect(at(0.75, 0.5)).toEqual([0, 0xaa, 0xff, 255]);
    expect(at(0.52, 0.03)[3]).toBe(0);

    // The same file again is the same picture, and nothing is left over.
    expect(drawSvgPicture(source, media)).toEqual(drawn);
    expect(fs.readdirSync(path.dirname(drawn.file))).toEqual([path.basename(drawn.file)]);
  });

  it('keeps long and tall logos within its limits', () => {
    expect(svgPictureSize({ width: 1000, height: 100 })).toEqual({ width: 3840, height: 384 });
    expect(svgPictureSize({ width: 1, height: 1 })).toEqual({ width: 2000, height: 2000 });
    expect(svgPictureSize({ width: 1, height: 100_000 })).toEqual({ width: 1, height: 3840 });
  });

  it('refuses one that shows nothing, with the reason', () => {
    const source = path.join(dir, 'empty.svg');
    fs.writeFileSync(source, svg('<rect width="0" height="5"/>'));
    expect(drawSvgPicture(source, dir)).toEqual({ refused: 'empty' });
    fs.writeFileSync(source, svg('&undefined;'));
    expect(drawSvgPicture(source, dir)).toEqual({ refused: 'unreadable' });
  });

  it('is part of a project made from a folder, whose size it does not decide', () => {
    const folder = path.join(dir, 'folder');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'logo.svg'), svg(LOGO));
    fs.writeFileSync(path.join(folder, 'bad.svg'), svg('<script/>'));
    expect(scanMediaFolder(folder)).toMatchObject({ assets: [], skipped: 2 });
    const scan = scanMediaFolder(folder, path.join(dir, 'project-media'));
    expect(scan.skipped).toBe(1);
    expect(scan.assets.map(({ kind, record }) => [kind, record.aliasPath, record.codec])).toEqual([
      ['image', 'assets/originals/logo.png', 'png'],
    ]);
    const { record } = scan.assets[0]!;
    const hash = createHash('sha256').update(fs.readFileSync(record.locator)).digest('hex');
    expect(record.sha256).toBe(hash);
    const { filmHtml } = buildInitialProject({ projectId: 'p', name: 'P', assets: scan.assets });
    expect(filmHtml).toContain('width=1920, height=1080');
  });
});
