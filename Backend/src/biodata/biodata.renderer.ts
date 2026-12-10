import type PDFKit from 'pdfkit';
import { fontSet, nativeRequire, splitRuns, type FontRole, type FontSet } from './biodata-fonts';

// Loaded natively and on first render (see biodata-fonts.ts): pdfkit pulls in ES-module dependencies.
let pdfkitModule: typeof PDFKit | null = null;
function pdfkit(): typeof PDFKit {
  pdfkitModule ??= nativeRequire('pdfkit') as typeof PDFKit;
  return pdfkitModule;
}
import { label } from './biodata.labels';
import { buildSections } from './biodata-sections';
import type { BiodataOptions, BiodataSnapshot, Language, Template } from './biodata.types';

type Doc = InstanceType<typeof PDFKit>;

interface Theme {
  accent: string;
  text: string;
  muted: string;
  frame: 'ornate' | 'none' | 'hairline';
  sidebar: boolean;
  headingSize: number;
  bodySize: number;
  gap: number;
}

const THEMES: Record<Template, Theme> = {
  classic: { accent: '#8A1F4E', text: '#2B2224', muted: '#6E6466', frame: 'ornate', sidebar: false, headingSize: 13, bodySize: 10.5, gap: 10 },
  modern: { accent: '#C42369', text: '#241E20', muted: '#6E6466', frame: 'none', sidebar: true, headingSize: 12, bodySize: 10, gap: 9 },
  minimal: { accent: '#333333', text: '#1F1F1F', muted: '#666666', frame: 'hairline', sidebar: false, headingSize: 11, bodySize: 9.5, gap: 6 },
};

const MARGIN = 44;
const PAGE_W = 595.28;
const PAGE_H = 841.89;

export interface RenderResult {
  pdf: Buffer;
  pages: number;
  /** Characters that no bundled font could draw and were printed as "?". */
  substituted: number;
}

/** Drawing helper that picks the script or Latin font per run and counts substitutions. */
class Painter {
  substituted = 0;
  constructor(private readonly doc: Doc, private readonly fonts: FontSet) {}

  private fontName(role: FontRole, bold: boolean): string {
    return `${role}${bold ? 'Bold' : 'Regular'}`;
  }

  /** Writes text at the cursor (or x,y) wrapping within `width`; returns nothing, the doc's cursor moves. */
  write(text: string, opts: { x?: number; y?: number; width: number; size: number; color: string; bold?: boolean; align?: 'left' | 'center' | 'right' }): void {
    const { runs, substituted } = splitRuns(text, this.fonts);
    this.substituted += substituted;
    this.doc.fillColor(opts.color).fontSize(opts.size);
    runs.forEach((run, index) => {
      this.doc.font(this.fontName(run.role, opts.bold === true));
      const last = index === runs.length - 1;
      const options = { width: opts.width, continued: !last, align: opts.align ?? 'left', lineGap: 2 };
      if (index === 0 && opts.x !== undefined && opts.y !== undefined) this.doc.text(run.text, opts.x, opts.y, options);
      else this.doc.text(run.text, options);
    });
    if (runs.length === 0) this.doc.text(' ', { width: opts.width });
  }
}

/**
 * Renders the biodata PDF with PDFKit and bundled Noto fonts (Latin, Devanagari,
 * Gujarati). The same function serves preview, download and share, so they
 * always show the same content.
 */
export function renderBiodata(data: BiodataSnapshot, options: BiodataOptions, generatedAt: Date): Promise<RenderResult> {
  const { template, language } = options;
  const theme = THEMES[template];
  const fonts = fontSet(language);
  const doc: Doc = new (pdfkit())({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: {
      Title: `${label(language, 'biodata')} ${data.profileRef}`,
      Author: 'Dhobi Matrimony',
      Producer: 'Dhobi Matrimony',
      Creator: 'Dhobi Matrimony',
      Subject: `${data.profileRef} ${generatedAt.toISOString()}`,
    },
  });
  for (const role of fonts.order) {
    doc.registerFont(`${role}Regular`, fonts.files[role].regular);
    doc.registerFont(`${role}Bold`, fonts.files[role].bold);
  }
  const paint = new Painter(doc, fonts);
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const done = new Promise<RenderResult>((resolve, reject) => {
    doc.on('error', reject);
    doc.on('end', () => {
      const pdf = Buffer.concat(chunks);
      resolve({ pdf, pages: pageCount, substituted: paint.substituted });
    });
  });
  let pageCount = 1;
  const bodyX = theme.sidebar ? MARGIN + 150 : MARGIN + (theme.frame === 'ornate' ? 14 : 0);
  const bodyW = PAGE_W - bodyX - MARGIN - (theme.frame === 'ornate' ? 14 : 0);

  const frame = () => {
    if (theme.frame === 'ornate') {
      doc.lineWidth(1.6).strokeColor(theme.accent).rect(24, 24, PAGE_W - 48, PAGE_H - 48).stroke();
      doc.lineWidth(0.5).rect(30, 30, PAGE_W - 60, PAGE_H - 60).stroke();
    } else if (theme.frame === 'hairline') {
      doc.lineWidth(0.4).strokeColor('#BBBBBB').moveTo(MARGIN, 60).lineTo(PAGE_W - MARGIN, 60).stroke();
    } else if (theme.sidebar) {
      doc.rect(0, 0, 130, PAGE_H).fill('#FBEFF4');
    }
  };
  frame();
  doc.on('pageAdded', () => {
    pageCount++;
    frame();
  });

  // ---- header ----
  const initial = (data.fullName.trim()[0] ?? '?').toUpperCase();
  if (theme.sidebar) {
    doc.circle(65, 90, 38).fill(theme.accent);
    paint.write(initial, { x: 20, y: 70, width: 90, size: 30, color: '#FFFFFF', bold: true, align: 'center' });
    paint.write(label(language, 'profileId'), { x: 14, y: 150, width: 110, size: 8, color: theme.muted });
    paint.write(data.profileRef, { x: 14, y: 162, width: 110, size: 10, color: theme.text, bold: true });
    if (data.verified) paint.write(label(language, 'verified'), { x: 14, y: 186, width: 110, size: 8, color: theme.accent, bold: true });
    paint.write(data.fullName, { x: bodyX, y: MARGIN, width: bodyW, size: 22, color: theme.accent, bold: true });
    paint.write(label(language, 'biodata'), { width: bodyW, size: 11, color: theme.muted });
  } else {
    const top = theme.frame === 'ornate' ? 50 : MARGIN;
    paint.write(label(language, 'biodata'), { x: bodyX, y: top, width: bodyW, size: 11, color: theme.muted, align: theme.frame === 'ornate' ? 'center' : 'left' });
    paint.write(data.fullName, { x: bodyX, y: top + 16, width: bodyW, size: theme.frame === 'ornate' ? 24 : 18, color: theme.accent, bold: true, align: theme.frame === 'ornate' ? 'center' : 'left' });
    paint.write(
      `${label(language, 'profileId')}: ${data.profileRef}${data.verified ? `  |  ${label(language, 'verified')}` : ''}`,
      { width: bodyW, size: 9.5, color: theme.muted, align: theme.frame === 'ornate' ? 'center' : 'left' },
    );
  }
  doc.moveDown(0.8);
  doc.x = bodyX;

  // ---- sections ----
  const sections = buildSections(data, language);
  const need = (height: number) => {
    if (doc.y + height > PAGE_H - 70) {
      doc.addPage();
      doc.x = bodyX;
      doc.y = theme.frame === 'ornate' ? 50 : MARGIN;
    }
  };
  const labelW = 130;
  for (const section of sections) {
    // Keep a heading with its first rows: never leave it alone at the foot of a page.
    need(76);
    doc.moveDown(theme.gap / 16);
    paint.write(section.title, { x: bodyX, y: doc.y, width: bodyW, size: theme.headingSize, color: theme.accent, bold: true });
    doc.lineWidth(0.5).strokeColor(theme.accent).moveTo(bodyX, doc.y + 1).lineTo(bodyX + bodyW, doc.y + 1).stroke();
    doc.moveDown(0.35);
    for (const row of section.rows) {
      need(26);
      const y = doc.y;
      paint.write(row.label, { x: bodyX, y, width: labelW - 6, size: theme.bodySize, color: theme.muted });
      const afterLabel = doc.y;
      paint.write(row.value, { x: bodyX + labelW, y, width: bodyW - labelW, size: theme.bodySize, color: theme.text });
      doc.y = Math.max(afterLabel, doc.y) + 1;
    }
  }
  for (const [title, text] of [
    [label(language, 'about'), data.aboutMyself],
    [label(language, 'lookingFor'), data.lookingFor],
  ] as const) {
    if (!text) continue;
    need(60);
    doc.moveDown(theme.gap / 12);
    paint.write(title, { x: bodyX, y: doc.y, width: bodyW, size: theme.headingSize, color: theme.accent, bold: true });
    doc.moveDown(0.3);
    paint.write(text, { x: bodyX, y: doc.y, width: bodyW, size: theme.bodySize, color: theme.text });
  }

  // ---- watermark, footer and stamp on every page ----
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // The footer sits inside the bottom margin; without this PDFKit starts a new page for it.
    doc.page.margins.bottom = 0;
    doc.save();
    doc.opacity(0.07).rotate(-35, { origin: [PAGE_W / 2, PAGE_H / 2] });
    doc.font('latinBold').fontSize(54).fillColor(theme.accent).text(data.profileRef, 0, PAGE_H / 2 - 30, { width: PAGE_W, align: 'center', lineBreak: false });
    doc.restore();
    doc.opacity(1);
    const footerY = PAGE_H - 52;
    doc.lineWidth(0.3).strokeColor('#CCCCCC').moveTo(MARGIN, footerY - 4).lineTo(PAGE_W - MARGIN, footerY - 4).stroke();
    paint.write(label(language, 'disclaimer'), { x: MARGIN, y: footerY, width: PAGE_W - 2 * MARGIN, size: 7.5, color: theme.muted });
    const stamp = `${label(language, 'footer')}  |  ${data.profileRef}  |  ${label(language, 'generated')} ${generatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC  |  ${i + 1}/${range.count}`;
    paint.write(stamp, { x: MARGIN, y: footerY + 12, width: PAGE_W - 2 * MARGIN, size: 7.5, color: theme.muted });
  }
  doc.flushPages();
  doc.end();
  return done;
}
